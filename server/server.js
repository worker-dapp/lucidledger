const express = require('express');
const cors = require('cors');
const helmet = require('helmet');
const rateLimit = require('express-rate-limit');
const fs = require('fs');
const path = require('path');
require('dotenv').config();

// Import database connection
const { sequelize } = require('./config/database');
const { Employee, Employer } = require('./models');
const MediatorController = require('./controllers/mediatorController');
const RecruiterController = require('./controllers/recruiterController');

// Import routes
const employeeRoutes = require('./routes/employeeRoutes');
const employerRoutes = require('./routes/employerRoutes');
const jobApplicationRoutes = require('./routes/jobApplicationRoutes');
const contractTemplateRoutes = require('./routes/contractTemplateRoutes');
const jobPostingRoutes = require('./routes/jobPostingRoutes');
const deployedContractRoutes = require('./routes/deployedContractRoutes');
const oracleVerificationRoutes = require('./routes/oracleVerificationRoutes');
const paymentTransactionRoutes = require('./routes/paymentTransactionRoutes');
const mediatorRoutes = require('./routes/mediatorRoutes');
const disputeHistoryRoutes = require('./routes/disputeHistoryRoutes');
const auditLogRoutes = require('./routes/auditLogRoutes');
const reportRoutes = require('./routes/reportRoutes');
const adminEmployerRoutes = require('./routes/adminEmployerRoutes');
const adminRoutes = require('./routes/adminRoutes');
const qrOracleRoutes = require('./routes/qrOracleRoutes');
const nfcOracleRoutes = require('./routes/nfcOracleRoutes');
const recruiterRoutes = require('./routes/recruiterRoutes');
const { rateLimitKey } = require('./middleware/authMiddleware');

const app = express();
const PORT = process.env.PORT || 3001;

// Security middleware
app.use(helmet());

// Rate limiting (disabled in development)
if (process.env.NODE_ENV === 'production') {
  // nginx terminates TLS and proxies every request, so without this req.ip is the
  // nginx container's address for all traffic and the IP fallback below collapses
  // into one global bucket. Exactly 1 — the single nginx hop. Never `true`: that
  // would trust a client-supplied X-Forwarded-For and hand the caller its own key
  // back, which is the defect this block exists to fix (#142).
  app.set('trust proxy', 1);

  // Key on the verified JWT subject, falling back to IP for anything unverified.
  // This previously read the x-wallet-address request header: a client-set value, so
  // rotating it per request bought unlimited fresh buckets, and setting it to another
  // user's (publicly visible, on-chain) wallet drained that user's quota. See
  // rateLimitKey in authMiddleware for why the fallback is what makes the key
  // unforgeable, and why per-user buckets still survive a shared NAT.
  const limiter = rateLimit({
    windowMs: 15 * 60 * 1000, // 15 minutes
    max: 300, // 300 req/15 min per authenticated user, or per IP for unauthenticated
    keyGenerator: rateLimitKey,
    message: 'Too many requests, please try again later.'
  });
  const adminLimiter = rateLimit({
    windowMs: 15 * 60 * 1000, // 15 minutes
    max: 50, // stricter limit for sensitive admin endpoints
    keyGenerator: rateLimitKey,
    message: 'Too many requests to admin endpoints, please try again later.'
  });
  app.use(limiter);
  app.use('/api/admin', adminLimiter);
  console.log('🛡️  Rate limiting enabled (production mode, keyed on verified JWT subject)');
} else {
  console.log('⚠️  Rate limiting disabled (development mode)');
}

// CORS configuration
// Supports both the browser dev app and Capacitor native WebViews.
const defaultCorsOrigins = [
  'http://localhost:5173',
  'https://localhost',
  'capacitor://localhost',
  'https://www.lucidledger.co'
];
const configuredCorsOrigins = (process.env.CORS_ORIGIN || '')
  .split(',')
  .map((origin) => origin.trim())
  .filter(Boolean);
