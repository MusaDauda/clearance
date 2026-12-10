BEGIN;

CREATE TABLE cl_live.reputation_reviews (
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

CREATE TABLE cl_live.reputation_sybil_blocks (
  block_id UUID PRIMARY KEY,
  principal_account TEXT NOT NULL CHECK (principal_account <> ''),
  seller_badge_id TEXT NOT NULL CHECK (seller_badge_id <> ''),
  identity_nullifier_hex TEXT NOT NULL CHECK (identity_nullifier_hex ~ '^[0-9a-f]{64}$'),
  order_id NUMERIC(20, 0) NOT NULL CHECK (order_id BETWEEN 0 AND 18446744073709551615),
  reason TEXT NOT NULL CHECK (reason <> ''),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX live_reputation_reviews_principal_idx
  ON cl_live.reputation_reviews (principal_account, created_at DESC);

CREATE INDEX live_reputation_sybil_principal_idx
  ON cl_live.reputation_sybil_blocks (principal_account, seller_badge_id);

ALTER TABLE cl_live.reputation_reviews ENABLE ROW LEVEL SECURITY;
ALTER TABLE cl_live.reputation_reviews FORCE ROW LEVEL SECURITY;
CREATE POLICY live_reviews_owner ON cl_live.reputation_reviews TO cl_api
  USING (principal_account = current_setting('clearance.principal_account', true));

ALTER TABLE cl_live.reputation_sybil_blocks ENABLE ROW LEVEL SECURITY;
ALTER TABLE cl_live.reputation_sybil_blocks FORCE ROW LEVEL SECURITY;
CREATE POLICY live_sybil_blocks_owner ON cl_live.reputation_sybil_blocks TO cl_api
  USING (principal_account = current_setting('clearance.principal_account', true));

GRANT SELECT, INSERT ON cl_live.reputation_reviews, cl_live.reputation_sybil_blocks TO cl_api;

COMMIT;
