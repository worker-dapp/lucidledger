-- 045-contract-address-once.sql
-- Addresses mean the same in any letter case, so one contract can't be recorded twice and have
-- one payment counted for both.
CREATE UNIQUE INDEX IF NOT EXISTS deployed_contracts_address_once ON deployed_contracts (LOWER(contract_address));
