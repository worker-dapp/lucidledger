const { test, before, after } = require('node:test');
const assert = require('node:assert');
const { attachContact, verifyAdmin } = require('./authMiddleware');

const realError = console.error;
const realAdmins = process.env.ADMIN_EMAILS;
before(() => { console.error = () => {}; process.env.ADMIN_EMAILS = 'boss@x.com'; });
after(() => {
  console.error = realError;
  if (realAdmins === undefined) delete process.env.ADMIN_EMAILS; else process.env.ADMIN_EMAILS = realAdmins;
});

const PRIVY_USER = {
  email: { address: 'Ann@X.com' }, phone: { number: '+1' }, smartWallet: { address: '0xa' },
  linkedAccounts: [{ type: 'email', address: 'Ann@X.com' }, { type: 'wallet', address: '0xk' }, { type: 'smart_wallet', address: '0xa' }]
};
const clientFailing = (times) => {
  const client = { calls: 0, async getUser() { client.calls += 1; if (client.calls <= times) throw new Error('down'); return PRIVY_USER; } };
  return client;
};
const newReq = () => ({ authSubject: 'did:1', user: {} });
const run = async (req) => {
  const out = { next: false };
  const res = { status(s) { out.status = s; return this; }, json(b) { out.body = b; return this; } };
  await verifyAdmin(req, res, () => { out.next = true; });
  return out;
};

test('one Privy hiccup is retried', async () => {
  const req = newReq();
  const client = clientFailing(1);
  await attachContact(req, client);
  assert.strictEqual(client.calls, 2);
  assert.deepStrictEqual(req.user, { email: 'ann@x.com', phone: '+1', smartWallet: '0xa', signingWallets: ['0xk'] });
  assert.ok(!req.contactLookupFailed);
});

test('a lasting failure is flagged and leaves no contact details', async () => {
  const req = newReq();
  await attachContact(req, clientFailing(9));
  assert.strictEqual(req.contactLookupFailed, true);
  assert.ok(!req.user.email);
});

test('verifyAdmin: failed lookup is 503, a non-admin 403, an admin passes', async () => {
  assert.strictEqual((await run({ user: {}, contactLookupFailed: true })).status, 503);
  assert.strictEqual((await run({ user: { email: 'ann@x.com' } })).status, 403);
  assert.strictEqual((await run({ user: {} })).status, 403);
  assert.strictEqual((await run({ user: { email: 'boss@x.com' } })).next, true);
});
