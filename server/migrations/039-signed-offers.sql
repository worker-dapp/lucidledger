-- 039-signed-offers.sql
-- One row per offer a worker signs (#194): the exact message, the signature and the address
-- that made it, so it can be checked later from this row alone (utils/offerMessage.js).
-- Rows are never changed or deleted. Applying again adds a new row and leaves earlier ones.
-- Offers signed before this migration have no row: their message was not kept.

CREATE TABLE IF NOT EXISTS signed_offers (
  id                 BIGSERIAL PRIMARY KEY,
  job_application_id BIGINT NOT NULL REFERENCES job_applications(id),
  job_posting_id     BIGINT NOT NULL REFERENCES job_postings(id),
  employee_id        BIGINT NOT NULL REFERENCES employee(id),
  message            JSONB NOT NULL,
  signature          TEXT NOT NULL,
  signer_address     VARCHAR(42) NOT NULL,
  signed_at          TIMESTAMPTZ NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_signed_offers_application ON signed_offers(job_application_id);

-- The offer behind the current application, and the one behind each contract.
ALTER TABLE job_applications   ADD COLUMN IF NOT EXISTS signed_offer_id BIGINT REFERENCES signed_offers(id);
ALTER TABLE deployed_contracts ADD COLUMN IF NOT EXISTS signed_offer_id BIGINT REFERENCES signed_offers(id);

CREATE OR REPLACE FUNCTION keep_signed_offer() RETURNS trigger AS $$
BEGIN
  RAISE EXCEPTION 'signed offers cannot be changed or deleted';
END $$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS signed_offer_kept ON signed_offers;
CREATE TRIGGER signed_offer_kept BEFORE UPDATE OR DELETE ON signed_offers
  FOR EACH ROW EXECUTE FUNCTION keep_signed_offer();

DROP TRIGGER IF EXISTS contract_offer_kept ON deployed_contracts;
CREATE TRIGGER contract_offer_kept BEFORE UPDATE ON deployed_contracts
  FOR EACH ROW WHEN (OLD.signed_offer_id IS NOT NULL AND NEW.signed_offer_id IS DISTINCT FROM OLD.signed_offer_id)
  EXECUTE FUNCTION keep_signed_offer();
