-- Clearance PostgreSQL 18 schema with 5 isolated non-superuser roles and FORCE RLS.

CREATE SCHEMA IF NOT EXISTS cl;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'cl_migrator') THEN
    CREATE ROLE cl_migrator NOLOGIN;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'cl_api') THEN
    CREATE ROLE cl_api LOGIN PASSWORD 'clearance_local_dev' NOBYPASSRLS;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'cl_watcher') THEN
    CREATE ROLE cl_watcher NOLOGIN NOBYPASSRLS;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'cl_indexer') THEN
    CREATE ROLE cl_indexer NOLOGIN NOBYPASSRLS;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'cl_auditor_ro') THEN
    CREATE ROLE cl_auditor_ro NOLOGIN NOBYPASSRLS;
  END IF;
END $$;

GRANT USAGE ON SCHEMA cl TO cl_api, cl_watcher, cl_indexer, cl_auditor_ro;
GRANT ALL ON SCHEMA cl TO cl_migrator;

CREATE TABLE IF NOT EXISTS cl.principals (
  principal_account       VARCHAR(64) PRIMARY KEY,
  entity_name             TEXT NOT NULL,
  network                 VARCHAR(16) NOT NULL CHECK (network IN ('testnet', 'mainnet')),
  corporate_lei           CHAR(20) NOT NULL CHECK (corporate_lei ~ '^[A-Z0-9]{20}$'),
  badge_id                VARCHAR(64) NOT NULL,
  teurq_balance_minor     BIGINT NOT NULL DEFAULT 0 CHECK (teurq_balance_minor >= 0),
  auto_spend_cap_minor    BIGINT NOT NULL DEFAULT 50000000 CHECK (auto_spend_cap_minor > 0),
  daily_swarm_cap_minor   BIGINT NOT NULL DEFAULT 200000000 CHECK (daily_swarm_cap_minor >= auto_spend_cap_minor),
  swarm_epoch             BIGINT NOT NULL DEFAULT 1 CHECK (swarm_epoch >= 1),
  global_kill_switch      BOOLEAN NOT NULL DEFAULT FALSE,
  created_at              TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at              TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS cl.sub_agents (
  agent_id                VARCHAR(64) PRIMARY KEY,
  principal_account       VARCHAR(64) NOT NULL REFERENCES cl.principals(principal_account),
  handle                  VARCHAR(64) NOT NULL,
  badge_id                VARCHAR(64) NOT NULL UNIQUE,
  chain_type              VARCHAR(32) NOT NULL CHECK (chain_type IN ('evm-secp256k1', 'solana-ed25519')),
  chain_namespace         VARCHAR(64) NOT NULL,
  public_key_hex          VARCHAR(130) NOT NULL,
  derived_address         VARCHAR(128) NOT NULL,
  agent_card_hash         CHAR(64) NOT NULL,
  per_tx_cap_minor        BIGINT NOT NULL CHECK (per_tx_cap_minor > 0),
  daily_cap_minor         BIGINT NOT NULL CHECK (daily_cap_minor >= per_tx_cap_minor),
  spent_today_minor       BIGINT NOT NULL DEFAULT 0 CHECK (spent_today_minor >= 0),
  allowed_categories      INTEGER NOT NULL CHECK (allowed_categories > 0),
  status                  VARCHAR(16) NOT NULL CHECK (status IN ('Active', 'Paused', 'Revoked')),
  swarm_epoch             BIGINT NOT NULL DEFAULT 1,
  expires_at              TIMESTAMPTZ NOT NULL,
  created_at              TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS cl.kill_switch_events (
  event_id                VARCHAR(64) PRIMARY KEY,
  principal_account       VARCHAR(64) NOT NULL REFERENCES cl.principals(principal_account),
  scope                   VARCHAR(24) NOT NULL CHECK (scope IN ('SINGLE_AGENT', 'FULL_SWARM')),
  previous_epoch          BIGINT NOT NULL,
  new_epoch               BIGINT NOT NULL,
  revoked_count           INTEGER NOT NULL CHECK (revoked_count >= 0),
  reason                  TEXT NOT NULL,
  tx_hash                 CHAR(64) NOT NULL UNIQUE,
  finality_latency_ms     INTEGER NOT NULL CHECK (finality_latency_ms >= 0),
  created_at              TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS cl.domain_verifications (
  verification_id         VARCHAR(64) PRIMARY KEY,
  principal_account       VARCHAR(64) NOT NULL REFERENCES cl.principals(principal_account),
  request_host            VARCHAR(255) NOT NULL,
  manifest_domain         VARCHAR(255) NOT NULL,
  seller_badge_id         VARCHAR(64) NOT NULL,
  outcome                 VARCHAR(48) NOT NULL,
  preimage_sha256         CHAR(64),
  latency_ms              NUMERIC(10, 2) NOT NULL,
  created_at              TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS cl.zk_compliance_receipts (
  receipt_id              VARCHAR(64) PRIMARY KEY,
  principal_account       VARCHAR(64) NOT NULL REFERENCES cl.principals(principal_account),
  verifier_endpoint       TEXT NOT NULL,
  challenge_hash          CHAR(64) NOT NULL UNIQUE,
  challenge_block_hash    CHAR(64) NOT NULL,
  challenge_block_height  BIGINT NOT NULL,
  statement_hash          CHAR(64) NOT NULL,
  presentation_sha256     CHAR(64) NOT NULL UNIQUE,
  predicates_verified     JSONB NOT NULL,
  raw_pii_stored          BOOLEAN NOT NULL DEFAULT FALSE CHECK (raw_pii_stored = FALSE),
  verified_at             TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS cl.standing_sessions (
  session_id              VARCHAR(64) PRIMARY KEY,
  principal_account       VARCHAR(64) NOT NULL REFERENCES cl.principals(principal_account),
  agent_id                VARCHAR(64) NOT NULL,
  per_tx_auto_cap_minor   BIGINT NOT NULL,
  daily_cap_minor         BIGINT NOT NULL,
  challenge_block_hash    CHAR(64) NOT NULL,
  signature_hex           CHAR(128) NOT NULL,
  revoked                 BOOLEAN NOT NULL DEFAULT FALSE,
  expires_at              TIMESTAMPTZ NOT NULL,
  created_at              TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS cl.consent_escalations (
  escalation_id           VARCHAR(64) PRIMARY KEY,
  order_id                BIGINT NOT NULL UNIQUE,
  principal_account       VARCHAR(64) NOT NULL REFERENCES cl.principals(principal_account),
  agent_id                VARCHAR(64) NOT NULL,
  seller_domain           VARCHAR(255) NOT NULL,
  seller_badge_id         VARCHAR(64) NOT NULL,
  amount_minor            BIGINT NOT NULL,
  threshold_minor         BIGINT NOT NULL,
  status                  VARCHAR(32) NOT NULL CHECK (status IN ('AWAITING_HUMAN_CONSENT', 'APPROVED', 'REJECTED')),
  approval_tx_hash        CHAR(64),
  created_at              TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  resolved_at             TIMESTAMPTZ
);

CREATE TABLE IF NOT EXISTS cl.escrow_orders (
  order_id                BIGINT PRIMARY KEY,
  receipt_id              BIGINT NOT NULL,
  principal_account       VARCHAR(64) NOT NULL REFERENCES cl.principals(principal_account),
  seller_account          VARCHAR(64) NOT NULL,
  seller_badge_id         VARCHAR(64) NOT NULL,
  seller_domain           VARCHAR(255) NOT NULL,
  amount_minor            BIGINT NOT NULL CHECK (amount_minor > 0),
  settlement_rail         VARCHAR(32) NOT NULL CHECK (settlement_rail IN ('cis2_teurq_escrow', 'native_ccd_escrow', 'plt_direct')),
  expected_schema_hash    CHAR(64) NOT NULL,
  committed_sha256        CHAR(64),
  revealed_sha256         CHAR(64),
  status                  VARCHAR(24) NOT NULL CHECK (status IN ('Locked', 'Committed', 'Released', 'Refunded', 'DirectSettled')),
  lock_tx_hash            CHAR(64) NOT NULL,
  settle_tx_hash          CHAR(64),
  deadline_at             TIMESTAMPTZ NOT NULL,
  created_at              TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  settled_at              TIMESTAMPTZ
);

CREATE TABLE IF NOT EXISTS cl.reputation_reviews (
  review_id               VARCHAR(64) PRIMARY KEY,
  order_id                BIGINT NOT NULL UNIQUE REFERENCES cl.escrow_orders(order_id),
  seller_badge_id         VARCHAR(64) NOT NULL,
  principal_account       VARCHAR(64) NOT NULL REFERENCES cl.principals(principal_account),
  identity_nullifier_hex  CHAR(64) NOT NULL,
  rating_bps              INTEGER NOT NULL CHECK (rating_bps BETWEEN 0 AND 10000),
  attestation_sig_hex     CHAR(128) NOT NULL,
  created_at              TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (seller_badge_id, principal_account),
  UNIQUE (seller_badge_id, identity_nullifier_hex)
);

CREATE TABLE IF NOT EXISTS cl.sponsor_ledger (
  tx_hash                 CHAR(64) PRIMARY KEY,
  principal_account       VARCHAR(64) NOT NULL REFERENCES cl.principals(principal_account),
  tx_type                 VARCHAR(24) NOT NULL CHECK (tx_type IN ('updateContract', 'tokenUpdate')),
  entrypoint              VARCHAR(128),
  fee_micro_ccd           BIGINT NOT NULL CHECK (fee_micro_ccd >= 0),
  expiry_at               TIMESTAMPTZ NOT NULL,
  created_at              TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS cl.audit_events (
  event_id                VARCHAR(64) PRIMARY KEY,
  principal_account       VARCHAR(64) NOT NULL REFERENCES cl.principals(principal_account),
  category                VARCHAR(48) NOT NULL,
  summary                 TEXT NOT NULL,
  tx_hash                 CHAR(64),
  payload                 JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at              TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_sub_agents_principal ON cl.sub_agents (principal_account, status);
CREATE INDEX IF NOT EXISTS idx_escrow_principal_status ON cl.escrow_orders (principal_account, status);
CREATE INDEX IF NOT EXISTS idx_audit_principal_time ON cl.audit_events (principal_account, created_at DESC);

DO $$
DECLARE
  tbl TEXT;
BEGIN
  FOREACH tbl IN ARRAY ARRAY[
    'principals', 'sub_agents', 'kill_switch_events', 'domain_verifications',
    'zk_compliance_receipts', 'standing_sessions', 'consent_escalations',
    'escrow_orders', 'reputation_reviews', 'sponsor_ledger', 'audit_events'
  ]
  LOOP
    EXECUTE format('ALTER TABLE cl.%I ENABLE ROW LEVEL SECURITY', tbl);
    EXECUTE format('ALTER TABLE cl.%I FORCE ROW LEVEL SECURITY', tbl);
    EXECUTE format(
      'CREATE POLICY %I ON cl.%I USING (principal_account = current_setting(''clearance.principal_account'', true)) WITH CHECK (principal_account = current_setting(''clearance.principal_account'', true))',
      tbl || '_tenant_isolation',
      tbl
    );
  END LOOP;
END $$;

GRANT SELECT, INSERT, UPDATE ON ALL TABLES IN SCHEMA cl TO cl_api;
GRANT SELECT, UPDATE ON cl.escrow_orders TO cl_watcher;
GRANT INSERT ON cl.audit_events TO cl_watcher, cl_indexer;
GRANT SELECT ON ALL TABLES IN SCHEMA cl TO cl_auditor_ro;
