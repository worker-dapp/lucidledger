-- 036-mediator-invitations.sql
-- Mediators join by invitation and are recognised by login account, not email (#176).
--
-- Status flow: invited -> pending_confirmation -> active, and inactive when revoked,
-- rejected or deactivated. Accepting an invitation binds auth_subject (the verified JWT
-- `sub`), the wallet, email and phone, all read from the login. An admin then confirms.
--
-- Only a SHA-256 hash of the invitation token is stored, so reading this table does not
-- yield a usable link.

ALTER TABLE mediators ADD COLUMN IF NOT EXISTS auth_subject VARCHAR(255) UNIQUE;
ALTER TABLE mediators ADD COLUMN IF NOT EXISTS invited_email VARCHAR(255);
ALTER TABLE mediators ADD COLUMN IF NOT EXISTS invitation_token_hash VARCHAR(64) UNIQUE;
ALTER TABLE mediators ADD COLUMN IF NOT EXISTS invitation_expires_at TIMESTAMPTZ;

-- Rows created before invitations have no login bound. They are kept, because contracts
-- and disputes reference them, but switched off; an admin can send them an invitation.
UPDATE mediators SET status = 'inactive' WHERE status = 'active' AND auth_subject IS NULL;

ALTER TABLE mediators ALTER COLUMN status SET DEFAULT 'invited';

-- auth_subject has to be nullable while an invitation is open, so the guarantee is about
-- active rows: an active mediator always has a login and a wallet.
-- Dropped and re-added because migrations re-run on every startup.
ALTER TABLE mediators DROP CONSTRAINT IF EXISTS mediators_active_is_bound;
ALTER TABLE mediators ADD CONSTRAINT mediators_active_is_bound
    CHECK (status <> 'active' OR (auth_subject IS NOT NULL AND wallet_address IS NOT NULL));

COMMENT ON COLUMN mediators.email IS 'Contact email. The invited address until acceptance, then the verified login email. Never identity.';
COMMENT ON COLUMN mediators.wallet_address IS 'Smart wallet of the bound login, read from Privy on acceptance and confirmed by an admin';
COMMENT ON COLUMN mediators.status IS 'invited, pending_confirmation, active, inactive';
