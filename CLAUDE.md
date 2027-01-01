# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## CRITICAL: Never Push Without Explicit User Approval

**NEVER run `git push` without the user explicitly asking you to push.** Pushing to `main` triggers a CI/CD pipeline that takes ~10 minutes. Always commit locally and wait for the user to say "push" or "deploy". This applies even after committing — stop at `git commit` and report back.

## Common Commands

### Development
```bash
# Backend (server/)
npm run dev          # Start with nodemon (auto-reload)
npm start            # Start production mode
npm run migrate      # Run database migrations

# Frontend (client/)
npm run dev          # Start Vite dev server (port 5173)
npm run build        # Production build
npm run lint         # Run ESLint
npm run preview      # Preview production build
```

### Docker
```bash
# Development
docker compose up --build                              # Build and start all services
docker compose logs -f [backend|frontend]              # View logs

# Production (automated via CI/CD, manual commands for reference)
docker compose -f docker-compose.nginx.yml up -d --build
```

**Important**: After adding new npm packages, the Docker container must be rebuilt — `docker compose restart` does NOT re-run `npm install`. The anonymous `node_modules` volume persists across regular rebuilds, so new packages require: `docker compose down -v && docker compose up -d --build`. (Warning: `-v` also removes the postgres data volume — only use in dev.)

**Workflow rule**: Test changes locally in Docker before committing, pushing to main, creating pull requests, or merging pull requests.

### Database
```bash
# Migrations run automatically on server startup via server.js
# Manual migration (if needed):
cd server && npm run migrate

# Reset all data (dev/test only):
cd server && npm run db:reset
```

## Architecture Overview

### One Login, One Role (#193)
This is a job marketplace platform with **two main user roles**:
- **Employees (Workers)**: Browse jobs, apply, track applications, sign contracts, receive USDC payments
- **Employers**: Create jobs, review applications, deploy smart contracts, manage workforce

**Each login holds exactly one role**: worker, employer, recruiter, mediator or admin. Someone who
needs two uses two logins, each with its own email and phone.
- The database enforces it: triggers on the four role tables keep `login_roles`, one row per login
  (migration 038). `verifyCriticalInvariants()` refuses to start without them. Never write to
  `login_roles` directly.
- Sign-up handlers check `roleProblem(await resolveRole(req), role)` first, for a clear message.
- A deactivated mediator keeps the role until an admin deletes them or sends a new invitation.
- Admins come from `ADMIN_EMAILS`. An admin login that also holds a role gets no admin rights.
- It does not stop one person using two logins; that is #192. `isSelfDealing` stays as a backstop.

**Additional roles**:
- **Mediators**: Resolve disputed contracts (DB-backed role, invited and confirmed by admin)
- **Admins**: Approve employers, manage mediators, deploy factory contracts (email-based via `ADMIN_EMAILS` env var)

**Role Navigation** (`client/src/utils/roles.js`): the server says which role a login holds (`role`
from `GET /api/profile-status`), and `resolveLanding` sends it to that role's home page. Someone who
picks another side sees `WrongRoleNotice`. `localStorage` (`persistedUserRole`, or `pendingRole`
before sign-up) only decides which pages show; use the helpers, not raw keys.

### Authentication Flow (Privy)

1. **Privy Integration** (`@privy-io/react-auth`)
   - Provider: `<PrivyProvider>` in `client/src/App.jsx`
   - Auth methods: Email, phone, or wallet connection
   - Smart wallets: `<SmartWalletsProvider>` from `@privy-io/react-auth/smart-wallets`
   - Embedded wallets created on login for users without wallets
   - Default chain: Base Sepolia

