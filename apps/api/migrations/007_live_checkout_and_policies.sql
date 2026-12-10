BEGIN;

CREATE TABLE cl_live.policies (
  principal_account TEXT PRIMARY KEY CHECK (principal_account <> ''),
  auto_spend_cap_minor NUMERIC(20, 0) NOT NULL DEFAULT 100000 CHECK (auto_spend_cap_minor >= 0),
  daily_swarm_cap_minor NUMERIC(20, 0) NOT NULL DEFAULT 1000000 CHECK (daily_swarm_cap_minor >= 0),
  minimum_age_years INTEGER NOT NULL DEFAULT 18 CHECK (minimum_age_years >= 0),
  allowed_countries TEXT[] NOT NULL DEFAULT ARRAY['GB', 'DE', 'FR', 'NL', 'CH', 'SE', 'NO', 'FI'],
  paused BOOLEAN NOT NULL DEFAULT FALSE,
  kill_switch_epoch INTEGER NOT NULL DEFAULT 1 CHECK (kill_switch_epoch >= 1),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE cl_live.spend_policy_rules (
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

CREATE TABLE cl_live.x402_challenges (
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

CREATE INDEX live_spend_policy_rules_principal_idx
  ON cl_live.spend_policy_rules (principal_account, priority);

CREATE INDEX live_x402_challenges_principal_idx
  ON cl_live.x402_challenges (principal_account, created_at DESC);

ALTER TABLE cl_live.policies ENABLE ROW LEVEL SECURITY;
ALTER TABLE cl_live.policies FORCE ROW LEVEL SECURITY;
CREATE POLICY live_policies_owner ON cl_live.policies TO cl_api
  USING (principal_account = current_setting('clearance.principal_account', true));

ALTER TABLE cl_live.spend_policy_rules ENABLE ROW LEVEL SECURITY;
ALTER TABLE cl_live.spend_policy_rules FORCE ROW LEVEL SECURITY;
CREATE POLICY live_spend_rules_owner ON cl_live.spend_policy_rules TO cl_api
  USING (principal_account = current_setting('clearance.principal_account', true));

ALTER TABLE cl_live.x402_challenges ENABLE ROW LEVEL SECURITY;
ALTER TABLE cl_live.x402_challenges FORCE ROW LEVEL SECURITY;
CREATE POLICY live_x402_owner ON cl_live.x402_challenges TO cl_api
  USING (principal_account = current_setting('clearance.principal_account', true));

GRANT SELECT, INSERT, UPDATE ON cl_live.policies, cl_live.spend_policy_rules, cl_live.x402_challenges TO cl_api;

COMMIT;
