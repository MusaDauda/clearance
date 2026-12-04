-- Clearance PostgreSQL 18 migration 002: operational webhook outbox, idempotency keys, and W3C Corporate LEI credentials.

ALTER TABLE cl.consent_escalations
  ADD COLUMN IF NOT EXISTS reviewer_note TEXT;

ALTER TABLE cl.audit_events
  ADD COLUMN IF NOT EXISTS actor TEXT,
  ADD COLUMN IF NOT EXISTS resource TEXT,
  ADD COLUMN IF NOT EXISTS network VARCHAR(32);

ALTER TABLE cl.sub_agents
  ADD COLUMN IF NOT EXISTS cis8_tx_hash CHAR(64),
  ADD COLUMN IF NOT EXISTS cis8004_tx_hash CHAR(64),
  ADD COLUMN IF NOT EXISTS policy_tx_hash CHAR(64);

CREATE TABLE IF NOT EXISTS cl.corporate_lei_credentials (
  credential_id           VARCHAR(64) PRIMARY KEY,
  principal_account       VARCHAR(64) NOT NULL REFERENCES cl.principals(principal_account),
  corporate_lei           CHAR(20) NOT NULL CHECK (corporate_lei ~ '^[A-Z0-9]{20}$'),
  entity_name             TEXT NOT NULL,
  jurisdiction            VARCHAR(16) NOT NULL,
  payload_sha256          CHAR(64) NOT NULL,
  signature_hex           CHAR(128) NOT NULL,
  issuer_public_key_hex   CHAR(64) NOT NULL,
  credential_json         JSONB NOT NULL DEFAULT '{}'::jsonb,
  issued_at               TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  expires_at              TIMESTAMPTZ NOT NULL
);

CREATE TABLE IF NOT EXISTS cl.idempotency_keys (
  idempotency_key         VARCHAR(128) NOT NULL,
  principal_account       VARCHAR(64) NOT NULL REFERENCES cl.principals(principal_account),
  endpoint                VARCHAR(128) NOT NULL,
  request_sha256          CHAR(64) NOT NULL,
  response_status         INTEGER NOT NULL CHECK (response_status BETWEEN 100 AND 599),
  response_body           JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at              TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  expires_at              TIMESTAMPTZ NOT NULL,
  PRIMARY KEY (principal_account, idempotency_key)
);

CREATE TABLE IF NOT EXISTS cl.webhook_outbox (
  outbox_id               VARCHAR(64) PRIMARY KEY,
  principal_account       VARCHAR(64) NOT NULL REFERENCES cl.principals(principal_account),
  event_type              VARCHAR(48) NOT NULL,
  delivery_status         VARCHAR(24) NOT NULL CHECK (delivery_status IN ('DELIVERED', 'PENDING', 'FAILED')),
  payload_sha256          CHAR(64) NOT NULL,
  summary                 TEXT NOT NULL,
  payload                 JSONB NOT NULL DEFAULT '{}'::jsonb,
  attempt_count           INTEGER NOT NULL DEFAULT 1 CHECK (attempt_count >= 0),
  created_at              TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  delivered_at            TIMESTAMPTZ
);

CREATE INDEX IF NOT EXISTS idx_lei_credentials_principal
  ON cl.corporate_lei_credentials (principal_account, issued_at DESC);

CREATE INDEX IF NOT EXISTS idx_idempotency_keys_expiry
  ON cl.idempotency_keys (principal_account, expires_at);

CREATE INDEX IF NOT EXISTS idx_webhook_outbox_principal_status
  ON cl.webhook_outbox (principal_account, delivery_status, created_at DESC);

DO $$
DECLARE
  tbl TEXT;
  pol TEXT;
BEGIN
  FOREACH tbl IN ARRAY ARRAY[
    'corporate_lei_credentials',
    'idempotency_keys',
    'webhook_outbox'
  ]
  LOOP
    pol := tbl || '_tenant_isolation';
    EXECUTE format('ALTER TABLE cl.%I ENABLE ROW LEVEL SECURITY', tbl);
    EXECUTE format('ALTER TABLE cl.%I FORCE ROW LEVEL SECURITY', tbl);
    EXECUTE format('DROP POLICY IF EXISTS %I ON cl.%I', pol, tbl);
    EXECUTE format(
      'CREATE POLICY %I ON cl.%I USING (principal_account = current_setting(''clearance.principal_account'', true)) WITH CHECK (principal_account = current_setting(''clearance.principal_account'', true))',
      pol,
      tbl
    );
  END LOOP;
END $$;

GRANT SELECT, INSERT, UPDATE ON cl.corporate_lei_credentials, cl.idempotency_keys, cl.webhook_outbox TO cl_api;
GRANT SELECT, INSERT, UPDATE ON cl.webhook_outbox TO cl_watcher;
GRANT SELECT ON cl.corporate_lei_credentials, cl.idempotency_keys, cl.webhook_outbox TO cl_auditor_ro;
