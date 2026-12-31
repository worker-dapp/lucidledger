const { test } = require('node:test');
const assert = require('node:assert');
const { ethers } = require('ethers');
const { checkDisputeRaised, checkDisputeResolved } = require('./disputeCheckService');

const address = (n) => ethers.getAddress('0x' + String(n).repeat(40));
const [CONTRACT, WORKER, MEDIATOR, OTHER] = [1, 2, 3, 4].map(address);
const events = new ethers.Interface([
  'event DisputeRaised(address indexed raisedBy, string reason)',
  'event DisputeResolved(address indexed mediator, uint256 workerAmount, uint256 employerAmount)'
]);
const raised = (by = CONTRACT) => ({ address: by, ...events.encodeEventLog('DisputeRaised', [WORKER, 'Not paid']) });
const resolved = (by = CONTRACT) => ({ address: by, ...events.encodeEventLog('DisputeResolved', [MEDIATOR, 30000000n, 20500000n]) });
const node = (logs, status = 1) => ({ getTransactionReceipt: async () => ({ status, logs, blockNumber: 9 }) });
const params = (provider) => ({ contractAddress: CONTRACT.toLowerCase(), txHash: '0x' + 'ab'.repeat(32), provider, wait: 0 });

test('who raised a dispute, and why, come from the contract', async () => {
  assert.deepStrictEqual(await checkDisputeRaised(params(node([resolved(), raised()]))),
    { result: 'found', blockNumber: 9, raisedBy: WORKER, reason: 'Not paid' });
});

test("the mediator's split comes from the contract", async () => {
  assert.deepStrictEqual(await checkDisputeResolved(params(node([resolved()]))),
    { result: 'found', blockNumber: 9, workerAmount: '30.0', employerAmount: '20.5' });
});

test('another contract, another event or a failed transaction does not count', async () => {
  for (const provider of [node([raised(OTHER)]), node([resolved()]), node([]), node([raised()], 0)]) {
    assert.deepStrictEqual(await checkDisputeRaised(params(provider)), { result: 'not_found' });
  }
});

test('when it cannot tell, it says so', async () => {
  assert.strictEqual((await checkDisputeRaised(params({ getTransactionReceipt: async () => null }))).result, 'waiting');
  assert.strictEqual((await checkDisputeResolved(params({ getTransactionReceipt: async () => { throw new Error('down'); } }))).result, 'waiting');
});
