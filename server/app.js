// The Express app: middleware and routes, without starting anything. server.js runs the
// migrations and checks and then listens; tests load this file to inspect the real routes.
const express = require('express');
const cors = require('cors');
const helmet = require('helmet');
const rateLimit = require('express-rate-limit');
require('dotenv').config();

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

module.exports = { app, allowedCorsOrigins };
