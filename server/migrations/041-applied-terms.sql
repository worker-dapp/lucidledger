-- 041-applied-terms.sql
-- The job's terms when the worker applied, so an offer on different terms can say what changed
-- (#202). Applications made before this have none, and show no comparison.
ALTER TABLE job_applications ADD COLUMN IF NOT EXISTS applied_terms JSONB;

-- The changes the worker confirmed before signing. Null when nothing had changed.
ALTER TABLE signed_offers ADD COLUMN IF NOT EXISTS confirmed_changes JSONB;