const allowedCorsOrigins = [...new Set([
  ...defaultCorsOrigins,
  ...configuredCorsOrigins
])];

app.use(cors({
  origin: (origin, callback) => {
    // Allow same-origin/non-browser requests such as curl or server-to-server checks.
    if (!origin) {
      return callback(null, true);
    }

    if (allowedCorsOrigins.includes(origin)) {
      return callback(null, true);
    }

    return callback(new Error(`Not allowed by CORS: ${origin}`));
  },
  credentials: true
}));

// Body parsing middleware
app.use(express.json({ limit: '10mb' }));
app.use(express.urlencoded({ extended: true, limit: '10mb' }));

const { verifyToken } = require('./middleware/authMiddleware');
const { declarePolicy } = require('./middleware/authorize');
const healthCheck = () => declarePolicy('public', { reason: 'uptime checks; returns nothing private' });

// Health check endpoint
app.get('/health', healthCheck(), (req, res) => {
  res.status(200).json({
    success: true,
    message: 'Server is running',
    timestamp: new Date().toISOString()
  });
});

// API health check endpoint
app.get('/api/health', healthCheck(), (req, res) => {
  res.status(200).json({
    success: true,
    message: 'API is running',
    timestamp: new Date().toISOString(),
    version: '1.0.0'
  });
});

// Combined profile-status endpoint — replaces 3 sequential login lookups with 1 parallel call
const { LOOKUP_FAILED } = require('./utils/verifiedContact');
app.get('/api/profile-status', verifyToken,
  declarePolicy('handlerEnforced', { reason: 'returns only the caller\'s own role and profile, resolved by auth subject' }),
  async (req, res) => {
  // Resolve every role through the same resolvers authorization uses, so login routing
  // and authorization can never disagree about who the caller is. Mediator and recruiter
  // come back as the caller's own profile fields only; they used to be found here by an
  // iLike email match, which treated `_` in the caller's email as a wildcard and returned
  // someone else's whole row (GHSA-9v59).
  try {
    const { resolveRecord, resolveMediator, resolveRecruiter, resolveRole } = require('./services/identityService');
    const [role, employee, employer, mediator, recruiter] = await Promise.all([
      resolveRole(req),
      resolveRecord(Employee, { authSubject: req.authSubject }),
      resolveRecord(Employer, { authSubject: req.authSubject }),
      resolveMediator(req),
      resolveRecruiter(req),
    ]);
    // Without the email we cannot tell a new login from an admin's, so do not guess.
    if (!role && req.contactLookupFailed) {
      return res.status(LOOKUP_FAILED.status).json({ success: false, message: LOOKUP_FAILED.message });
    }
    res.json({
      success: true,
      data: {
        // The one role this login holds, or null. Set even when a mediator or recruiter has
        // been deactivated, in which case their profile below is null.
        role,
        employee: employee ?? null,
        employer: employer ?? null,
        mediator: mediator ? MediatorController.selfView(mediator) : null,
        recruiter: recruiter ? RecruiterController.selfView(recruiter) : null,
      },
    });
  } catch (err) {
    console.error('Error in profile-status:', err);
    res.status(500).json({ success: false, message: 'Error checking profile status' });
  }
});

// API routes
app.use('/api/employees', employeeRoutes);
app.use('/api/employers', employerRoutes);
app.use('/api/job-applications', jobApplicationRoutes);
app.use('/api/contract-templates', contractTemplateRoutes);
app.use('/api/job-postings', jobPostingRoutes);
app.use('/api/deployed-contracts', deployedContractRoutes);
app.use('/api/oracle-verifications', oracleVerificationRoutes);
app.use('/api/payment-transactions', paymentTransactionRoutes);
app.use('/api/mediators', mediatorRoutes);
app.use('/api/dispute-history', disputeHistoryRoutes);
app.use('/api/audit-log', auditLogRoutes);
app.use('/api/reports', reportRoutes);
app.use('/api/admin', adminRoutes);
app.use('/api/admin/employers', adminEmployerRoutes);
app.use('/api', qrOracleRoutes);
app.use('/api', nfcOracleRoutes);
app.use('/api/recruiters', recruiterRoutes);