2. **Custom `useAuth` Hook** (`client/src/hooks/useAuth.js`)
   - Wraps Privy's `usePrivy`, `useWallets`, `useSmartWallets`, `useLinkAccount`, `useUpdateAccount`
   - Returns: `user`, `isAuthenticated`, `isLoading`, `login`, `logout`, `getAccessToken`, `primaryWallet`, `smartWalletClient`, `smartWalletAddress`, `linkEmail`, `linkPhone`, `updateEmail`, `updatePhone`
   - Accepts optional `linkCallbacks` and `updateCallbacks` params for account linking/updating
   - `logout()` clears app localStorage keys before calling Privy logout

3. **Backend Token Verification** (`server/middleware/authMiddleware.js`)
   - Verifies Privy JWT access tokens via JWKS endpoint (ES256/RS256)
   - Caches signing keys for 24 hours
   - Looks up user email from Privy DID via `@privy-io/server-auth` PrivyClient
   - Exports: `verifyToken`, `optionalAuth`, `verifyAdmin`
   - Admin verification checks user email against `ADMIN_EMAILS` env var

4. **Post-Auth Profile Check** (`AppContent` component in `App.jsx`)
   - Reads `role` from `GET /api/profile-status` (keyed on `auth_subject`)
   - New logins → `/user-profile` for profile creation
   - Existing logins → their role's home page (workers may stay on the public pages)

### Identity & Authorization (read this before touching any controller)

**`auth_subject` is the only identity.** It stores the verified JWT `sub` (the Privy DID),
is `NOT NULL` on `employee`, `employer` and `recruiters`, and is written at record creation from the
verified token. Authorization resolves the caller's record from it and from nothing else.

```js
const { resolveEmployee, resolveEmployer, isAdminRequest } = require('../services/identityService');
const caller = await resolveEmployer(req);   // keyed on req.authSubject, set by verifyToken
```

**Never authorize on anything the client supplies.** In particular:
- `x-wallet-address` is a client-set header. It once drove authorization in 13 places; any
  authenticated user could send someone else's address and be treated as them. Removed entirely;
  do not add it back.
- Do not compare a record's owner against an id taken from `req.body` / `req.query` / `req.params`.
  That pattern reads like a check but consults nothing the caller cannot control.
- For list endpoints, **derive** the filter from the caller; never accept `?employer_id=`.

