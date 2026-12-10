BEGIN;

CREATE TABLE cl_live.spend_instruments (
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

CREATE TABLE cl_live.sweep_policies (
  principal_account TEXT PRIMARY KEY CHECK (principal_account <> ''),
  enabled BOOLEAN NOT NULL DEFAULT FALSE,
  target_reserve_minor NUMERIC(20, 0) NOT NULL DEFAULT 0 CHECK (target_reserve_minor >= 0),
  sweep_threshold_minor NUMERIC(20, 0) NOT NULL DEFAULT 1000000 CHECK (sweep_threshold_minor > 0),
  schedule TEXT NOT NULL DEFAULT 'MANUAL' CHECK (schedule IN ('HOURLY', 'EOD_1700_CET', 'MANUAL')),
  last_sweep_at TIMESTAMPTZ,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE cl_live.treasury_audit (
  audit_id UUID PRIMARY KEY,
  principal_account TEXT NOT NULL CHECK (principal_account <> ''),
  action TEXT NOT NULL CHECK (action <> ''),
  details JSONB NOT NULL CHECK (jsonb_typeof(details) = 'object'),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX live_spend_instruments_principal_idx
  ON cl_live.spend_instruments (principal_account, created_at DESC);

CREATE INDEX live_treasury_audit_principal_idx
  ON cl_live.treasury_audit (principal_account, created_at DESC);

ALTER TABLE cl_live.spend_instruments ENABLE ROW LEVEL SECURITY;
ALTER TABLE cl_live.spend_instruments FORCE ROW LEVEL SECURITY;
CREATE POLICY live_instruments_owner ON cl_live.spend_instruments TO cl_api
  USING (principal_account = current_setting('clearance.principal_account', true));

ALTER TABLE cl_live.sweep_policies ENABLE ROW LEVEL SECURITY;
ALTER TABLE cl_live.sweep_policies FORCE ROW LEVEL SECURITY;
CREATE POLICY live_sweep_owner ON cl_live.sweep_policies TO cl_api
  USING (principal_account = current_setting('clearance.principal_account', true));

ALTER TABLE cl_live.treasury_audit ENABLE ROW LEVEL SECURITY;
ALTER TABLE cl_live.treasury_audit FORCE ROW LEVEL SECURITY;
CREATE POLICY live_treasury_audit_owner ON cl_live.treasury_audit TO cl_api
  USING (principal_account = current_setting('clearance.principal_account', true));

GRANT SELECT, INSERT, UPDATE ON cl_live.spend_instruments, cl_live.sweep_policies, cl_live.treasury_audit TO cl_api;

COMMIT;
