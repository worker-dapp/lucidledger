/**
 * Compare every stored wallet address with the smart wallet on that login in Privy.
 * Read-only: it changes nothing. Run it before and after deploying a change to wallets.
 *
 *   node scripts/checkWallets.js
 */
require('dotenv').config();
const { PrivyClient } = require('@privy-io/server-auth');
const { sequelize } = require('../config/database');

const same = (a, b) => String(a || '').toLowerCase() === String(b || '').toLowerCase();

(async () => {
  const privy = new PrivyClient(process.env.PRIVY_APP_ID, process.env.PRIVY_APP_SECRET);
  const [rows] = await sequelize.query(`
    SELECT 'employee' AS role, id, auth_subject, wallet_address FROM employee
    UNION ALL SELECT 'employer', id, auth_subject, wallet_address FROM employer
    UNION ALL SELECT 'recruiter', id, auth_subject, wallet_address FROM recruiters
    UNION ALL SELECT 'mediator', id, auth_subject, wallet_address FROM mediators WHERE auth_subject IS NOT NULL
    ORDER BY 1, 2`, { logging: false });

  const results = [];
  for (const row of rows) {
    let privyWallet = null;
    let result;
    try {
      privyWallet = (await privy.getUser(row.auth_subject))?.smartWallet?.address || null;
      result = !privyWallet ? 'no wallet in Privy' : same(privyWallet, row.wallet_address) ? 'ok' : 'DIFFERENT';
    } catch (error) {
      result = `lookup failed: ${error.message}`;
    }
    results.push({ record: `${row.role} #${row.id}`, stored: row.wallet_address, privy: privyWallet, result });
  }
  console.table(results);
  console.log(`${results.filter((r) => r.result !== 'ok').length} of ${results.length} need a look`);
  process.exit(0);
})().catch((error) => { console.error(error.message); process.exit(1); });
