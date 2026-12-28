const crypto = require('node:crypto');

const INVITATION_DAYS = 7;

// Only the hash is stored. The token is 256 random bits, so a plain SHA-256 is enough:
// there is nothing to guess, unlike a password.
const hashToken = (token) => crypto.createHash('sha256').update(String(token)).digest('hex');

const createInvitationToken = (now = Date.now()) => {
  const token = crypto.randomBytes(32).toString('base64url');
  return {
    token,
    hash: hashToken(token),
    expiresAt: new Date(now + INVITATION_DAYS * 24 * 60 * 60 * 1000)
  };
};

// The site's own address, from server config and never from the request's Host header,
// which a caller controls and could use to point an emailed link at another site.
const siteUrl = () => (process.env.APP_BASE_URL
  || (process.env.CORS_ORIGIN || '').split(',')[0].trim()
  || 'http://localhost:5173').replace(/\/+$/, '');

// The token goes in the URL fragment, which browsers do not send to servers, so it stays
// out of access logs and Referer headers.
const invitationUrl = (token) => `${siteUrl()}/mediator-invitation#token=${token}`;

module.exports = { INVITATION_DAYS, hashToken, createInvitationToken, invitationUrl };
