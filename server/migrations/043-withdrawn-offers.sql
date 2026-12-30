-- 043-withdrawn-offers.sql
-- An employer may withdraw a signed offer before its contract is funded, with a reason the
-- worker sees (#64). The signed offer itself is kept.
ALTER TABLE job_applications ADD COLUMN IF NOT EXISTS withdrawn_at TIMESTAMPTZ;
ALTER TABLE job_applications ADD COLUMN IF NOT EXISTS withdrawal_reason TEXT;

-- Set when a contract was funded although its offer had been withdrawn, such as from two tabs.
ALTER TABLE deployed_contracts ADD COLUMN IF NOT EXISTS offer_withdrawn_at TIMESTAMPTZ;
