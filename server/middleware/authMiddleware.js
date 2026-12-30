const jwt = require('jsonwebtoken');
const jwksClient = require('jwks-rsa');
const { PrivyClient } = require('@privy-io/server-auth');
const { isAdminRequest, flagAdminConflict } = require('../services/identityService');
const { LOOKUP_FAILED } = require('../utils/verifiedContact');

// Privy JWKS endpoint for token verification (Privy uses ES256)
const PRIVY_APP_ID = process.env.PRIVY_APP_ID;
const PRIVY_JWKS_URL = process.env.PRIVY_JWKS_URL;
const PRIVY_ISSUER = process.env.PRIVY_ISSUER || 'privy.io';

// Create JWKS client with caching (24-hour cache for performance)
const client = PRIVY_JWKS_URL
  ? jwksClient({
      jwksUri: PRIVY_JWKS_URL,
      cache: true,
      cacheMaxEntries: 5,
      cacheMaxAge: 86400000, // 24 hours in milliseconds
      rateLimit: true,
      jwksRequestsPerMinute: 10,
    })
  : null;

/**
 * Retrieves the signing key from Privy JWKS endpoint.
 * @param {string} kid - Key ID from token header
 * @returns {Promise<string>} - Public key for verification
 */
const getSigningKey = (kid) => {
  return new Promise((resolve, reject) => {
    if (!client) {
      reject(new Error('JWKS client not configured'));
      return;
    }
    client.getSigningKey(kid, (err, key) => {
      if (err) {
        reject(err);
        return;
      }
      const signingKey = key.getPublicKey();
      resolve(signingKey);
    });
  });
};

/**
 * Verifies a JWT token using Privy JWKS.
 * This properly validates the ES256/RS256 signature, unlike jwt.decode().
 *
 * @param {string} token - JWT token to verify
 * @returns {Promise<object>} - Decoded and verified token payload
 */
const verifyJWTWithJWKS = async (token) => {
  // First decode the header to get the key ID (kid)
  const decoded = jwt.decode(token, { complete: true });

  if (!decoded || !decoded.header) {
    throw new Error('Invalid token format');
  }

  const kid = decoded.header.kid;
  if (!kid) {
    throw new Error('Token header missing key ID (kid)');
  }

  // Get the public key from JWKS
  const signingKey = await getSigningKey(kid);

  // Verify the token with the public key
  // Privy uses ES256 algorithm for access tokens
  const verified = jwt.verify(token, signingKey, {
    algorithms: ['ES256', 'RS256'],
    issuer: PRIVY_ISSUER,
    audience: PRIVY_APP_ID,
    clockTolerance: 30, // 30 seconds tolerance for clock skew
  });

  return verified;
};

/**
 * Builds a rate-limit key the client cannot choose.
 *
 * The limiter mounts before any route, so req.authSubject does not exist yet — it is
 * set by verifyToken further down the stack. This verifies the bearer token itself
 * (JWKS keys are cached for 24h, so after the first request it is a local signature
 * check) and keys on the verified `sub`.
 *
 * Anything unverified falls back to the IP: no token, a malformed token, a bad
 * signature, an unknown kid, Privy unconfigured. That is what makes the key
 * unforgeable — an attacker rotating junk tokens cannot mint fresh buckets, because
 * every junk token lands on their own IP's bucket.
 *
 * Keying on the verified sub also preserves the property the old header-based key was
 * reaching for: users behind one NAT (a classroom, a workplace) hold separate buckets,
 * since each presents a different valid token.
 *
 * @param {object} req - Express request
 * @returns {Promise<string>} - Rate limit bucket key
 */
const rateLimitKey = async (req) => {
  const authHeader = req.headers['authorization'];
  const token = authHeader && authHeader.split(' ')[1];

  if (!token) return `ip:${req.ip}`;

  try {
    const verified = await verifyJWTWithJWKS(token);
    return verified?.sub ? `sub:${verified.sub}` : `ip:${req.ip}`;
  } catch {
    // Unverifiable token — do not let it name a bucket.
    return `ip:${req.ip}`;
  }
};

