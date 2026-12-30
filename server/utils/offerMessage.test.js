const { test } = require('node:test');
const assert = require('node:assert');
const { ethers } = require('ethers');
const {
  offerTerms, signedTerms, termsVersion, changedTerms, appliedTermsProblem, offerMessage, offerVersion, offerSigner, signatureProblem, changesProblem
} = require('./offerMessage');

const key = ethers.Wallet.createRandom();
const worker = ethers.Wallet.createRandom().address;
const application = { id: '7', offer_sent_at: new Date('2026-01-02T03:04:05Z') };
const job = { id: '3', title: 'Builder', company_name: 'Acme', salary: '10.00', currency: 'USDC', pay_frequency: 'week', recruiter_id: null };
const build = (over = {}) => offerMessage({ application, job: { ...job, ...over }, worker });
const sign = (offer, by = key) => {
  const { EIP712Domain, ...types } = offer.types;
  return by.signTypedData(offer.domain, types, offer.message);
};

test('a signature by the login\'s own wallet is accepted', async () => {
  const offer = build();
  const signature = await sign(offer);
  assert.strictEqual(signatureProblem({ offer, version: offerVersion(offer), signature, wallets: [key.address.toLowerCase()] }), null);
});

test('a stored record can be checked on its own', async () => {
  const offer = build();
  const stored = JSON.parse(JSON.stringify({ message: offer, signature: await sign(offer) }));
  assert.strictEqual(offerSigner(stored.message, stored.signature), key.address);
  stored.message.message.pay = '1.00 USDC / week';
  assert.notStrictEqual(offerSigner(stored.message, stored.signature), key.address);
});

test('a signature by any other wallet is refused', async () => {
  const offer = build();
  const base = { offer, version: offerVersion(offer), wallets: [key.address] };
  assert.strictEqual(signatureProblem({ ...base, signature: await sign(offer, ethers.Wallet.createRandom()) }).status, 403);
  assert.strictEqual(signatureProblem({ ...base, signature: await sign(offer), wallets: [] }).status, 403);
  assert.strictEqual(signatureProblem({ ...base, signature: '0x1234' }).status, 403);
  assert.strictEqual(signatureProblem({ ...base, signature: { a: 1 } }).status, 400);
});

test('claiming the current version does not make an old signature valid', async () => {
  const signature = await sign(build());
  const offer = build({ salary: '5.00' });
  assert.strictEqual(signatureProblem({ offer, version: offerVersion(offer), signature, wallets: [key.address] }).status, 403);
});

test('any changed term, or a new offer, needs a new signature', async () => {
  const old = build();
  const signature = await sign(old);
  const later = offerMessage({ application: { ...application, offer_sent_at: new Date() }, job, worker });
  const changed = ['title', 'company_name', 'salary', 'currency', 'pay_frequency', 'additional_compensation',
    'employee_benefits', 'job_type', 'location_type', 'location', 'responsibilities', 'skills', 'description',
    'selected_oracles', 'recruiter_id'].map((field) => build({ [field]: 'changed' }));
  for (const offer of [later, ...changed]) {
    const problem = signatureProblem({ offer, version: offerVersion(old), signature, wallets: [key.address] });
    assert.strictEqual(problem?.code, 'OFFER_CHANGED');
  }
});

test('the message says no recruiter fees are owed when a recruiter is involved', () => {
  assert.match(build({ recruiter_id: '4' }).message.recruiterFees, /I owe no recruiter fees/);
  assert.match(build().message.recruiterFees, /No recruiter/);
});

test('a worker is told exactly which terms changed since they applied', () => {
  const applied = JSON.parse(JSON.stringify(offerTerms(job)));
  assert.deepStrictEqual(changedTerms(applied, offerTerms(job)), []);
  assert.deepStrictEqual(changedTerms(applied, offerTerms({ ...job, salary: '5.00' })), [
    { field: 'pay', before: '10.00 USDC / week', after: '5.00 USDC / week' }
  ]);
  assert.deepStrictEqual(
    changedTerms(applied, offerTerms({ ...job, location: 'Site B', recruiter_id: '4' })).map((c) => c.field),
    ['location', 'recruiterFees']
  );
});

test('every term in the offer is compared, and the recruiter fee amount is never included', () => {
  const { statement, applicationId, jobPostingId, offerSentAt, worker: _worker, ...signed } = build().message;
  assert.deepStrictEqual(Object.keys(offerTerms(job)), Object.keys(signed));
  assert.ok(!JSON.stringify(offerTerms({ ...job, recruiter_id: '4', recruiter_fee_amount: '987' })).includes('987'));
});

test('an application from before terms were saved has nothing to compare', () => {
  assert.deepStrictEqual(changedTerms(null, offerTerms(job)), []);
});

test('changed terms can be signed only once the worker confirms them', () => {
  const changes = [{ field: 'pay', before: 'a', after: 'b' }];
  assert.strictEqual(changesProblem({ changes: [], confirmed: undefined }), null);
  assert.strictEqual(changesProblem({ changes, confirmed: true }), null);
  for (const confirmed of [undefined, false, 'true', 1]) {
    assert.strictEqual(changesProblem({ changes, confirmed }).code, 'CHANGES_NOT_CONFIRMED');
  }
});

test('applying is refused unless the page showed the current terms', () => {
  const version = termsVersion(job);
  assert.strictEqual(appliedTermsProblem({ job, version }), null);
  assert.strictEqual(appliedTermsProblem({ job: { ...job, positions_available: 9 }, version }), null);
  for (const changed of [{ salary: '5.00' }, { location: 'Site B' }, { recruiter_id: '4' }]) {
    assert.strictEqual(appliedTermsProblem({ job: { ...job, ...changed }, version })?.code, 'TERMS_CHANGED');
  }
  assert.strictEqual(appliedTermsProblem({ job, version: undefined })?.code, 'TERMS_CHANGED');
});

test('the terms a contract must carry are read from the signed offer', () => {
  const terms = (job) => signedTerms(offerMessage({ application: { id: 1 }, job: { id: 2, currency: 'USDC', ...job }, worker: '0xW' }));
  assert.deepStrictEqual(terms({ salary: '1200.50', pay_frequency: 'monthly', selected_oracles: 'qr, manual_verification' }), {
    worker: '0xW', jobId: '2', pay: '1200.50 USDC / monthly', amount: '1200.50', payFrequency: 'monthly', verification: ['manual', 'qr']
  });
  assert.strictEqual(terms({ salary: '1.00', currency: 'USD' }).amount, '1.00');
  assert.strictEqual(terms({ salary: '1.00', currency: 'EUR' }).amount, null);
  const none = terms({ salary: null, selected_oracles: null });
  assert.strictEqual(none.amount, null);
  assert.deepStrictEqual(none.verification, []);
});
