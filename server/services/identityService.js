// -----------------------------------------------------------------------------
// Identity resolution
//
// The canonical authorization primitive: resolve the calling user's DB record from
// their verified auth subject (the JWT `sub` claim, exposed as req.authSubject by
// verifyToken). Authorization decisions key off this cryptographically-proven
// identity and nothing else.
//
// There is deliberately no fallback. `auth_subject` is NOT NULL on employee and
// employer (migration 033), and it is written at record creation from the verified
// token, so every row is bound to an identity the moment it exists. A request whose
// subject matches no row is simply not that user — there is no secondary identifier
// worth consulting, and consulting one would reintroduce exactly the weakness this
// replaced: the client-supplied x-wallet-address header was previously trusted to
// name the caller, which let any authenticated user act as anyone else.
//
// Nothing here depends on wallets or on a blockchain, so this applies unchanged to
// any JWT-based auth provider.
// -----------------------------------------------------------------------------

const resolveRecord = async (Model, { authSubject }, options = {}) => {
  if (!authSubject) return null;
  // `options` carries an open transaction when the caller has one. Without it the lookup
  // takes a separate pool connection while the transaction holds another, which deadlocks
  // under concurrency against a small pool.
  return Model.findOne({ where: { auth_subject: authSubject }, ...options });
};

// Resolve the calling user's Employee record from the verified subject.
// Pass { transaction } when called inside an open transaction.
const resolveEmployee = (req, options = {}) => {
  // Checked before requiring the model layer: an unauthenticated request should cost
  // neither a query nor a connection.
  if (!req.authSubject) return Promise.resolve(null);
  const { Employee } = require('../models');
  return resolveRecord(Employee, { authSubject: req.authSubject }, options);
};

// Resolve the calling user's Employer record from the verified subject.
// Pass { transaction } when called inside an open transaction.
const resolveEmployer = (req, options = {}) => {
  if (!req.authSubject) return Promise.resolve(null);
  const { Employer } = require('../models');
  return resolveRecord(Employer, { authSubject: req.authSubject }, options);
};

// Resolve the calling Mediator record from the verified subject. Only an active mediator
// resolves: accepting an invitation binds auth_subject, but grants nothing until an admin
// confirms it. They used to be matched on verified email, which made the role follow an
// inbox rather than a person (#176).
// Pass { transaction } when called inside an open transaction.
const resolveMediator = (req, options = {}) => {
  if (!req.authSubject) return Promise.resolve(null);
  const { Mediator } = require('../models');
  return Mediator.findOne({ where: { auth_subject: req.authSubject, status: 'active' }, ...options });
};

// Resolve the calling Recruiter record from the verified subject. Only an active
// recruiter resolves. Recruiters self-sign up, so auth_subject is written at creation
// like employee/employer; they used to be matched on verified email, which tied the
// role to an inbox and shut out phone-only logins (#176).
// Pass { transaction } when called inside an open transaction.
const resolveRecruiter = (req, options = {}) => {
  if (!req.authSubject) return Promise.resolve(null);
  const { Recruiter } = require('../models');
  return Recruiter.findOne({ where: { auth_subject: req.authSubject, status: 'active' }, ...options });
};

// The one role this login holds: 'admin', 'employee', 'employer', 'recruiter', 'mediator', or
// null for a new login. Read from login_roles, which also covers a deactivated mediator or
// recruiter: they hold the role without being able to use it (#193).
const storedRole = async (authSubject) => {
  if (!authSubject) return null;
  const { sequelize } = require('../models');
  const [rows] = await sequelize.query(
    'SELECT role FROM login_roles WHERE auth_subject = :authSubject', { replacements: { authSubject } }
  );
  return rows[0]?.role || null;
};

const resolveRole = async (req) => (isAdminRequest(req) ? 'admin' : storedRole(req.authSubject));

// An admin login may hold no other role. If an existing user's email is added to
// ADMIN_EMAILS, or an admin email is linked to a user's login, they stay what they were and
// get no admin rights. If the role cannot be read, nobody is treated as admin on a guess:
// the request is answered "try again", as when Privy is unreachable.
const flagAdminConflict = async (req, lookup = storedRole) => {
  if (!isAdminRequest(req)) return;
  try {
    req.adminConflict = await lookup(req.authSubject);
  } catch (error) {
    console.error('Role lookup failed for an admin login:', error.message);
    req.adminConflict = 'unknown';
    req.contactLookupFailed = true;
  }
};

// Admin check keyed off the verified identity, using the email-based admin model
// (ADMIN_EMAILS). req.user.email is populated by verifyToken from a server-side Privy
// lookup keyed by the verified DID, so it reflects the authenticated user and is not
// client-supplied. ADMIN_EMAILS is server config, so the admin set cannot be granted
// through the application or the database.
const isAdminRequest = (req) => {
  if (req.adminConflict) return false;
  const adminEmails = (process.env.ADMIN_EMAILS || '')
    .split(',')
    .map((e) => e.trim().toLowerCase())
    .filter(Boolean);
  const email = req.user?.email?.toLowerCase();
  return !!email && adminEmails.includes(email);
};

module.exports = {
  resolveEmployee, resolveEmployer, resolveMediator, resolveRecruiter,
  isAdminRequest, resolveRecord, resolveRole, flagAdminConflict
};
