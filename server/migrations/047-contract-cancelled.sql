-- 047-contract-cancelled.sql
-- The transaction in which the employer took the money back without a dispute. Tells the worker why
-- a refunded contract was refunded.
ALTER TABLE deployed_contracts ADD COLUMN IF NOT EXISTS cancel_tx_hash VARCHAR(66);