// Puts the login's verified email, phone and wallet on req.user. Retried once. If Privy
// stays unreachable the request continues, since most endpoints need none of these, but
// it is flagged: an admin or someone signing up must be told "try again", not be treated
// as having no email or phone (#145).
const attachContact = async (req, privy) => {
  if (!privy || !req.authSubject) return;
  for (let attempt = 1; attempt <= 2; attempt += 1) {
    try {
      const privyUser = await privy.getUser(req.authSubject);
      req.user.email = privyUser?.email?.address?.toLowerCase() || null;
      req.user.phone = privyUser?.phone?.number || null;
      req.user.smartWallet = privyUser?.smartWallet?.address || null;
      // The keys that sign for this login. A smart wallet is a contract and cannot sign itself.
      req.user.signingWallets = (privyUser?.linkedAccounts || [])
        .filter((account) => account.type === 'wallet' && account.address)
        .map((account) => account.address);
      return;
    } catch (error) {
      console.error(`Privy user lookup failed (attempt ${attempt} of 2):`, error.message);
    }
  }
  req.contactLookupFailed = true;
};

const verifyToken = async (req, res, next) => {
  // 1. Get token from header
  const authHeader = req.headers['authorization'];
  const token = authHeader && authHeader.split(' ')[1]; // "Bearer <TOKEN>"

  if (!token) {
    return res.status(401).json({
      success: false,
      message: 'Access denied. No token provided.'
    });
  }

  // Check if Privy environment is configured
  if (!PRIVY_APP_ID || !PRIVY_JWKS_URL) {
    console.error('PRIVY_APP_ID or PRIVY_JWKS_URL not configured - cannot verify tokens');
    return res.status(500).json({
      success: false,
      message: 'Authentication misconfigured'
    });
  }

  try {
    // Debug: decode token to see actual issuer (without verification)
    const decoded = jwt.decode(token);
    if (decoded && decoded.iss) {
      console.log('JWT actual issuer:', decoded.iss);
      console.log('JWT expected issuer:', PRIVY_ISSUER);
    }

    // 2. Verify the token with JWKS (proper RS256 signature verification)
    const verified = await verifyJWTWithJWKS(token);

    // 3. Validate required claims
    if (!verified.sub && !verified.userId && !verified.id) {
      console.warn('Token verified but missing user identifier');
    }

    // 4. Check token expiration (jwt.verify handles this, but double-check)
    if (verified.exp && Date.now() >= verified.exp * 1000) {
      return res.status(403).json({
        success: false,
        message: 'Token has expired.'
      });
    }

    // 5. Attach user info to request
    req.user = verified;

    // Expose the verified auth subject (JWT `sub`) as the canonical identity for
    // authorization. Controllers resolve the DB record from this via identityService.
    req.authSubject = verified.sub || null;

    // 6. Look up user's email and phone from Privy (since JWT only has DID). Both are
    // verified by Privy (one-time code) and server-derived, so they are safe to store
    // as contact details — never to authorize on, except the admin email check.
    await attachContact(req, privyClient);
    await flagAdminConflict(req);

    // 7. Proceed to the route
    next();
  } catch (error) {
    console.error('Token verification failed:', error.message);

    // Provide specific error messages for common issues
    let message = 'Invalid token.';
    if (error.name === 'TokenExpiredError') {
      message = 'Token has expired.';
    } else if (error.name === 'JsonWebTokenError') {
      message = 'Token signature verification failed.';
    } else if (error.message.includes('Unable to find')) {
      message = 'Token signing key not found.';
    }

    // 401, not 403: the credential is bad, so logging in again is what fixes it (#145).
    res.status(401).json({
      success: false,
      message,
      error: process.env.NODE_ENV === 'development' ? error.message : undefined
    });
  }
};

