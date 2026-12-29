-- 040-usdc-currency.sql
-- Contracts and recruiter fees are paid in USDC, but jobs, templates and fees were saved as
-- USD (and the job form offered EUR, GBP, INR and JPY). Corrects those rows and the defaults.
-- What a worker signed is not touched: signed_offers and contract_snapshot stay as they were.
--
-- Migrations run on every start, so this acts only while a column still has the old default.
-- That way it can never relabel rows if another currency is really supported later.

DO $$
DECLARE c record;
BEGIN
  FOR c IN
    SELECT table_name, column_name FROM information_schema.columns
    WHERE table_schema = 'public' AND column_default LIKE '''USD''%'
      AND (table_name, column_name) IN (
        ('job_postings', 'currency'), ('job_postings', 'recruiter_fee_currency'),
        ('contract_templates', 'currency'), ('recruiter_fee_payments', 'fee_currency'),
        ('deployed_contracts', 'payment_currency'), ('payment_transactions', 'currency'))
  LOOP
    EXECUTE format('UPDATE %I SET %I = ''USDC'' WHERE %I IS DISTINCT FROM ''USDC''', c.table_name, c.column_name, c.column_name);
    EXECUTE format('ALTER TABLE %I ALTER COLUMN %I SET DEFAULT ''USDC''', c.table_name, c.column_name);
  END LOOP;
END $$;
