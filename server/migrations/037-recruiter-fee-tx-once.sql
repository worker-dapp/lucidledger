-- 037-recruiter-fee-tx-once.sql
-- One on-chain payment can settle one recruiter fee. The API checks this too; the index
-- covers two requests arriving together. Only 'paid' rows count, because an unconfirmed
-- claim proves nothing and must not block the employer who really paid.
CREATE UNIQUE INDEX IF NOT EXISTS recruiter_fee_payments_paid_tx_once
    ON recruiter_fee_payments (LOWER(tx_hash))
    WHERE payment_status = 'paid' AND tx_hash IS NOT NULL;