**Every route declares who may use it (#153).** Put `authorize('<policy>', ...)` on the route, or
`declarePolicy('<kind>')` where there is no single record to check, after `verifyToken` (or
`kioskAuth`) and before the handler. `verifyAdmin` counts as a declaration. The policies are
described in `server/middleware/authorize.js`.
- `assertRoutesDeclared()` (`server/utils/routePolicies.js`) checks the real app: the server refuses
  to start, and `npm test` fails in CI, if a route has no rule or no login check before it.
- `authorize()` enforces its rule and loads the record as `req.resource`; use that, don't refetch by
  an id from the request. `declarePolicy()` is only a label, so the handler must do what it says.
- The check can't see a handler mounted with `app.use('/path', fn)`. Use `router.get()` and so on.

**Startup invariant:** `verifyCriticalInvariants()` in `server.js` asserts `auth_subject` is
`NOT NULL` after migrations and refuses to start otherwise. The migration runner catches and
logs per-file errors and continues, so a failed migration alone does not stop the server —
that assertion is what makes the guarantee real. Do not remove it.

**Being involved in a record is not permission for every change to it.** Route guards check the
first; `server/utils/applicationRules.js` holds who may make each application status change, and
what recording a contract or recruiter fee requires. `deployed` and `completed` are set only by
the server. Add new status changes to that table, never as a check in a handler.

**Email, phone and wallet address are copied from the login**, on every role, by the server
(`utils/verifiedContact.js`), never from the request body. Employers, recruiters and mediators
need both; workers may have either. If Privy cannot be reached, `verifyToken` sets
`req.contactLookupFailed`: anything that depends on them, admin included, must
answer 503 and not treat the caller as having none.

`recruiters` carry `auth_subject` too (migrations 034 and 035), written at self-signup;
`resolveRecruiter` keys on it. Recruiter email and phone are copied from the verified Privy login (`req.user.email` /
`req.user.phone`), never from the body, and signup requires both.

`mediators` join by invitation (migration 036): `invited → pending_confirmation → active`, or
`inactive`. An admin creates a single-use link that expires in 7 days; accepting it binds the
caller's `auth_subject`, with email, phone and smart wallet all read from the Privy login, and
an admin then confirms. `resolveMediator` keys on `auth_subject` and returns active rows only.
`auth_subject` is nullable here, so the startup invariant checks the `mediators_active_is_bound`
constraint instead. There is no endpoint to change a mediator's wallet: deactivate and send a new
invitation, so an admin confirms it again. Only the token's hash is stored, and invitation email
is optional (`RESEND_API_KEY`, `EMAIL_FROM`); without it the admin copies the link.

No role is resolved by email. The only identity check on email is admin (`ADMIN_EMAILS`).

**Unfixed security issues are private.** They live as GitHub Security Advisories (Security
tab), not as public issues; the public issues are redacted stubs. Add new ones the same way.

### Database Architecture (PostgreSQL + Sequelize)

**Connection**: AWS RDS with SSL (`server/config/database.js`)

**Core Models** (`server/models/`):
- `Employee` - Worker profile (name, email, phone, wallet_address, skills, work_experience)
- `Employer` - Company profile (employee fields + company_name, description, industry, size, approval_status)
- `JobPosting` - Job listings with oracle config (positions_available, positions_filled, selected_oracles)
- `JobApplication` - Links employees to jobs (application_status, offer_accepted_at)
- `SavedJob` - Employee's saved jobs (removed when application is submitted)
- `SignedOffer` - What a worker signed: message, signature, signing address (append-only)
- `ContractTemplate` - Reusable contract templates for employers
- `DeployedContract` - On-chain contract records (contract_address, status, payment_amount, mediator_id)
- `OracleVerification` - Oracle verification records
- `PaymentTransaction` - Payment history (tx_hash, amount, currency, from/to addresses)
- `Mediator` - Mediator accounts (name, email, wallet_address, status)
- `DisputeHistory` - Dispute resolution records

**Migration System**:
- SQL files in `server/migrations/` (001 through 047)
- Auto-run on server startup (`server.js` `runMigrationsOnStartup()`)
- Idempotent — tables created with `IF NOT EXISTS`
- **CRITICAL**: Every new `.sql` migration file MUST also be added to the `migrationFiles` array in `server/server.js` `runMigrationsOnStartup()` or it will never run and the table won't exist in production.

### Frontend Architecture

**Component Organization**:
- `src/EmployeePages/` - Worker pages (EmployeeJobsPage, JobTracker, EmployeeProfile, SupportCenter)
- `src/EmployerPages/` - Employer pages (ContractFactory, WorkforceDashboard, Dispute, EmployerProfile)
- `src/EmployerPages/ContractFactory/` - Tabbed recruitment hub (PostedJobsTab, ApplicationReviewTab, AwaitingDeploymentTab, JobCreationWizard, ContractLibrary)
- `src/pages/` - Shared pages (LandingPage, EmployerLandingPage, UserProfile, MediatorResolution, Admin*)
- `src/components/` - Shared components (Navbar, Footer, ProtectedRoute, BetaBanner, IdleTimeoutWarning)
- `src/services/api.js` - Centralized API client (all backend calls)
- `src/contracts/` - Smart contract ABIs and interaction helpers

**Routing** (React Router v6 in `App.jsx`):
```
# Public
/                      → LandingPage (employee-facing)
/employers             → EmployerLandingPage
/about-us              → AboutPage

# Onboarding (protected)
/user-profile          → UserProfile (initial profile creation)

# Employee (protected, requiredRole="employee")
/job-search            → EmployeeJobsPage
/job-tracker           → JobTracker
/employee-profile      → EmployeeProfile
/support-center        → SupportCenter

# Employer (protected, requiredRole="employer")
/contract-factory      → ContractFactory (main employer hub)
/workforce             → WorkforceDashboard
/review-completed-contracts → ReviewCompletedContracts
/dispute               → Dispute
/employer-profile      → EmployerProfile
/employer-support      → EmployerSupportCenter

# Mediator (self-validates via DB)
/resolve-disputes      → MediatorResolution
/mediator-invitation   → MediatorInvitation (accept an invitation link)

# Admin (wrapped in AdminGate, which asks the server for the role)
/admin                 → AdminDashboard
/admin/employers       → AdminEmployers (approve/reject employers)
/admin/mediators       → AdminMediators
/admin/deploy-factory  → AdminDeployFactory
```

**API Client Pattern** (`src/services/api.js`):
- Singleton class export: `import apiService from '../services/api'`
- Automatically includes Privy access token in Authorization header
- Base URL from `VITE_API_BASE_URL` env var

### Backend Architecture (Express + MVC)

**Pattern**: Class-based controllers with static methods
- Controllers: `server/controllers/` (employeeController, employerController, jobPostingController, deployedContractController, mediatorController, etc.)
- Routes: `server/routes/` (mount controllers, apply verifyToken middleware)
- All routes prefixed with `/api` and protected by auth middleware

**API Route Prefixes** (from `server/app.js`, which sets up the app; `server.js` runs migrations and
checks, then starts it):
```
/api/employees              → employeeRoutes
/api/employers              → employerRoutes
/api/job-applications       → jobApplicationRoutes
/api/contract-templates     → contractTemplateRoutes
/api/job-postings           → jobPostingRoutes
/api/deployed-contracts     → deployedContractRoutes
/api/oracle-verifications   → oracleVerificationRoutes
/api/payment-transactions   → paymentTransactionRoutes
/api/mediators              → mediatorRoutes
/api/dispute-history        → disputeHistoryRoutes
/api/admin/employers        → adminEmployerRoutes
```

**Security Stack**:
- Helmet (security headers)
- Rate limiting: 100 requests per 15 min per IP (production only)
- CORS: Configured via `CORS_ORIGIN` env var
- Body size limit: 10mb
- Privy JWT verification via JWKS
- Admin email verification via Privy server SDK
- Self-dealing prevention: blocks applying to your own jobs, comparing `auth_subject`.

### Blockchain Integration

**Core Product Invariant (important)**:
- Lucid Ledger is an **on-chain wage escrow** system, not an off-chain payroll attestation app.
- Employer funds are locked in USDC escrow before work begins and released/refunded by smart contract logic.
- In the current design, payment amounts and wallet addresses are on-chain-visible (contract state/events + ERC-20 transfers on Base).
- Do not assume exact wage amounts can be hidden while keeping standard public-chain direct escrow settlement; that would require a privacy-preserving settlement rail or a different architecture.

**Smart Contracts**:
1. **ManualWorkContract** - Individual work contracts between employer and worker
   - Deployed per-contract via factory or direct deployment
   - Holds USDC escrow, supports dispute resolution via mediator
   - States: funded → completed/disputed/refunded

2. **WorkContractFactory** - Factory pattern for deploying ManualWorkContracts
   - Address configured via `VITE_FACTORY_ADDRESS`
   - Admin can deploy factory via `/admin/deploy-factory`

**Account Abstraction (Gas-Free Transactions)**:
- Smart wallets via Privy's SmartWalletsProvider (Coinbase Smart Wallet)
- All blockchain writes use sponsored transactions
- Users never need ETH — gas paid by platform
- Key file: `client/src/contracts/aaClient.js`

**Contract Interaction Files**:
- `client/src/contracts/aaClient.js` - AA client, sponsored transaction helpers, error parsing
- `client/src/contracts/deployWorkContract.js` - Direct contract deployment
- `client/src/contracts/deployViaFactory.js` - Factory-based deployment
- `client/src/contracts/workContractInteractions.js` - Contract state reads and writes
- `client/src/contracts/adminUtils.js` - Admin utilities (factory deployment, USDC operations)

**Payment**: USDC on Base Sepolia (6 decimals). The server sets every currency column to USDC;
forms do not offer a choice.

### Job Marketplace Flow

1. **Employer Creates Job** (`/contract-factory` → JobCreationWizard)
   - Multi-step wizard: basics → location → employment type → oracles → responsibilities → review
   - Submitted with status `draft`

2. **Job Activation** (PostedJobsTab)
   - Employer activates drafts → status becomes `active`
   - Only `active` jobs visible to employees in job search

3. **Employee Job Search** (`/job-search`)
   - Two-column layout: job list + detail view
   - Filters: all, saved, applied, offers

4. **Application Flow**:
   - Save → `saved_jobs` record (can unsave)
   - Apply → `job_applications` record, removes from saved_jobs. The page sends back the
     `terms_version` it showed; if the job has changed, the server refuses and the page shows how
   - A rejected worker can't apply to the same listing again (`reapplyProblem`); a repost is a new one
   - Employer reviews → accepts/rejects application
   - Worker signs the offer: the server builds the message from the current terms
     (`utils/offerMessage.js`), checks the signature against the login's own wallets in Privy, and
     keeps message + signature in `signed_offers`, which the database never lets change (#194)
   - The terms are saved when the worker applies. If they differ at signing, the worker sees what
     changed and must confirm it; the server refuses the signature otherwise (#202)
   - While a signed offer waits for its contract, the job's terms, recruiter and fee can't change.
     Write them only through `changeJob()` in `jobPostingController.js`

5. **Contract Deployment** (AwaitingDeploymentTab):
   - Accepted applications appear for contract deployment
   - Employer deploys ManualWorkContract via factory with USDC escrow, on the pay, wallet and
     verification in the signed offer (`signed_terms`), not the job as it is now
   - When the contract is recorded, the server reads our factory's event from the blockchain and
     compares it with the signed offer (`services/contractCheckService.js`, #73). `terms_check` is
     `matches`, `differs` or `unchecked`; the contract is recorded either way, and `unchecked` must
     never be shown as a match. Needs `FACTORY_ADDRESS`; keep replaced factories in that list
   - Worker signs contract on-chain
   - The employer's browser reports only which transaction paid. The server reads the USDC transfer
     from the contract to the worker (`services/paymentCheckService.js`) and completes the contract
     only if it finds it. If it can't tell, `pending_payment_tx` is set, the contract stays open,
     and either side can check again. Never complete a contract on anyone's word, admins included;
     `utils/contractRules.js` says when a payment may be recorded
   - Until it is funded, the employer (not the recruiter) can withdraw a signed offer with a reason
     the worker sees: status `withdrawn`, through its own route (#64). `signed_offers` keeps the
     row, and the worker may apply again. If it was funded anyway, the contract is still recorded,
     with `offer_withdrawn_at` set

6. **Job Status Transitions**:
   - `active` → stays active until all positions have deployed contracts
   - `in_progress` → all positions filled, contracts still running
   - `completed` → all contracts completed
   - `closed` → all contracts refunded/terminated

### Dispute Resolution

- No route sets a contract's status. The browser reports only a transaction, and the server reads
  what happened from the blockchain (`services/disputeCheckService.js`): who raised the dispute and
  why, or how the mediator split the money. Admins can't set an outcome by hand either
- Routes: `POST /deployed-contracts/:id/dispute` (worker or employer), `/:id/resolve` (assigned
  mediator), `/:id/check-dispute` (anyone on the contract). The status, dispute, payment and refund
  records and application are written together. Dispute and payment records have no write routes
- If the server can't tell, `pending_dispute_tx` is set, nothing else changes, and anyone on the
  contract can check again
- Catching up: when a page opens an unfinished contract it calls `POST /deployed-contracts/:id/catch-up`,
  which finds anything we were never told about (`services/missedEventService.js`) and records it
  through the same steps (`services/contractRecorder.js`). If it can't tell, nothing changes. The
  blockchain node limits requests per second, so ask it one question at a time
- `cancel_tx_hash` is set when the employer took the money back without a dispute (`refunded`)
- Otherwise `refunded` means the mediator gave the worker nothing; any payment to the worker is `completed`
- A contract our factory didn't create isn't trusted to report its own events. The worker sees a
  warning and can report it with a reason alone (the money isn't frozen), and admins see it listed
- Admin assigns mediator to disputed contract (conflict-of-interest check enforced)
- Frontend: Worker raises disputes from JobTracker, employer views in Dispute page
- Mediator resolves via `/resolve-disputes`

## Environment Configuration

### Server (`server/.env`)
```bash
# Database (AWS RDS PostgreSQL)
DB_HOST=your-rds-endpoint.amazonaws.com
DB_PORT=5432
DB_NAME=lucidledger_dev
DB_USER=your_username
DB_PASSWORD=your_password

# Server
PORT=5001
NODE_ENV=development
CORS_ORIGIN=http://localhost:5173

# Privy Authentication
PRIVY_APP_ID=your_privy_app_id
PRIVY_APP_SECRET=your_privy_app_secret
PRIVY_JWKS_URL=https://auth.privy.io/api/v1/apps/YOUR_APP_ID/.well-known/jwks.json
PRIVY_ISSUER=privy.io

# Admin — email-based only. Admin status is checked against the Privy-verified email
# (server-side lookup keyed by the JWT sub), so it cannot be granted via a request header
# or by writing to the database.
ADMIN_EMAILS=admin@example.com

# Blockchain. FACTORY_ADDRESS: same as the client's; comma-separated if a factory was replaced
BASE_RPC_URL=https://sepolia.base.org
USDC_ADDRESS=0x036CbD53842c5426634e7929541eC2318f3dCF7e
FACTORY_ADDRESS=your_factory_address

# Demo Mode
DEMO_MODE=true
```

### Client (`client/.env`)
```bash
# API
VITE_API_BASE_URL=http://localhost:5001/api

# Privy
VITE_PRIVY_APP_ID=your_privy_app_id

# Blockchain (Base Sepolia)
VITE_BASE_SEPOLIA_CHAIN_ID=84532
VITE_BASE_SEPOLIA_RPC=https://sepolia.base.org
VITE_USDC_ADDRESS=0x036CbD53842c5426634e7929541eC2318f3dCF7e
VITE_FACTORY_ADDRESS=your_factory_address
VITE_BASESCAN_URL=https://base-sepolia.blockscout.com

# Demo Mode
VITE_DEMO_MODE=true
```

**Note**: `LIGHTNINGCSS_FORCE_WASM=1` is set in package.json scripts (required for Vite build).

### Demo Mode

**Frontend** (`VITE_DEMO_MODE=true`):
- Amber warning banner on authenticated pages
- Beta notice on landing page
- Info banner on job search about testing with multiple accounts
- No automatic logout

**Backend** (`DEMO_MODE=true`):
- General demo-related features
- Self-dealing always blocked regardless of demo mode

**Production**: Set both to `false`, remove noindex meta tag from `client/index.html`. See `docs/PRODUCTION_CHECKLIST.md`.

## Key Implementation Patterns

### Working with Authentication

**Getting current user**:
```javascript
import { useAuth } from '../hooks/useAuth';

const { user, isAuthenticated, primaryWallet, smartWalletClient, smartWalletAddress } = useAuth();

// User fields (Privy):
user?.email?.address     // Email
user?.phone?.number      // Phone
smartWalletAddress       // Smart wallet address (primary identifier)
```

**Account linking** (adding email/phone to existing account):
```javascript
const { linkEmail, linkPhone } = useAuth(
  { onSuccess: (user) => console.log('linked!'), onError: (err) => console.error(err) }
);
linkEmail();  // Opens Privy OTP modal
linkPhone();  // Opens Privy OTP modal
```

**Making authenticated API calls**:
```javascript
import apiService from '../services/api';
// Token automatically included in headers
const response = await apiService.getMyEmployeeProfile();   // or getMyEmployerProfile()
```

There is no by-email, by-wallet, by-id or list lookup for profiles, and no new one should
be added. Those ten endpoints were gated by `verifyToken` alone, so any authenticated user
could read any other user's profile (#151). Both methods above take **no argument** and are
thin wrappers over `GET /api/profile-status`, which resolves the caller from `req.authSubject`.
Admin listing of employers goes through `/api/admin/employers`, behind `verifyAdmin`.

### Working with Smart Contracts

**Sponsored transaction pattern** (gas-free):
```javascript
import { sendSponsoredTransaction, TxSteps } from '../contracts/aaClient';

const result = await sendSponsoredTransaction({
  smartWalletClient,   // From useAuth()
  to: contractAddress,
  data: encodedFunctionData,
  onStatusChange: ({ step, message }) => {
    // TxSteps: PREPARING_USEROP → SIGNING_USEROP → CONFIRMING → SUCCESS
  }
});
```

### Adding New Features

**Employee feature**:
1. Create page in `src/EmployeePages/`
2. Add route in `App.jsx` wrapped in `<ProtectedRoute requiredRole="employee">`
3. Add to employee navigation in `EmployeeNavbar.jsx`
4. API calls through `apiService` singleton

**Employer feature**:
- Same pattern, pages go in `src/EmployerPages/`, `requiredRole="employer"`

## Important Notes

- **`notes/` is a symlink** to the private repo `eteitelbaum/project-notes` (`lucidledger/`).
  It is gitignored here as `/notes` (no trailing slash — a trailing slash matches only real
  directories and would let the symlink leak). Editing a note writes into that private repo's
  working tree but does **not** commit it; commit and push there separately. Never move notes
  back into this public repo — it previously held partnership discussions and contact details.
- **Architecture direction**: this codebase is planned to serve two products (open blockchain
  platform + a commercial fiat product) from one tree via a pluggable settlement provider and
  a shared spine — not a fork, and no longer open-core with an `ee/` directory. Verify is a
  *sibling application* over the spine, not an edition of Ledger (D7). Phase 3 targets spine
  extraction rather than module gating. See `notes/product-development-strategy.md` and
  milestone v0.4.2. Authorization consolidation (#153) comes first.

- **Tests**: `cd server && npm test` runs the `node:test` suite (security/money-critical paths:
  identity resolution, payment verification). Client lint is blocking in CI. No client tests yet.
- **Migrations auto-run**: Server runs all migrations on startup (idempotent)
- **Phone normalization**: Multiple formats tried for user lookup (with/without country code)
- **Role persistence**: One role per login, held in the database (`login_roles`); localStorage only remembers it for page routing
- **Oracle selection**: Stored as comma-separated string in `selected_oracles` field
- **Smart Wallets**: Users have smart contract wallets via Privy, not EOAs
- **Gas-Free UX**: All gas paid by platform paymaster
- **Payment currency**: USDC on Base Sepolia (6 decimals)
- **Idle timeout**: 13 min idle + 2 min warning before auto-logout, for any role. Off when
  `VITE_DEMO_MODE` is `true`. All open tabs share one clock (`hooks/useIdleTimeout.js`)
- **Build warning**: Large chunk warning (~2.3MB main bundle) is expected

## Shell Scripting Notes

- **Backticks in `gh api --field body`**: Use a heredoc with `EOF` to pass multiline body strings — do NOT escape backticks with backslashes. Backslash-escaped backticks render literally on GitHub instead of as code formatting. Example:
  ```bash
  --field body="$(cat <<'EOF'
  Use `backticks` freely here.
  EOF
  )"
  ```

## Current Branch Context

Main branch: `main`

When creating PRs, target the `main` branch unless specified otherwise.
