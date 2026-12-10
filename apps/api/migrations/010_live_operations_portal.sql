BEGIN;

CREATE TABLE cl_live.organizations (
  principal_account TEXT PRIMARY KEY CHECK (principal_account <> ''),
  entity_name TEXT NOT NULL DEFAULT '',
  corporate_lei TEXT NOT NULL DEFAULT '',
  support_email TEXT NOT NULL DEFAULT '',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE cl_live.api_keys (
  key_id UUID PRIMARY KEY,
  principal_account TEXT NOT NULL CHECK (principal_account <> ''),
  label TEXT NOT NULL CHECK (label <> ''),
  key_prefix TEXT NOT NULL CHECK (key_prefix <> ''),
  key_sha256 TEXT NOT NULL UNIQUE CHECK (key_sha256 ~ '^[0-9a-f]{64}$'),
  scopes TEXT[] NOT NULL DEFAULT ARRAY['read'],
  revoked_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE cl_live.webhook_outbox (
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

CREATE TABLE cl_live.support_cases (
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

CREATE INDEX live_api_keys_principal_idx ON cl_live.api_keys (principal_account, created_at DESC);
CREATE INDEX live_webhook_outbox_principal_idx ON cl_live.webhook_outbox (principal_account, created_at DESC);
CREATE INDEX live_support_cases_principal_idx ON cl_live.support_cases (principal_account, created_at DESC);

ALTER TABLE cl_live.organizations ENABLE ROW LEVEL SECURITY;
ALTER TABLE cl_live.organizations FORCE ROW LEVEL SECURITY;
CREATE POLICY live_org_owner ON cl_live.organizations TO cl_api
  USING (principal_account = current_setting('clearance.principal_account', true));

ALTER TABLE cl_live.api_keys ENABLE ROW LEVEL SECURITY;
ALTER TABLE cl_live.api_keys FORCE ROW LEVEL SECURITY;
CREATE POLICY live_api_keys_owner ON cl_live.api_keys TO cl_api
  USING (principal_account = current_setting('clearance.principal_account', true));

ALTER TABLE cl_live.webhook_outbox ENABLE ROW LEVEL SECURITY;
ALTER TABLE cl_live.webhook_outbox FORCE ROW LEVEL SECURITY;
CREATE POLICY live_webhooks_owner ON cl_live.webhook_outbox TO cl_api
  USING (principal_account = current_setting('clearance.principal_account', true));

ALTER TABLE cl_live.support_cases ENABLE ROW LEVEL SECURITY;
ALTER TABLE cl_live.support_cases FORCE ROW LEVEL SECURITY;
CREATE POLICY live_support_owner ON cl_live.support_cases TO cl_api
  USING (principal_account = current_setting('clearance.principal_account', true));

GRANT SELECT, INSERT, UPDATE ON cl_live.organizations, cl_live.api_keys, cl_live.webhook_outbox, cl_live.support_cases TO cl_api;

COMMIT;
