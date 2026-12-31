const { test, beforeEach } = require('node:test');
const assert = require('node:assert');
const { ethers } = require('ethers');
const { checkContract, madeByOurFactory } = require('./contractCheckService');
const { offerMessage } = require('../utils/offerMessage');

const address = (n) => ethers.getAddress('0x' + String(n).repeat(40));
const [FACTORY, EMPLOYER, WORKER, CONTRACT, OTHER] = [1, 2, 3, 4, 5].map(address);
const TX = '0x' + 'ab'.repeat(32);
const factory = new ethers.Interface([
  'event ContractDeployed(address indexed contractAddress, address indexed employer, address indexed worker, uint256 amount, uint256 jobId, address mediator, string[] oracleTypes)'
]);

const job = { id: '10', title: 'Builder', salary: '50.00', currency: 'USDC', pay_frequency: 'daily', selected_oracles: 'manual,qr' };
const offer = offerMessage({ application: { id: '7' }, job, worker: WORKER });

const log = ({ contract = CONTRACT, employer = EMPLOYER, worker = WORKER, amount = '50', jobId = 10, oracles = ['qr', 'manual'], from = FACTORY } = {}) => ({
  address: from,
  ...factory.encodeEventLog('ContractDeployed', [contract, employer, worker, ethers.parseUnits(amount, 6), jobId, ethers.ZeroAddress, oracles])
});
const node = (...logs) => ({ getTransactionReceipt: async () => ({ status: 1, logs }) });
const check = (over) => checkContract({
  offer, employerWallet: EMPLOYER.toLowerCase(), contractAddress: CONTRACT.toLowerCase(), txHash: TX, provider: node(log()), wait: 0, ...over
});

beforeEach(() => { process.env.FACTORY_ADDRESS = FACTORY; });

test('a contract made on the signed terms matches', async () => {
  assert.deepStrictEqual(await check(), { result: 'matches', details: null, amount: '50.0' });
});

test('each term that differs is reported, with both values', async () => {
  const cases = [
    ['pay', { amount: '49.999999' }, '50.00', '49.999999'],
    ['worker', { worker: OTHER }, WORKER, OTHER],
    ['employer', { employer: OTHER }, EMPLOYER.toLowerCase(), OTHER],
    ['job', { jobId: 11 }, '10', '11'],
    ['verification', { oracles: ['manual'] }, 'manual,qr', 'manual']
  ];
  for (const [field, over, signed, actual] of cases) {
    const { result, details } = await check({ provider: node(log(over)) });
    assert.strictEqual(result, 'differs');
    assert.deepStrictEqual(details.differences, [{ field, signed, actual }]);
  }
});

test('the contract is found by its address among others made in the same transaction', async () => {
  const other = log({ contract: OTHER, amount: '1' });
  assert.strictEqual((await check({ provider: node(other, log()) })).result, 'matches');
  assert.strictEqual((await check({ provider: node(other) })).details.differences[0].field, 'contract');
});

test('a look-alike factory or a failed transaction is not a match', async () => {
  assert.strictEqual((await check({ provider: node(log({ from: OTHER })) })).details.differences[0].field, 'contract');
  const reverted = { getTransactionReceipt: async () => ({ status: 0, logs: [log()] }) };
  assert.strictEqual((await check({ provider: reverted })).result, 'differs');
});

test('a replaced factory still counts while it is listed', async () => {
  process.env.FACTORY_ADDRESS = `${OTHER}, ${FACTORY}`;
  assert.strictEqual((await check()).result, 'matches');
});

test('when it cannot check, it says so and why', async () => {
  const reason = async (over) => {
    const { result, details, amount } = await check(over);
    assert.strictEqual(result, 'unchecked');
    assert.strictEqual(amount, undefined);
    return details.reason;
  };
  const realError = console.error;
  console.error = () => {};
  assert.strictEqual(await reason({ offer: null }), 'no_signed_offer');
  assert.strictEqual(await reason({ txHash: undefined }), 'no_transaction');
  assert.strictEqual(await reason({ provider: { getTransactionReceipt: async () => null } }), 'not_found');
  assert.strictEqual(await reason({ provider: { getTransactionReceipt: async () => { throw new Error('down'); } } }), 'unreachable');
  delete process.env.FACTORY_ADDRESS;
  assert.strictEqual(await reason(), 'not_configured');
  console.error = realError;
});

test('it tries again when the node is behind', async () => {
  let calls = 0;
  const provider = { getTransactionReceipt: async () => { calls += 1; return calls < 3 ? null : { status: 1, logs: [log()] }; } };
  assert.strictEqual((await check({ provider, tries: 3 })).result, 'matches');
  assert.strictEqual(calls, 3);
});

// A node that doesn't know the transaction, but can be asked what the factory made.
const factoryNode = (made) => ({
  getTransactionReceipt: async () => null,
  call: async () => ethers.AbiCoder.defaultAbiCoder().encode(['address[]'], [made]),
  resolveName: async (name) => name
});

test('our factory is asked directly whether it made a contract', async () => {
  const ask = (provider) => madeByOurFactory({ contractAddress: CONTRACT.toLowerCase(), employerWallet: EMPLOYER, provider });
  assert.strictEqual(await ask(factoryNode([OTHER, CONTRACT])), true);
  assert.strictEqual(await ask(factoryNode([OTHER])), false);
  assert.strictEqual(await ask({ call: async () => { throw new Error('down'); } }), null);
});

test('a false transaction number does not hide a contract our factory never made', async () => {
  const result = async (made, settled) => (await check({ provider: factoryNode(made), settled })).result;
  assert.strictEqual(await result([OTHER], true), 'differs');
  assert.strictEqual(await result([CONTRACT], true), 'unchecked');
  assert.strictEqual(await result([OTHER], false), 'unchecked'); // too new to be sure
});
