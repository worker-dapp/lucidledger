-- 044-payment-check.sql
-- A payment the employer reported that we could not confirm on the blockchain yet. The contract
-- stays open until it is confirmed. Cleared once there is a definite answer.
ALTER TABLE deployed_contracts ADD COLUMN IF NOT EXISTS pending_payment_tx VARCHAR(66);
