const { test } = require('node:test');
const assert = require('node:assert');
const { FINISHED, paymentProblem, disputeProblem, resolutionProblem, outcomeOf, notGenuine, notPaidMessage } = require('./contractRules');

test('a payment can be recorded only on an open contract', () => {
  assert.strictEqual(paymentProblem('active'), null);
  for (const status of ['disputed', ...FINISHED]) assert.strictEqual(paymentProblem(status).status, 409, status);
});

test('every reason for not being paid has its own message', () => {
  for (const reason of ['failed', 'no_transfer', 'too_little']) {
    assert.doesNotMatch(notPaidMessage(reason), /undefined/);
  }
});

test('only an open contract can be disputed, and only a disputed one resolved', () => {
  assert.strictEqual(disputeProblem('active'), null);
  for (const status of ['disputed', ...FINISHED]) assert.strictEqual(disputeProblem(status).status, 409, status);
  assert.strictEqual(resolutionProblem('disputed'), null);
  for (const status of ['active', ...FINISHED]) assert.strictEqual(resolutionProblem(status).status, 409, status);
});

test("the mediator's split decides how the contract ends", () => {
  const end = (workerAmount, employerAmount) => {
    const { status, resolution } = outcomeOf({ workerAmount, employerAmount });
    return [status, resolution];
  };
  assert.deepStrictEqual(end('50.0', '0.0'), ['completed', 'worker_paid']);
  assert.deepStrictEqual(end('20.0', '30.0'), ['completed', 'split']);
  assert.deepStrictEqual(end('0.0', '50.0'), ['refunded', 'employer_refunded']);
});

test('only a contract our factory did not make is not genuine', () => {
  const differs = (field) => ({ terms_check: 'differs', terms_check_details: { differences: [{ field }] } });
  assert.strictEqual(notGenuine(differs('contract')), true);
  assert.strictEqual(notGenuine(differs('pay')), false);
  assert.strictEqual(notGenuine({ terms_check: 'unchecked', terms_check_details: { reason: 'unreachable' } }), false);
  assert.strictEqual(notGenuine({ terms_check: null }), false);
});
