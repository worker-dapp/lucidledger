const { test } = require('node:test');
const assert = require('node:assert');
const { FINISHED, paymentProblem, notPaidMessage } = require('./contractRules');

test('a payment can be recorded only on an open contract', () => {
  assert.strictEqual(paymentProblem('active'), null);
  for (const status of ['disputed', ...FINISHED]) assert.strictEqual(paymentProblem(status).status, 409, status);
});

test('every reason for not being paid has its own message', () => {
  for (const reason of ['failed', 'no_transfer', 'too_little']) {
    assert.doesNotMatch(notPaidMessage(reason), /undefined/);
  }
});
