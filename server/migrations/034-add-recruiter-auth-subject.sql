-- 034-add-recruiter-auth-subject.sql
-- Bind recruiters to the login account (the verified JWT `sub`), as employee and
-- employer already are (032/033). Recruiters were matched on the Privy-verified email,
-- which tied the role to an inbox rather than a login and left phone-only logins
-- unable to sign up at all (#176).
--
-- Nullable for now, with no backfill: production is believed to hold no recruiters,
-- and any that exist are test rows. A row with no auth_subject resolves for nobody.
-- NOT NULL, and the matching check in verifyCriticalInvariants(), follow in the
-- mediator half of #176 once production is confirmed to have no unbound rows.
--
-- UNIQUE: one recruiter profile per login. Postgres allows multiple NULLs, so unbound
-- rows don't collide. UNIQUE also creates the lookup index.

ALTER TABLE recruiters ADD COLUMN IF NOT EXISTS auth_subject VARCHAR(255) UNIQUE;