// 404 handler
app.use('*', (req, res) => {
  res.status(404).json({
    success: false,
    message: 'Route not found'
  });
});

// Global error handler
app.use((err, req, res, next) => {
  console.error('Global error handler:', err);
  res.status(500).json({
    success: false,
    message: 'Internal server error',
    error: process.env.NODE_ENV === 'development' ? err.message : 'Something went wrong'
  });
});

// Function to run migrations on startup
async function runMigrationsOnStartup() {
  try {
    console.log('🔍 Running database migrations...');
    const migrationsDir = path.join(__dirname, 'migrations');

    if (!fs.existsSync(migrationsDir)) {
      console.log('⚠️  Migrations directory not found, skipping...');
      return;
    }

    // Get all SQL migration files in order
    const migrationFiles = [
      'create-all-tables.sql',
      '001-create-contract-templates.sql',
      '002-create-job-postings.sql',
      '003-update-job-applications.sql',
      '004-update-saved-jobs.sql',
      '005-remove-old-jobs-table.sql',
      '006-make-job-id-nullable.sql',
      '007-create-deployed-contracts.sql',
      '008-create-oracle-verifications.sql',
      '009-create-payment-transactions.sql',
      '010-create-mediators.sql',
      '011-add-mediator-to-deployed-contracts.sql',
      '012-create-dispute-history.sql',
      '013-add-employer-approval.sql',
      '014-add-employee-profile-fields.sql',
      '015-contract-version-and-oracle-addresses.sql',
      '016-offer-signature.sql',
      '017-allow-repeat-contracts-per-worker.sql',
      '018-fix-email-wallet-constraints.sql',
      '019-add-contract-snapshot.sql',
      '020-add-snapshot-to-job-applications.sql',
      '021-add-employee-profile-tier2.sql',
      '022-create-audit-log.sql',
      '023-fix-payment-tx-hash-constraint.sql',
      '024-add-employer-id-to-audit-log.sql',
      '025-qr-oracle.sql',
      '026-nfc-oracle.sql',
      '027-drop-duplicate-email-constraints.sql',
      '028-create-recruiters.sql',
      '029-add-recruiter-to-job-postings.sql',
      '030-create-recruiter-fee-payments.sql',
      '031-link-recruiter-fee-to-deployed-contract.sql',
      '032-add-auth-subject.sql',
      '033-auth-subject-not-null.sql',
      '034-add-recruiter-auth-subject.sql',
      '035-recruiter-auth-subject-not-null.sql',
      '036-mediator-invitations.sql',
      '037-recruiter-fee-tx-once.sql',
      '038-one-role-per-login.sql',
      '039-signed-offers.sql',
      '040-usdc-currency.sql'
    ];

    for (const file of migrationFiles) {
      const migrationPath = path.join(migrationsDir, file);

      if (fs.existsSync(migrationPath)) {
        try {
          console.log(`  📄 Running ${file}...`);
          const migrationSQL = fs.readFileSync(migrationPath, 'utf8');
          await sequelize.query(migrationSQL);
          console.log(`  ✅ ${file} completed`);
        } catch (fileError) {
          console.log(`  ⚠️  ${file} failed (this is usually fine if tables already exist):`, fileError.message);
          // Continue to next migration even if this one fails
        }
      } else {
        console.log(`  ⚠️  ${file} not found, skipping...`);
      }
    }

    console.log('✅ All database migrations completed successfully!');
  } catch (error) {
    // Don't crash the server if migrations fail (tables might already exist)
    console.error('⚠️  Migration failed (this is usually fine if tables already exist):', error.message);
  }
}

