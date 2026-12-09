BEGIN;

CREATE TABLE cl_live.wallet_challenges (
  challenge_id UUID PRIMARY KEY,
  account TEXT NOT NULL,
  message TEXT NOT NULL,
  expires_at TIMESTAMPTZ NOT NULL
);

CREATE TABLE cl_live.wallet_sessions (
  token_sha256 TEXT PRIMARY KEY CHECK (token_sha256 ~ '^[a-f0-9]{64}$'),
  account TEXT NOT NULL,
  expires_at TIMESTAMPTZ NOT NULL
);

CREATE INDEX wallet_challenge_expiry ON cl_live.wallet_challenges (expires_at);
CREATE INDEX wallet_session_expiry ON cl_live.wallet_sessions (expires_at);
GRANT SELECT, INSERT, DELETE ON cl_live.wallet_challenges, cl_live.wallet_sessions TO cl_api;

COMMIT;
