-- 046-dispute-check.sql
-- A dispute, or a mediator's decision on one, that was reported but not confirmed on the blockchain
-- yet. On an open contract it is a dispute being raised; on a disputed one, a decision.
ALTER TABLE deployed_contracts ADD COLUMN IF NOT EXISTS pending_dispute_tx VARCHAR(66);
