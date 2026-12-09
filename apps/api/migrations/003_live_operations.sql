BEGIN;

-- Live intents are independent of the seeded sandbox principal table.
CREATE SCHEMA IF NOT EXISTS cl_live;
GRANT USAGE ON SCHEMA cl_live TO cl_api;

CREATE TABLE cl_live.operations (
  operation_id UUID PRIMARY KEY,
  principal_account TEXT NOT NULL CHECK (principal_account <> ''),
  action TEXT NOT NULL CHECK (action <> ''),
  idempotency_key TEXT NOT NULL CHECK (length(idempotency_key) BETWEEN 1 AND 128),
  request_sha256 TEXT NOT NULL CHECK (request_sha256 ~ '^[0-9a-f]{64}$'),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (principal_account, action, idempotency_key),
  UNIQUE (principal_account, operation_id)
);

CREATE TABLE cl_live.operation_steps (
  principal_account TEXT NOT NULL,
  operation_id UUID NOT NULL,
  step_number INTEGER NOT NULL CHECK (step_number > 0),
  network TEXT NOT NULL CHECK (network <> ''),
  expected_effect JSONB NOT NULL CHECK (jsonb_typeof(expected_effect) = 'object'),
  submission_reference TEXT,
  tx_hash TEXT CHECK (tx_hash <> ''),
  state TEXT NOT NULL DEFAULT 'prepared'
    CHECK (state IN ('prepared', 'submitted', 'finalized_success', 'finalized_rejected')),
  finalized_block TEXT CHECK (finalized_block <> ''),
  error_code TEXT CHECK (error_code <> ''),
  PRIMARY KEY (operation_id, step_number),
  FOREIGN KEY (principal_account, operation_id)
    REFERENCES cl_live.operations (principal_account, operation_id),
  CONSTRAINT live_network_tx_unique UNIQUE (network, tx_hash),
  CHECK (
    (state = 'prepared' AND tx_hash IS NULL AND finalized_block IS NULL AND error_code IS NULL) OR
    (state = 'submitted' AND tx_hash IS NOT NULL AND finalized_block IS NULL AND error_code IS NULL) OR
    (state = 'finalized_success' AND tx_hash IS NOT NULL AND finalized_block IS NOT NULL AND error_code IS NULL) OR
    (state = 'finalized_rejected' AND tx_hash IS NOT NULL AND finalized_block IS NOT NULL AND error_code IS NOT NULL)
  )
);

ALTER TABLE cl_live.operations ENABLE ROW LEVEL SECURITY;
ALTER TABLE cl_live.operations FORCE ROW LEVEL SECURITY;
CREATE POLICY operation_owner ON cl_live.operations TO cl_api
  USING (principal_account = current_setting('clearance.principal_account', true));

ALTER TABLE cl_live.operation_steps ENABLE ROW LEVEL SECURITY;
ALTER TABLE cl_live.operation_steps FORCE ROW LEVEL SECURITY;
CREATE POLICY step_owner ON cl_live.operation_steps TO cl_api
  USING (principal_account = current_setting('clearance.principal_account', true));

GRANT SELECT, INSERT ON cl_live.operations, cl_live.operation_steps TO cl_api;
GRANT UPDATE (submission_reference, tx_hash, state, finalized_block, error_code)
  ON cl_live.operation_steps TO cl_api;

COMMIT;
