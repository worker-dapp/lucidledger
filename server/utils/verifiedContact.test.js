const { test } = require('node:test');
const assert = require('node:assert');
const { contactProblem, contactUpdates } = require('./verifiedContact');

test('both a verified email and phone are needed', () => {
  assert.strictEqual(contactProblem({ user: { email: 'a@x.com', phone: '+1' } }), null);
  assert.strictEqual(contactProblem({ user: { email: 'a@x.com', phone: null } }).status, 400);
  assert.strictEqual(contactProblem({ user: { email: null, phone: '+1' } }).status, 400);
  assert.strictEqual(contactProblem({}).status, 400);
});

test('values in the body do not count', () => {
  assert.strictEqual(contactProblem({ user: {}, body: { email: 'a@x.com', phone_number: '+1' } }).status, 400);
  assert.deepStrictEqual(contactUpdates({ user: {}, body: { email: 'a@x.com' } }), {});
});

test('a failed lookup is reported as temporary, not as missing details', () => {
  assert.strictEqual(contactProblem({ user: {}, contactLookupFailed: true }).status, 503);
});

test('updates never blank a stored detail', () => {
  assert.deepStrictEqual(contactUpdates({ user: { email: null, phone: '+1' } }), { phone_number: '+1' });
});
