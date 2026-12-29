const { test } = require('node:test');
const assert = require('node:assert');
const { ethers } = require('ethers');
const { offerMessage, offerVersion, offerSigner, signatureProblem } = require('./offerMessage');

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
