const { test } = require('node:test');
const assert = require('node:assert');
const { allowedFrom, reapplyProblem, withdrawalReasonProblem, jobChangeProblem, contractProblem, feeProblem, mediatorProblem } = require('./applicationRules');

const ROLES = ['employer', 'recruiter', 'worker', 'mediator', 'admin', undefined];
const STATUSES = [null, 'pending', 'applied', 'accepted', 'rejected', 'signed', 'withdrawn', 'declined', 'deployed', 'completed'];

test('every status change is refused except the listed ones', () => {
  const allowed = [];
  for (const role of ROLES) {
    for (const from of STATUSES) {
      for (const to of STATUSES) {
        if (allowedFrom(role, to)?.includes(from)) allowed.push(`${role}: ${from} > ${to}`);
      }
    }
  }
  assert.deepStrictEqual(allowed.sort(), [
    'employer: applied > accepted', 'employer: applied > rejected',
    'employer: null > accepted', 'employer: null > rejected',
    'employer: pending > accepted', 'employer: pending > rejected',
    'employer: signed > withdrawn',
    'recruiter: applied > accepted', 'recruiter: applied > rejected',
    'recruiter: null > accepted', 'recruiter: null > rejected',
    'recruiter: pending > accepted', 'recruiter: pending > rejected',
    'worker: accepted > declined', 'worker: accepted > signed'
  ]);
});

test('unexpected status values are refused', () => {
  for (const status of ['', 'SIGNED', 'constructor', '__proto__', 'toString', {}, ['signed'], 1]) {
    assert.strictEqual(allowedFrom('worker', status), null);
  }
});

test('a rejected worker cannot apply to the same listing again', () => {
  assert.strictEqual(reapplyProblem('rejected').code, 'ALREADY_REJECTED');
  for (const status of [undefined, null, 'completed', 'declined', 'withdrawn']) assert.strictEqual(reapplyProblem(status), null);
});

test('withdrawing an offer needs a reason of a sensible length', () => {
  for (const reason of [undefined, null, '', '   ', 5, ['x'], 'x'.repeat(501)]) {
    assert.strictEqual(withdrawalReasonProblem(reason).status, 400);
  }
  assert.strictEqual(withdrawalReasonProblem(' The project was cancelled. '), null);
});

const employer = { id: '1', auth_subject: 'did:privy:employer' };
const employee = { id: '5', auth_subject: 'did:privy:worker' };
const job = { id: '10', employer_id: 1, recruiter_id: '7' };
const application = { id: '20' };

test('a contract needs the employer\'s own job and a signed offer', () => {
  assert.strictEqual(contractProblem({ job, employer, employee, application }), null);
  assert.strictEqual(contractProblem({ job: null, employer, employee, application }).status, 403);
  assert.strictEqual(contractProblem({ job: { ...job, employer_id: 2 }, employer, employee, application }).status, 403);
  assert.strictEqual(contractProblem({ job, employer, employee, application: null }).status, 409);
  assert.strictEqual(contractProblem({ job, employer, employee: null, application: null }).status, 409);
});

test('a contract is refused when one login is both sides', () => {
  const self = { id: '5', auth_subject: employer.auth_subject };
  assert.strictEqual(contractProblem({ job, employer, employee: self, application }).status, 403);
});

test('a fee needs the employer\'s own job and its assigned recruiter', () => {
  assert.strictEqual(feeProblem({ job, employer, recruiterId: 7 }), null);
  assert.strictEqual(feeProblem({ job: null, employer, recruiterId: 7 }).status, 403);
  assert.strictEqual(feeProblem({ job: { ...job, employer_id: 2 }, employer, recruiterId: 7 }).status, 403);
  assert.strictEqual(feeProblem({ job, employer, recruiterId: 8 }).status, 409);
  assert.strictEqual(feeProblem({ job: { ...job, recruiter_id: null }, employer, recruiterId: undefined }).status, 409);
});

test('a payment is recorded once, and another employer\'s unconfirmed claim cannot block it', () => {
  const check = (fee) => feeProblem({ job, employer, recruiterId: 7, sameTx: [fee] });
  assert.strictEqual(check({ employer_id: 1, payment_status: 'paid' }).status, 409);
  assert.strictEqual(check({ employer_id: 1, payment_status: 'pending' }).status, 409);
  assert.strictEqual(check({ employer_id: 2, payment_status: 'paid' }).status, 409);
  assert.strictEqual(check({ employer_id: 2, payment_status: 'pending' }), null);
});

test('a mediator who is a party, by login or by wallet, is refused', () => {
  const mediator = { auth_subject: 'did:m', wallet_address: '0xAbC' };
  const worker = { auth_subject: 'did:w', wallet_address: '0x1' };
  const boss = { auth_subject: 'did:e', wallet_address: '0x2' };
  assert.strictEqual(mediatorProblem({ mediator, employee: worker, employer: boss }), null);
  for (const same of [{ auth_subject: 'did:m' }, { wallet_address: '0xaBc' }]) {
    assert.match(mediatorProblem({ mediator, employee: { ...worker, ...same }, employer: boss }).message, /employee/);
    assert.match(mediatorProblem({ mediator, employee: worker, employer: { ...boss, ...same } }).message, /employer/);
  }
  // Missing values never count as a match.
  assert.strictEqual(mediatorProblem({ mediator: { wallet_address: '0x9' }, employee: {}, employer: null }), null);
});

test('terms, recruiter and fee cannot change while a signed offer waits for its contract', () => {
  const before = { title: 'Builder', salary: '10.00', recruiter_id: '7', recruiter_fee_amount: '50.00', positions_available: 2 };
  const check = (over, signedOffers = 1) => jobChangeProblem({ before, after: { ...before, ...over }, signedOffers });
  for (const over of [
    { salary: '5.00' }, { title: 'Cleaner' }, { selected_oracles: 'qr' }, { description: 'x' },
    { recruiter_id: '8' }, { recruiter_id: null, recruiter_fee_amount: null }, { recruiter_fee_amount: '1.00' }
  ]) {
    assert.strictEqual(check(over)?.code, 'OFFER_SIGNED');
    assert.strictEqual(check(over, 0), null);
  }
  assert.strictEqual(check({}), null);
  assert.strictEqual(check({ positions_available: 5, application_deadline: '2027-01-01' }), null);
});
