-- 038-one-role-per-login.sql
-- Each login holds exactly one role (#193). login_roles has one row per login, kept by
-- triggers on the four role tables, so no code path can skip it and two sign-ups arriving
-- together cannot both succeed: the second waits on the primary key, then is refused.
-- Admins are not here: they come from ADMIN_EMAILS (see identityService.js).
--
-- A login is released when its role row is deleted or bound to another login. A deactivated
-- mediator therefore keeps the role until an admin deletes them or sends a new invitation.
--
-- If any login already holds two roles this fails as a whole and installs nothing, and
-- verifyCriticalInvariants() in server.js then refuses to start.

DO $$
DECLARE clashes text;
BEGIN
  SELECT string_agg(roles, '; ') INTO clashes FROM (
    SELECT string_agg(role || ' #' || id, ' + ') AS roles FROM (
      SELECT auth_subject, 'employee' AS role, id FROM employee
      UNION ALL SELECT auth_subject, 'employer', id FROM employer
      UNION ALL SELECT auth_subject, 'recruiter', id FROM recruiters
      UNION ALL SELECT auth_subject, 'mediator', id FROM mediators
    ) held WHERE auth_subject IS NOT NULL
    GROUP BY auth_subject HAVING count(*) > 1
  ) c;
  IF clashes IS NOT NULL THEN
    RAISE EXCEPTION 'Logins holding more than one role: %. Decide which each keeps, then restart.', clashes;
  END IF;
END $$;

CREATE TABLE IF NOT EXISTS login_roles (
  auth_subject VARCHAR(255) PRIMARY KEY,
  role         VARCHAR(20) NOT NULL CHECK (role IN ('employee', 'employer', 'recruiter', 'mediator')),
  created_at   TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE OR REPLACE FUNCTION claim_login_role() RETURNS trigger AS $$
DECLARE held text;
BEGIN
  IF NEW.auth_subject IS NULL THEN RETURN NEW; END IF;
  INSERT INTO login_roles (auth_subject, role) VALUES (NEW.auth_subject, TG_ARGV[0])
    ON CONFLICT (auth_subject) DO NOTHING;
  SELECT role INTO held FROM login_roles WHERE auth_subject = NEW.auth_subject;
  IF held IS DISTINCT FROM TG_ARGV[0] THEN
    -- LR001 is ours; identityService.js turns it into a message.
    RAISE EXCEPTION 'login already holds the role %', held USING ERRCODE = 'LR001', DETAIL = held;
  END IF;
  RETURN NEW;
END $$ LANGUAGE plpgsql;

CREATE OR REPLACE FUNCTION release_login_role() RETURNS trigger AS $$
BEGIN
  IF TG_OP = 'TRUNCATE' THEN
    DELETE FROM login_roles WHERE role = TG_ARGV[0];
  ELSIF TG_OP = 'DELETE' OR NEW.auth_subject IS DISTINCT FROM OLD.auth_subject THEN
    DELETE FROM login_roles WHERE auth_subject = OLD.auth_subject AND role = TG_ARGV[0];
  END IF;
  RETURN NULL;
END $$ LANGUAGE plpgsql;

DO $$
DECLARE t record;
BEGIN
  FOR t IN SELECT * FROM (VALUES
    ('employee', 'employee'), ('employer', 'employer'), ('recruiters', 'recruiter'), ('mediators', 'mediator')
  ) AS v(tbl, role) LOOP
    EXECUTE format('INSERT INTO login_roles (auth_subject, role) SELECT auth_subject, %L FROM %I
                    WHERE auth_subject IS NOT NULL ON CONFLICT DO NOTHING', t.role, t.tbl);
    EXECUTE format('DROP TRIGGER IF EXISTS login_role_claim ON %I', t.tbl);
    EXECUTE format('CREATE TRIGGER login_role_claim BEFORE INSERT OR UPDATE OF auth_subject ON %I
                    FOR EACH ROW EXECUTE FUNCTION claim_login_role(%L)', t.tbl, t.role);
    EXECUTE format('DROP TRIGGER IF EXISTS login_role_release ON %I', t.tbl);
    EXECUTE format('CREATE TRIGGER login_role_release AFTER DELETE OR UPDATE OF auth_subject ON %I
                    FOR EACH ROW EXECUTE FUNCTION release_login_role(%L)', t.tbl, t.role);
    EXECUTE format('DROP TRIGGER IF EXISTS login_role_truncate ON %I', t.tbl);
    EXECUTE format('CREATE TRIGGER login_role_truncate AFTER TRUNCATE ON %I
                    FOR EACH STATEMENT EXECUTE FUNCTION release_login_role(%L)', t.tbl, t.role);
  END LOOP;
END $$;
