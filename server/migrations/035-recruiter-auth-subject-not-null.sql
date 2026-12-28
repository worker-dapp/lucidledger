-- 035-recruiter-auth-subject-not-null.sql
-- Make auth_subject mandatory on recruiters, as 033 did for employee/employer (#176).
--
-- PRECONDITION: no recruiter rows with a NULL auth_subject. Any such row predates 034,
-- resolves for nobody, and should be deleted rather than backfilled.
--
-- If one remains, this ALTER fails and the migration runner logs it and continues.
-- verifyCriticalInvariants() in server.js is what then refuses to start.

ALTER TABLE recruiters ALTER COLUMN auth_subject SET NOT NULL;
