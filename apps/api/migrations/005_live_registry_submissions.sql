BEGIN;

ALTER TABLE cl_live.operation_steps
  DROP CONSTRAINT operation_steps_state_check,
  DROP CONSTRAINT operation_steps_check,
  ADD COLUMN signer_nonce NUMERIC(20, 0) CHECK (signer_nonce BETWEEN 1 AND 18446744073709551615),
  ADD COLUMN submission_expires_at TIMESTAMPTZ,
  ADD COLUMN receipt JSONB CHECK (jsonb_typeof(receipt) = 'object'),
  ADD CONSTRAINT operation_steps_receipt_state CHECK (
    (state = 'prepared' AND tx_hash IS NULL AND finalized_block IS NULL AND error_code IS NULL) OR
    (state = 'submitted' AND tx_hash IS NOT NULL AND finalized_block IS NULL AND error_code IS NULL) OR
    (state = 'finalized_success' AND tx_hash IS NOT NULL AND finalized_block IS NOT NULL AND error_code IS NULL) OR
    (state = 'finalized_rejected' AND tx_hash IS NOT NULL AND finalized_block IS NOT NULL AND error_code IS NOT NULL) OR
    (state = 'expired' AND tx_hash IS NOT NULL AND finalized_block IS NULL AND error_code IS NOT DISTINCT FROM 'TX_EXPIRED' AND receipt IS NOT NULL)
  ),
  ADD CONSTRAINT operation_steps_signed_submission CHECK (
    (signer_nonce IS NULL AND submission_expires_at IS NULL) OR
    (signer_nonce IS NOT NULL AND submission_expires_at IS NOT NULL AND tx_hash IS NOT NULL AND submission_reference IS NOT NULL)
  );

-- A signed step reserves its sender nonce before any call to the node. A finalized
-- rejection consumes the nonce. A transaction proven expired may release it.
CREATE UNIQUE INDEX live_signer_nonce_unique
  ON cl_live.operation_steps (network, principal_account, signer_nonce)
  WHERE signer_nonce IS NOT NULL AND state <> 'expired';

GRANT UPDATE (signer_nonce, submission_expires_at, receipt) ON cl_live.operation_steps TO cl_api;

COMMIT;
