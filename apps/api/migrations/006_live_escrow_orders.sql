BEGIN;

CREATE TABLE cl_live.escrow_orders (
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

CREATE INDEX live_escrow_orders_principal_idx
  ON cl_live.escrow_orders (principal_account, created_at DESC);

CREATE INDEX live_escrow_orders_sla_idx
  ON cl_live.escrow_orders (sla_deadline_at)
  WHERE state IN ('locked', 'committed');

ALTER TABLE cl_live.escrow_orders ENABLE ROW LEVEL SECURITY;
ALTER TABLE cl_live.escrow_orders FORCE ROW LEVEL SECURITY;
CREATE POLICY escrow_order_owner_or_watcher ON cl_live.escrow_orders TO cl_api
  USING (
    principal_account = current_setting('clearance.principal_account', true)
    OR current_setting('clearance.sla_watcher', true) = 'true'
  );

GRANT SELECT, INSERT, UPDATE ON cl_live.escrow_orders TO cl_api;

COMMIT;