// Verify invariants that authorization depends on.
//
// runMigrationsOnStartup deliberately swallows per-file errors, because most migrations
// are idempotent and re-running them is expected to fail harmlessly. That tolerance is
// wrong for a migration whose whole purpose is to make an unsafe state impossible: if
// 033 fails, the server would otherwise start with auth_subject still nullable, and
// rows could be written that no authorization path can ever resolve.
//
// So assert the outcome rather than trusting the migration ran. This also catches the
// case where the migration "succeeded" but the column was later altered back.
async function verifyCriticalInvariants() {
  const tables = ['employee', 'employer', 'recruiters'];
  const [rows] = await sequelize.query(`
    SELECT table_name, is_nullable
    FROM information_schema.columns
    WHERE column_name = 'auth_subject' AND table_name IN (:tables)
  `, { replacements: { tables } });

  const byTable = Object.fromEntries(rows.map((r) => [r.table_name, r.is_nullable]));
  const broken = tables.filter((t) => byTable[t] !== 'NO');

  if (broken.length) {
    throw new Error(
      `auth_subject must be NOT NULL on ${broken.join(' and ')} (found: ` +
      broken.map((t) => `${t}=${byTable[t] ?? 'column missing'}`).join(', ') + '). ' +
      'Migration 033 (employee, employer) or 035 (recruiters) did not take effect — most likely because ' +
      'rows with a NULL auth_subject exist, which ALTER ... SET NOT NULL refuses. ' +
      'Those rows cannot be authorized by any code path. Clear them (or assign subjects) ' +
      'and restart. Refusing to start rather than serve unauthorizable records.'
    );
  }

  // A mediator has no login until they accept an invitation, so for mediators the rule is
  // that no ACTIVE row may lack one (migration 036).
  const [[check]] = await sequelize.query(`
    SELECT count(*)::int AS n FROM pg_constraint
    WHERE conname = 'mediators_active_is_bound' AND conrelid = 'mediators'::regclass AND convalidated
  `);
  if (check.n !== 1) {
    throw new Error(
      'The mediators_active_is_bound constraint is missing: migration 036 did not take effect. ' +
      'Refusing to start rather than allow an active mediator with no login bound.'
    );
  }

  // One login, one role (migration 038). It installs all three triggers on each of the four
  // role tables or, if any login already holds two roles, none of them.
  const [[triggers]] = await sequelize.query(`
    SELECT count(*)::int AS n FROM pg_trigger
    WHERE tgname IN ('login_role_claim', 'login_role_release', 'login_role_truncate') AND tgenabled = 'O'
      AND tgrelid IN ('employee'::regclass, 'employer'::regclass, 'recruiters'::regclass, 'mediators'::regclass)
  `);
  if (triggers.n !== 12) {
    throw new Error(
      'One role per login is not enforced: migration 038 did not take effect, most likely because a ' +
      'login already holds two roles (see its error above). Refusing to start.'
    );
  }

  console.log('✅ Invariant verified: auth_subject is NOT NULL on employee, employer and recruiters, and on every active mediator');
}

// Start server with automatic migrations
async function startServer() {
  try {
    // Run migrations first
    await runMigrationsOnStartup();

    // Then confirm the migrations that matter actually took effect. Throwing here exits
    // the process via the catch below — deliberate, and the reason the guarantee holds.
    await verifyCriticalInvariants();
    
    // Then start the server
    app.listen(PORT, () => {
      console.log(`🚀 Server is running on port ${PORT}`);
      console.log(`📦 Environment: ${process.env.NODE_ENV || 'development'}`);
      console.log(`🌐 CORS Origins: ${allowedCorsOrigins.join(', ')}`);
    });
  } catch (error) {
    console.error('❌ Failed to start server:', error);
    process.exit(1);
  }
}

// Start the server
startServer();

module.exports = app;
