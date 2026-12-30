-- 042-contract-check.sql
-- Whether the contract on the blockchain matches the offer the worker signed (#73).
-- 'matches', 'differs' (details say what differs) or 'unchecked' (details say why).
-- Null for contracts recorded before this check existed.
ALTER TABLE deployed_contracts ADD COLUMN IF NOT EXISTS terms_check VARCHAR(20);
ALTER TABLE deployed_contracts ADD COLUMN IF NOT EXISTS terms_check_details JSONB;
ALTER TABLE deployed_contracts ADD COLUMN IF NOT EXISTS terms_checked_at TIMESTAMPTZ;
