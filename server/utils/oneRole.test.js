const { test } = require('node:test');
const assert = require('node:assert');
const { roleProblem, heldRoleFromError } = require('./oneRole');
const { flagAdminConflict, isAdminRequest } = require('../services/identityService');
const { verifyAdmin } = require('../middleware/authMiddleware');

const ROLES = ['employee', 'employer', 'recruiter', 'mediator', 'admin'];

test('a new login may take any role, and a login with a role may take no other', () => {
  for (const wanted of ROLES) {
    assert.strictEqual(roleProblem(null, wanted), null);
    for (const held of ROLES) assert.strictEqual(roleProblem(held, wanted).status, 409);
  }
  assert.match(roleProblem('employee', 'employer').message, /registered as a worker.*To be an employer/);
  assert.match(roleProblem('employer', 'employer').message, /already have a profile/);
});

test('only the one-role database error names a held role', () => {
  assert.strictEqual(heldRoleFromError({ original: { code: 'LR001', detail: 'employer' } }), 'employer');
  assert.strictEqual(heldRoleFromError({ original: { code: '23505', detail: 'Key exists' } }), null);
  assert.strictEqual(heldRoleFromError(new Error('x')), null);
});

const asAdmin = async (run) => {
  const before = process.env.ADMIN_EMAILS;
  const realError = console.error;
  process.env.ADMIN_EMAILS = 'boss@x.com';
  console.error = () => {};
  try { await run(); } finally {
    console.error = realError;
    if (before === undefined) delete process.env.ADMIN_EMAILS; else process.env.ADMIN_EMAILS = before;
  }
};
const statusOf = (req) => {
  let status = 'passed';
  verifyAdmin(req, { status(s) { status = s; return this; }, json() {} }, () => {});
  return status;
};

test('an admin login that also holds a role gets no admin rights', () => asAdmin(async () => {
  const check = async (lookup, email = 'boss@x.com') => {
    const req = { authSubject: 'did:1', user: { email } };
    await flagAdminConflict(req, lookup);
    return { admin: isAdminRequest(req), status: statusOf(req) };
  };
  assert.deepStrictEqual(await check(async () => null), { admin: true, status: 'passed' });
  assert.deepStrictEqual(await check(async () => 'employee'), { admin: false, status: 403 });
  assert.deepStrictEqual(await check(async () => { throw new Error('db down'); }), { admin: false, status: 503 });
  // Nobody else pays for a lookup.
  await check(async () => assert.fail('looked up a non-admin'), 'ann@x.com');
}));