// Optional authentication middleware - allows requests with or without tokens
// Used for endpoints that should work for both authenticated and anonymous users
const optionalAuth = async (req, res, next) => {
  // 1. Get token from header
  const authHeader = req.headers['authorization'];
  const token = authHeader && authHeader.split(' ')[1]; // "Bearer <TOKEN>"

  // If no token, proceed without authentication
  if (!token) {
    req.user = null;
    return next();
  }

  // Check if Privy environment is configured
  if (!PRIVY_APP_ID || !PRIVY_JWKS_URL) {
    console.error('PRIVY_APP_ID or PRIVY_JWKS_URL not configured - cannot verify tokens');
    req.user = null;
    return next();
  }

  try {
    // 2. Verify the token with JWKS
    const verified = await verifyJWTWithJWKS(token);

    // 3. Attach user info to request if token is valid. Handlers find the caller's record
    // from authSubject, as with verifyToken; without it everyone looks logged out.
    req.user = verified;
    req.authSubject = verified.sub || null;

    // 4. Proceed to the route
    next();
  } catch (error) {
    // Log the error but don't reject the request
    console.warn('Token verification failed (non-fatal):', error.message);
    req.user = null;
    next();
  }
};

// Privy server client for looking up user details (email) by DID
const PRIVY_APP_SECRET = process.env.PRIVY_APP_SECRET;
const privyClient = (PRIVY_APP_ID && PRIVY_APP_SECRET)
  ? new PrivyClient(PRIVY_APP_ID, PRIVY_APP_SECRET)
  : null;

// Admin verification middleware - checks if user's email is in ADMIN_EMAILS env var
// Must be used AFTER verifyToken middleware
const verifyAdmin = (req, res, next) => {
  if (!process.env.ADMIN_EMAILS) {
    console.error('ADMIN_EMAILS environment variable is not set');
    return res.status(500).json({ success: false, message: 'Admin access not configured' });
  }

  if (req.contactLookupFailed) {
    return res.status(LOOKUP_FAILED.status).json({ success: false, message: LOOKUP_FAILED.message });
  }

  if (req.adminConflict) {
    return res.status(403).json({
      success: false,
      message: 'This login already has another role, so it cannot be used as an admin. Use a separate login for admin.'
    });
  }

  if (!isAdminRequest(req)) {
    return res.status(403).json({ success: false, message: 'Admin access required' });
  }

  req.isAdmin = true;
  req.adminEmail = req.user.email;
  next();
};
// Declares every route behind this check as admin-only, in the form authorize() uses, so
// those routes need nothing more on their own lines.
verifyAdmin.policy = 'admin';
verifyAdmin.enforced = true;

const requireApprovedEmployer = async (req, res, next) => {
  try {
    // Resolve the employer from the verified auth subject alone. No wallet, no header,
    // no fallback — resolveEmployer does a single lookup keyed on the JWT `sub`.
    const { resolveEmployer } = require('../services/identityService');
    const employer = await resolveEmployer(req);

    if (!employer) {
      return res.status(403).json({ success: false, message: 'Employer profile not found' });
    }

    if (employer.approval_status !== 'approved') {
      return res.status(403).json({
        success: false,
        message: 'Your employer account is pending approval. You cannot perform this action until approved.',
        approval_status: employer.approval_status
      });
    }

    req.employer = employer;
    next();
  } catch (error) {
    console.error('requireApprovedEmployer error:', error.message);
    return res.status(500).json({ success: false, message: 'Error verifying employer status' });
  }
};

// Authenticates requests from registered kiosk devices.
// Reads the raw bearer token from x-kiosk-token, hashes it, and looks up
// the matching kiosk_devices row. Attaches req.kioskDevice on success.
const kioskAuth = async (req, res, next) => {
  const rawToken = req.headers['x-kiosk-token'];
  if (!rawToken) {
    return res.status(401).json({ success: false, message: 'Kiosk token required' });
  }

  try {
    const crypto = require('crypto');
    const { KioskDevice } = require('../models');
    const tokenHash = crypto.createHash('sha256').update(rawToken).digest('hex');
    const kiosk = await KioskDevice.findOne({
      where: { device_token_hash: tokenHash, status: 'active' }
    });

    if (!kiosk) {
      return res.status(401).json({ success: false, message: 'Invalid or inactive kiosk token' });
    }

    req.kioskDevice = kiosk;
    next();
  } catch (error) {
    console.error('kioskAuth error:', error.message);
    return res.status(500).json({ success: false, message: 'Error verifying kiosk token' });
  }
};

module.exports = { verifyToken, attachContact, optionalAuth, verifyAdmin, requireApprovedEmployer, kioskAuth, rateLimitKey };
