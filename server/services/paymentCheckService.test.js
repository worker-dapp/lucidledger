const { test, beforeEach } = require('node:test');
const assert = require('node:assert');
const { ethers } = require('ethers');
const { checkPayment } = require('./paymentCheckService');

const address = (n) => ethers.getAddress('0x' + String(n).repeat(40));
const [USDC, CONTRACT, WORKER, OTHER] = [1, 2, 3, 4].map(address);
const TX = '0x' + 'ab'.repeat(32);
const token = new ethers.Interface(['event Transfer(address indexed from, address indexed to, uint256 value)', 'event Approval(address indexed owner, address indexed spender, uint256 value)']);

const transfer = ({ from = CONTRACT, to = WORKER, amount = '50', by = USDC, event = 'Transfer' } = {}) => ({
  address: by, ...token.encodeEventLog(event, [from, to, ethers.parseUnits(amount, 6)])
});
const node = (logs, status = 1) => ({ getTransactionReceipt: async () => ({ status, logs, blockNumber: 9 }) });
const check = (over) => checkPayment({
  contractAddress: CONTRACT.toLowerCase(), workerWallet: WORKER.toLowerCase(), amount: '50.00', txHash: TX, provider: node([transfer()]), wait: 0, ...over
});

beforeEach(() => { process.env.USDC_ADDRESS = USDC; });

test('USDC sent from the contract to the worker is a payment', async () => {
  const { result, amount, blockNumber } = await check();
  assert.deepStrictEqual({ result, amount, blockNumber }, { result: 'paid', amount: '50.0', blockNumber: 9 });
});

test('the amount comes from the blockchain, so a top-up is included', async () => {
  assert.strictEqual((await check({ provider: node([transfer({ amount: '75.5' })]) })).amount, '75.5');
});

test('money that did not go from this contract to this worker does not count', async () => {
  const cases = {
    'another sender': [transfer({ from: OTHER })],
    'another recipient': [transfer({ to: OTHER })],
    'another token': [transfer({ by: OTHER })],
    'an approval, not a transfer': [transfer({ event: 'Approval' })],
    'no transfer at all': []
  };
  for (const [name, logs] of Object.entries(cases)) {
    assert.deepStrictEqual(await check({ provider: node(logs) }), { result: 'not_paid', reason: 'no_transfer' }, name);
  }
});

test('less than the contract holds is not full payment', async () => {
  assert.deepStrictEqual(await check({ provider: node([transfer({ amount: '49.99' })]) }), { result: 'not_paid', reason: 'too_little' });
});

test('a failed transaction is not a payment', async () => {
  assert.deepStrictEqual(await check({ provider: node([transfer()], 0) }), { result: 'not_paid', reason: 'failed' });
});

test('when it cannot tell, it waits and never says paid', async () => {
  const down = { getTransactionReceipt: async () => { throw new Error('down'); } };
  assert.deepStrictEqual(await check({ provider: down }), { result: 'waiting', reason: 'unreachable' });
  assert.deepStrictEqual(await check({ provider: { getTransactionReceipt: async () => null } }), { result: 'waiting', reason: 'not_found' });
  assert.strictEqual((await check({ workerWallet: null })).result, 'waiting');
  delete process.env.USDC_ADDRESS;
  assert.strictEqual((await check()).result, 'waiting');
});
