import type { Pool } from 'pg';
import { createLivePool } from './pg-pool.js';

export interface LiveMigration {
  readonly id: string;
  readonly sql: string;
}

export const LIVE_MIGRATIONS: readonly LiveMigration[] = [
  {
    id: '003_live_operations',
    sql: `
      CREATE SCHEMA IF NOT EXISTS cl_live;
      CREATE TABLE IF NOT EXISTS cl_live.operations (
        operation_id UUID PRIMARY KEY,
        principal_account TEXT NOT NULL CHECK (principal_account <> ''),
        action TEXT NOT NULL CHECK (action <> ''),
        idempotency_key TEXT NOT NULL CHECK (length(idempotency_key) BETWEEN 1 AND 128),
        request_sha256 TEXT NOT NULL CHECK (request_sha256 ~ '^[0-9a-f]{64}$'),
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        UNIQUE (principal_account, action, idempotency_key),
        UNIQUE (principal_account, operation_id)
      );
      CREATE TABLE IF NOT EXISTS cl_live.operation_steps (
        principal_account TEXT NOT NULL,
        operation_id UUID NOT NULL,
        step_number INTEGER NOT NULL CHECK (step_number > 0),
        network TEXT NOT NULL CHECK (network <> ''),
        expected_effect JSONB NOT NULL CHECK (jsonb_typeof(expected_effect) = 'object'),
        submission_reference TEXT,
        tx_hash TEXT CHECK (tx_hash <> ''),
        state TEXT NOT NULL DEFAULT 'prepared'
          CHECK (state IN ('prepared', 'submitted', 'finalized_success', 'finalized_rejected', 'expired')),
        finalized_block TEXT CHECK (finalized_block <> ''),
        error_code TEXT CHECK (error_code <> ''),
        signer_nonce NUMERIC(20, 0) CHECK (signer_nonce BETWEEN 1 AND 18446744073709551615),
        submission_expires_at TIMESTAMPTZ,
        receipt JSONB CHECK (receipt IS NULL OR jsonb_typeof(receipt) = 'object'),
        PRIMARY KEY (operation_id, step_number),
        FOREIGN KEY (principal_account, operation_id)
          REFERENCES cl_live.operations (principal_account, operation_id),
        CONSTRAINT live_network_tx_unique UNIQUE (network, tx_hash)
      );
      CREATE UNIQUE INDEX IF NOT EXISTS live_signer_nonce_unique
        ON cl_live.operation_steps (network, principal_account, signer_nonce)
        WHERE signer_nonce IS NOT NULL AND state <> 'expired';
      ALTER TABLE cl_live.operations ENABLE ROW LEVEL SECURITY;
      ALTER TABLE cl_live.operations FORCE ROW LEVEL SECURITY;
      DO $$ BEGIN
        CREATE POLICY operation_owner ON cl_live.operations TO PUBLIC
          USING (principal_account = current_setting('clearance.principal_account', true));
      EXCEPTION WHEN duplicate_object THEN NULL; END $$;
      ALTER TABLE cl_live.operation_steps ENABLE ROW LEVEL SECURITY;
      ALTER TABLE cl_live.operation_steps FORCE ROW LEVEL SECURITY;
      DO $$ BEGIN
        CREATE POLICY step_owner ON cl_live.operation_steps TO PUBLIC
          USING (principal_account = current_setting('clearance.principal_account', true));
      EXCEPTION WHEN duplicate_object THEN NULL; END $$;
    `,
  },
  {
    id: '004_live_wallet_auth',
    sql: `
      CREATE TABLE IF NOT EXISTS cl_live.wallet_challenges (
        challenge_id UUID PRIMARY KEY,
        account TEXT NOT NULL,
        message TEXT NOT NULL,
        expires_at TIMESTAMPTZ NOT NULL
      );
      CREATE TABLE IF NOT EXISTS cl_live.wallet_sessions (
        token_sha256 TEXT PRIMARY KEY CHECK (token_sha256 ~ '^[a-f0-9]{64}$'),
        account TEXT NOT NULL,
        expires_at TIMESTAMPTZ NOT NULL
      );
      CREATE INDEX IF NOT EXISTS wallet_challenge_expiry ON cl_live.wallet_challenges (expires_at);
      CREATE INDEX IF NOT EXISTS wallet_session_expiry ON cl_live.wallet_sessions (expires_at);
    `,
  },
  {
    id: '006_live_escrow_orders',
    sql: `
      CREATE TABLE IF NOT EXISTS cl_live.escrow_orders (
        order_id NUMERIC(20, 0) PRIMARY KEY CHECK (order_id BETWEEN 0 AND 18446744073709551615),
        principal_account TEXT NOT NULL CHECK (principal_account <> ''),
        buyer_account TEXT NOT NULL CHECK (buyer_account <> ''),
        seller_account TEXT NOT NULL CHECK (seller_account <> ''),
        seller_badge_id TEXT NOT NULL CHECK (seller_badge_id <> ''),
        amount_minor NUMERIC(20, 0) NOT NULL CHECK (amount_minor > 0),
        sla_deadline_at TIMESTAMPTZ NOT NULL,
        state TEXT NOT NULL CHECK (state IN ('locked', 'committed', 'released', 'refunded')),
        lock_operation_id UUID NOT NULL,
        lock_tx_hash TEXT NOT NULL UNIQUE CHECK (lock_tx_hash ~ '^[0-9a-f]{64}$'),
        commit_tx_hash TEXT UNIQUE CHECK (commit_tx_hash IS NULL OR commit_tx_hash ~ '^[0-9a-f]{64}$'),
        settlement_tx_hash TEXT UNIQUE CHECK (settlement_tx_hash IS NULL OR settlement_tx_hash ~ '^[0-9a-f]{64}$'),
        committed_payload_sha256 TEXT CHECK (committed_payload_sha256 IS NULL OR committed_payload_sha256 ~ '^[0-9a-f]{64}$'),
        receipt JSONB CHECK (receipt IS NULL OR jsonb_typeof(receipt) = 'object'),
        refund_claimed_at TIMESTAMPTZ,
        refund_worker_id TEXT,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
      CREATE INDEX IF NOT EXISTS live_escrow_orders_principal_idx
        ON cl_live.escrow_orders (principal_account, created_at DESC);
      CREATE INDEX IF NOT EXISTS live_escrow_orders_sla_idx
        ON cl_live.escrow_orders (sla_deadline_at)
        WHERE state IN ('locked', 'committed');
      ALTER TABLE cl_live.escrow_orders ENABLE ROW LEVEL SECURITY;
      ALTER TABLE cl_live.escrow_orders FORCE ROW LEVEL SECURITY;
      DO $$ BEGIN
        CREATE POLICY escrow_order_owner_or_watcher ON cl_live.escrow_orders TO PUBLIC
          USING (
            principal_account = current_setting('clearance.principal_account', true)
            OR current_setting('clearance.sla_watcher', true) = 'true'
          );
      EXCEPTION WHEN duplicate_object THEN NULL; END $$;
    `,
  },
  {
    id: '007_live_checkout_and_policies',
    sql: `
      CREATE TABLE IF NOT EXISTS cl_live.policies (
        principal_account TEXT PRIMARY KEY CHECK (principal_account <> ''),
        auto_spend_cap_minor NUMERIC(20, 0) NOT NULL DEFAULT 100000 CHECK (auto_spend_cap_minor >= 0),
        daily_swarm_cap_minor NUMERIC(20, 0) NOT NULL DEFAULT 1000000 CHECK (daily_swarm_cap_minor >= 0),
        minimum_age_years INTEGER NOT NULL DEFAULT 18 CHECK (minimum_age_years >= 0),
        allowed_countries TEXT[] NOT NULL DEFAULT ARRAY['GB', 'DE', 'FR', 'NL', 'CH', 'SE', 'NO', 'FI'],
        paused BOOLEAN NOT NULL DEFAULT FALSE,
        kill_switch_epoch INTEGER NOT NULL DEFAULT 1 CHECK (kill_switch_epoch >= 1),
        updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
      CREATE TABLE IF NOT EXISTS cl_live.spend_policy_rules (
        rule_id UUID PRIMARY KEY,
        principal_account TEXT NOT NULL CHECK (principal_account <> ''),
        name TEXT NOT NULL CHECK (name <> ''),
        priority INTEGER NOT NULL CHECK (priority >= 1),
        min_amount_minor NUMERIC(20, 0) NOT NULL CHECK (min_amount_minor >= 0),
        max_amount_minor NUMERIC(20, 0) CHECK (max_amount_minor IS NULL OR max_amount_minor >= min_amount_minor),
        categories TEXT[] NOT NULL DEFAULT ARRAY['Market Data'],
        action TEXT NOT NULL CHECK (action IN ('AUTO_APPROVE_ZK', 'REQUIRE_HUMAN_402', 'HARD_BLOCK')),
        approver_role TEXT NOT NULL DEFAULT 'Treasury Principal',
        enabled BOOLEAN NOT NULL DEFAULT TRUE,
        updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
      CREATE TABLE IF NOT EXISTS cl_live.x402_challenges (
        order_id TEXT PRIMARY KEY CHECK (order_id <> ''),
        numeric_order_id NUMERIC(20, 0) NOT NULL UNIQUE CHECK (numeric_order_id BETWEEN 0 AND 18446744073709551615),
        principal_account TEXT NOT NULL CHECK (principal_account <> ''),
        agent_key TEXT NOT NULL CHECK (agent_key <> ''),
        merchant_domain TEXT NOT NULL CHECK (merchant_domain <> ''),
        seller_account TEXT NOT NULL CHECK (seller_account <> ''),
        seller_badge_id TEXT NOT NULL CHECK (seller_badge_id <> ''),
        sku_id TEXT NOT NULL CHECK (sku_id <> ''),
        amount_minor NUMERIC(20, 0) NOT NULL CHECK (amount_minor > 0),
        settlement_rail TEXT NOT NULL CHECK (settlement_rail IN ('cis2_teurq_escrow', 'native_ccd_escrow', 'plt_direct')),
        quote_sha256 TEXT NOT NULL CHECK (quote_sha256 ~ '^[0-9a-f]{64}$'),
        recent_block_hash TEXT NOT NULL CHECK (recent_block_hash ~ '^[0-9a-f]{64}$'),
        recent_block_height NUMERIC(20, 0) NOT NULL CHECK (recent_block_height >= 0),
        zk_challenge_hash TEXT NOT NULL CHECK (zk_challenge_hash ~ '^[0-9a-f]{64}$'),
        state TEXT NOT NULL CHECK (state IN ('challenged', 'pending_approval', 'approved', 'rejected', 'settled', 'expired')),
        approval_tx_hash TEXT CHECK (approval_tx_hash IS NULL OR approval_tx_hash ~ '^[0-9a-f]{64}$'),
        expires_at TIMESTAMPTZ NOT NULL,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
      CREATE INDEX IF NOT EXISTS live_spend_policy_rules_principal_idx
        ON cl_live.spend_policy_rules (principal_account, priority);
      CREATE INDEX IF NOT EXISTS live_x402_challenges_principal_idx
        ON cl_live.x402_challenges (principal_account, created_at DESC);
      ALTER TABLE cl_live.policies ENABLE ROW LEVEL SECURITY;
      ALTER TABLE cl_live.policies FORCE ROW LEVEL SECURITY;
      DO $$ BEGIN
        CREATE POLICY live_policies_owner ON cl_live.policies TO PUBLIC
          USING (principal_account = current_setting('clearance.principal_account', true));
      EXCEPTION WHEN duplicate_object THEN NULL; END $$;
      ALTER TABLE cl_live.spend_policy_rules ENABLE ROW LEVEL SECURITY;
      ALTER TABLE cl_live.spend_policy_rules FORCE ROW LEVEL SECURITY;
      DO $$ BEGIN
        CREATE POLICY live_spend_rules_owner ON cl_live.spend_policy_rules TO PUBLIC
          USING (principal_account = current_setting('clearance.principal_account', true));
      EXCEPTION WHEN duplicate_object THEN NULL; END $$;
      ALTER TABLE cl_live.x402_challenges ENABLE ROW LEVEL SECURITY;
      ALTER TABLE cl_live.x402_challenges FORCE ROW LEVEL SECURITY;
      DO $$ BEGIN
        CREATE POLICY live_x402_owner ON cl_live.x402_challenges TO PUBLIC
          USING (principal_account = current_setting('clearance.principal_account', true));
      EXCEPTION WHEN duplicate_object THEN NULL; END $$;
    `,
  },
  {
    id: '008_live_treasury',
    sql: `
      CREATE TABLE IF NOT EXISTS cl_live.spend_instruments (
        instrument_id UUID PRIMARY KEY,
        principal_account TEXT NOT NULL CHECK (principal_account <> ''),
        label TEXT NOT NULL CHECK (label <> ''),
        assigned_agent_handle TEXT NOT NULL CHECK (assigned_agent_handle <> ''),
        rail TEXT NOT NULL CHECK (rail IN ('cis2_teurq_escrow', 'plt_direct', 'native_ccd_escrow')),
        per_tx_limit_minor NUMERIC(20, 0) NOT NULL CHECK (per_tx_limit_minor > 0),
        monthly_limit_minor NUMERIC(20, 0) NOT NULL CHECK (monthly_limit_minor >= per_tx_limit_minor),
        spent_month_minor NUMERIC(20, 0) NOT NULL DEFAULT 0 CHECK (spent_month_minor >= 0),
        allowed_categories TEXT[] NOT NULL DEFAULT ARRAY['Market Data'],
        status TEXT NOT NULL DEFAULT 'Active' CHECK (status IN ('Active', 'Frozen')),
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
      CREATE TABLE IF NOT EXISTS cl_live.sweep_policies (
        principal_account TEXT PRIMARY KEY CHECK (principal_account <> ''),
        enabled BOOLEAN NOT NULL DEFAULT FALSE,
        target_reserve_minor NUMERIC(20, 0) NOT NULL DEFAULT 0 CHECK (target_reserve_minor >= 0),
        sweep_threshold_minor NUMERIC(20, 0) NOT NULL DEFAULT 1000000 CHECK (sweep_threshold_minor > 0),
        schedule TEXT NOT NULL DEFAULT 'MANUAL' CHECK (schedule IN ('HOURLY', 'EOD_1700_CET', 'MANUAL')),
        last_sweep_at TIMESTAMPTZ,
        updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
      CREATE TABLE IF NOT EXISTS cl_live.treasury_audit (
        audit_id UUID PRIMARY KEY,
        principal_account TEXT NOT NULL CHECK (principal_account <> ''),
        action TEXT NOT NULL CHECK (action <> ''),
        details JSONB NOT NULL CHECK (jsonb_typeof(details) = 'object'),
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
      CREATE INDEX IF NOT EXISTS live_spend_instruments_principal_idx
        ON cl_live.spend_instruments (principal_account, created_at DESC);
      CREATE INDEX IF NOT EXISTS live_treasury_audit_principal_idx
        ON cl_live.treasury_audit (principal_account, created_at DESC);
      ALTER TABLE cl_live.spend_instruments ENABLE ROW LEVEL SECURITY;
      ALTER TABLE cl_live.spend_instruments FORCE ROW LEVEL SECURITY;
      DO $$ BEGIN
        CREATE POLICY live_instruments_owner ON cl_live.spend_instruments TO PUBLIC
          USING (principal_account = current_setting('clearance.principal_account', true));
      EXCEPTION WHEN duplicate_object THEN NULL; END $$;
      ALTER TABLE cl_live.sweep_policies ENABLE ROW LEVEL SECURITY;
      ALTER TABLE cl_live.sweep_policies FORCE ROW LEVEL SECURITY;
      DO $$ BEGIN
        CREATE POLICY live_sweep_owner ON cl_live.sweep_policies TO PUBLIC
          USING (principal_account = current_setting('clearance.principal_account', true));
      EXCEPTION WHEN duplicate_object THEN NULL; END $$;
      ALTER TABLE cl_live.treasury_audit ENABLE ROW LEVEL SECURITY;
      ALTER TABLE cl_live.treasury_audit FORCE ROW LEVEL SECURITY;
      DO $$ BEGIN
        CREATE POLICY live_treasury_audit_owner ON cl_live.treasury_audit TO PUBLIC
          USING (principal_account = current_setting('clearance.principal_account', true));
      EXCEPTION WHEN duplicate_object THEN NULL; END $$;
    `,
  },
  {
    id: '009_live_reputation_and_compliance',
    sql: `
      CREATE TABLE IF NOT EXISTS cl_live.reputation_reviews (
        review_id UUID PRIMARY KEY,
        principal_account TEXT NOT NULL CHECK (principal_account <> ''),
        seller_badge_id TEXT NOT NULL CHECK (seller_badge_id <> ''),
        seller_account TEXT NOT NULL CHECK (seller_account <> ''),
        order_id NUMERIC(20, 0) NOT NULL CHECK (order_id BETWEEN 0 AND 18446744073709551615),
        identity_nullifier_hex TEXT NOT NULL CHECK (identity_nullifier_hex ~ '^[0-9a-f]{64}$'),
        rating_bps INTEGER NOT NULL CHECK (rating_bps BETWEEN 0 AND 10000),
        tx_hash TEXT NOT NULL UNIQUE CHECK (tx_hash ~ '^[0-9a-f]{64}$'),
        block_hash TEXT NOT NULL CHECK (block_hash ~ '^[0-9a-f]{64}$'),
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        UNIQUE (seller_badge_id, identity_nullifier_hex)
      );
      CREATE TABLE IF NOT EXISTS cl_live.reputation_sybil_blocks (
        block_id UUID PRIMARY KEY,
        principal_account TEXT NOT NULL CHECK (principal_account <> ''),
        seller_badge_id TEXT NOT NULL CHECK (seller_badge_id <> ''),
        identity_nullifier_hex TEXT NOT NULL CHECK (identity_nullifier_hex ~ '^[0-9a-f]{64}$'),
        order_id NUMERIC(20, 0) NOT NULL CHECK (order_id BETWEEN 0 AND 18446744073709551615),
        reason TEXT NOT NULL CHECK (reason <> ''),
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
      CREATE INDEX IF NOT EXISTS live_reputation_reviews_principal_idx
        ON cl_live.reputation_reviews (principal_account, created_at DESC);
      CREATE INDEX IF NOT EXISTS live_reputation_sybil_principal_idx
        ON cl_live.reputation_sybil_blocks (principal_account, seller_badge_id);
      ALTER TABLE cl_live.reputation_reviews ENABLE ROW LEVEL SECURITY;
      ALTER TABLE cl_live.reputation_reviews FORCE ROW LEVEL SECURITY;
      DO $$ BEGIN
        CREATE POLICY live_reviews_owner ON cl_live.reputation_reviews TO PUBLIC
          USING (principal_account = current_setting('clearance.principal_account', true));
      EXCEPTION WHEN duplicate_object THEN NULL; END $$;
      ALTER TABLE cl_live.reputation_sybil_blocks ENABLE ROW LEVEL SECURITY;
      ALTER TABLE cl_live.reputation_sybil_blocks FORCE ROW LEVEL SECURITY;
      DO $$ BEGIN
        CREATE POLICY live_sybil_blocks_owner ON cl_live.reputation_sybil_blocks TO PUBLIC
          USING (principal_account = current_setting('clearance.principal_account', true));
      EXCEPTION WHEN duplicate_object THEN NULL; END $$;
    `,
  },
  {
    id: '010_live_operations_portal',
    sql: `
      CREATE TABLE IF NOT EXISTS cl_live.organizations (
        principal_account TEXT PRIMARY KEY CHECK (principal_account <> ''),
        entity_name TEXT NOT NULL DEFAULT '',
        corporate_lei TEXT NOT NULL DEFAULT '',
        support_email TEXT NOT NULL DEFAULT '',
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
      CREATE TABLE IF NOT EXISTS cl_live.api_keys (
        key_id UUID PRIMARY KEY,
        principal_account TEXT NOT NULL CHECK (principal_account <> ''),
        label TEXT NOT NULL CHECK (label <> ''),
        key_prefix TEXT NOT NULL CHECK (key_prefix <> ''),
        key_sha256 TEXT NOT NULL UNIQUE CHECK (key_sha256 ~ '^[0-9a-f]{64}$'),
        scopes TEXT[] NOT NULL DEFAULT ARRAY['read'],
        revoked_at TIMESTAMPTZ,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
      CREATE TABLE IF NOT EXISTS cl_live.webhook_outbox (
        outbox_id UUID PRIMARY KEY,
        principal_account TEXT NOT NULL CHECK (principal_account <> ''),
        event_type TEXT NOT NULL CHECK (event_type <> ''),
        target_url TEXT NOT NULL CHECK (target_url <> ''),
        payload JSONB NOT NULL CHECK (jsonb_typeof(payload) = 'object'),
        attempt_count INTEGER NOT NULL DEFAULT 0 CHECK (attempt_count >= 0),
        last_status INTEGER,
        last_error TEXT,
        state TEXT NOT NULL DEFAULT 'pending' CHECK (state IN ('pending', 'delivered', 'failed')),
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
      CREATE TABLE IF NOT EXISTS cl_live.support_cases (
        case_id UUID PRIMARY KEY,
        principal_account TEXT NOT NULL CHECK (principal_account <> ''),
        subject TEXT NOT NULL CHECK (subject <> ''),
        category TEXT NOT NULL DEFAULT 'general',
        severity TEXT NOT NULL DEFAULT 'medium' CHECK (severity IN ('low', 'medium', 'high', 'critical')),
        description TEXT NOT NULL CHECK (description <> ''),
        status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'in_progress', 'resolved')),
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
      CREATE INDEX IF NOT EXISTS live_api_keys_principal_idx ON cl_live.api_keys (principal_account, created_at DESC);
      CREATE INDEX IF NOT EXISTS live_webhook_outbox_principal_idx ON cl_live.webhook_outbox (principal_account, created_at DESC);
      CREATE INDEX IF NOT EXISTS live_support_cases_principal_idx ON cl_live.support_cases (principal_account, created_at DESC);
      ALTER TABLE cl_live.organizations ENABLE ROW LEVEL SECURITY;
      ALTER TABLE cl_live.organizations FORCE ROW LEVEL SECURITY;
      DO $$ BEGIN
        CREATE POLICY live_org_owner ON cl_live.organizations TO PUBLIC
          USING (principal_account = current_setting('clearance.principal_account', true));
      EXCEPTION WHEN duplicate_object THEN NULL; END $$;
      ALTER TABLE cl_live.api_keys ENABLE ROW LEVEL SECURITY;
      ALTER TABLE cl_live.api_keys FORCE ROW LEVEL SECURITY;
      DO $$ BEGIN
        CREATE POLICY live_api_keys_owner ON cl_live.api_keys TO PUBLIC
          USING (principal_account = current_setting('clearance.principal_account', true));
      EXCEPTION WHEN duplicate_object THEN NULL; END $$;
      ALTER TABLE cl_live.webhook_outbox ENABLE ROW LEVEL SECURITY;
      ALTER TABLE cl_live.webhook_outbox FORCE ROW LEVEL SECURITY;
      DO $$ BEGIN
        CREATE POLICY live_webhooks_owner ON cl_live.webhook_outbox TO PUBLIC
          USING (principal_account = current_setting('clearance.principal_account', true));
      EXCEPTION WHEN duplicate_object THEN NULL; END $$;
      ALTER TABLE cl_live.support_cases ENABLE ROW LEVEL SECURITY;
      ALTER TABLE cl_live.support_cases FORCE ROW LEVEL SECURITY;
      DO $$ BEGIN
        CREATE POLICY live_support_owner ON cl_live.support_cases TO PUBLIC
          USING (principal_account = current_setting('clearance.principal_account', true));
      EXCEPTION WHEN duplicate_object THEN NULL; END $$;
    `,
  },
  {
    id: '011_hosted_agent_runs',
    sql: `
      CREATE TABLE IF NOT EXISTS cl_live.hosted_agent_authorities (
        alias TEXT PRIMARY KEY CHECK (alias <> ''),
        namespace TEXT NOT NULL CHECK (namespace IN ('eip155:84532', 'solana:devnet')),
        badge_id TEXT NOT NULL CHECK (badge_id <> ''),
        revoked BOOLEAN NOT NULL DEFAULT FALSE,
        revoked_reason TEXT,
        updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
      CREATE TABLE IF NOT EXISTS cl_live.hosted_agent_runs (
        run_id UUID PRIMARY KEY,
        action TEXT NOT NULL CHECK (action <> ''),
        agent_alias TEXT NOT NULL CHECK (agent_alias <> ''),
        order_id NUMERIC(20, 0),
        amount_minor NUMERIC(20, 0),
        state TEXT NOT NULL CHECK (state IN ('pending_approval', 'released', 'refunded', 'blocked')),
        details JSONB NOT NULL CHECK (jsonb_typeof(details) = 'object'),
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
      CREATE INDEX IF NOT EXISTS hosted_agent_runs_created_idx ON cl_live.hosted_agent_runs (created_at DESC);
    `,
  },
  {
    id: '012_hosted_processing_and_delegations',
    sql: `
      ALTER TABLE cl_live.hosted_agent_runs DROP CONSTRAINT hosted_agent_runs_state_check;
      ALTER TABLE cl_live.hosted_agent_runs ADD CONSTRAINT hosted_agent_runs_state_check
        CHECK (state IN ('processing', 'pending_approval', 'released', 'refunded', 'blocked'));
      UPDATE cl_live.hosted_agent_runs SET state = 'processing'
        WHERE state = 'pending_approval' AND action <> 'solana-over-cap';
      CREATE TABLE cl_live.hosted_delegations (
        alias TEXT PRIMARY KEY,
        public_key TEXT NOT NULL UNIQUE,
        agent JSONB NOT NULL
      );
    `,
  },
  {
    id: '013_upgrade_legacy_registry_submissions',
    sql: `
      ALTER TABLE cl_live.operation_steps
        ADD COLUMN IF NOT EXISTS signer_nonce NUMERIC(20, 0) CHECK (signer_nonce BETWEEN 1 AND 18446744073709551615),
        ADD COLUMN IF NOT EXISTS submission_expires_at TIMESTAMPTZ,
        ADD COLUMN IF NOT EXISTS receipt JSONB CHECK (receipt IS NULL OR jsonb_typeof(receipt) = 'object');
      ALTER TABLE cl_live.operation_steps DROP CONSTRAINT IF EXISTS operation_steps_state_check;
      ALTER TABLE cl_live.operation_steps DROP CONSTRAINT IF EXISTS operation_steps_check;
      ALTER TABLE cl_live.operation_steps ADD CONSTRAINT operation_steps_state_check
        CHECK (state IN ('prepared', 'submitted', 'finalized_success', 'finalized_rejected', 'expired'));
      CREATE UNIQUE INDEX IF NOT EXISTS live_signer_nonce_unique
        ON cl_live.operation_steps (network, principal_account, signer_nonce)
        WHERE signer_nonce IS NOT NULL AND state <> 'expired';
    `,
  },
];

export async function runLiveMigrations(databaseUrl: string, existingPool?: Pool): Promise<string[]> {
  const pool = existingPool ?? createLivePool(databaseUrl, { max: 2, connectionTimeoutMillis: 25_000 });

  const applied: string[] = [];
  const client = await pool.connect();
  try {
    await client.query(`CREATE SCHEMA IF NOT EXISTS cl_live`);
    await client.query(`
      CREATE TABLE IF NOT EXISTS cl_live.schema_migrations (
        id TEXT PRIMARY KEY,
        applied_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      )
    `);

    const { rows } = await client.query<{ id: string }>(`SELECT id FROM cl_live.schema_migrations`);
    const done = new Set(rows.map((r) => r.id));

    for (const migration of LIVE_MIGRATIONS) {
      if (done.has(migration.id)) continue;
      await client.query('BEGIN');
      try {
        await client.query(migration.sql);
        await client.query(`INSERT INTO cl_live.schema_migrations (id) VALUES ($1)`, [migration.id]);
        await client.query('COMMIT');
        applied.push(migration.id);
      } catch (error) {
        await client.query('ROLLBACK');
        throw error;
      }
    }
    return applied;
  } finally {
    client.release();
    if (!existingPool) {
      await pool.end();
    }
  }
}
