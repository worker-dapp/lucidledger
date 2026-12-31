const fs = require('fs');
const path = require('path');
require('dotenv').config();

const { sequelize } = require('./config/database');
const { app, allowedCorsOrigins } = require('./app');
const { assertRoutesDeclared } = require('./utils/routePolicies');

const PORT = process.env.PORT || 3001;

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
      '040-usdc-currency.sql',
      '041-applied-terms.sql',
      '042-contract-check.sql',
      '043-withdrawn-offers.sql',
      '044-payment-check.sql',
      '045-contract-address-once.sql',
      '046-dispute-check.sql',
      '047-contract-cancelled.sql'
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
    // Every route must say who may use it. Checked before anything touches the database.
    const routeCount = assertRoutesDeclared(app);
    console.log(`✅ Invariant verified: all ${routeCount} routes declare who may use them`);

    // Then run migrations
    await runMigrationsOnStartup();

    // Confirm the migrations that matter actually took effect. Throwing here exits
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
