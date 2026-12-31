const { test } = require('node:test');
const assert = require('node:assert');
const { ethers } = require('ethers');
const { findMissed } = require('./missedEventService');

const CONTRACT = ethers.getAddress('0x' + '1'.repeat(40));
const PERSON = ethers.getAddress('0x' + '2'.repeat(40));
const LATEST = 1000000;
const events = new ethers.Interface([
  'event WorkApproved(address indexed worker, uint256 amount)',
  'event ContractCancelled(address indexed employer, uint256 refundAmount)',
  'event DisputeRaised(address indexed raisedBy, string reason)',
  'event DisputeResolved(address indexed mediator, uint256 workerAmount, uint256 employerAmount)'
]);
const ARGS = {
  WorkApproved: [PERSON, 50000000n], ContractCancelled: [PERSON, 50000000n],
  DisputeRaised: [PERSON, 'Not paid'], DisputeResolved: [PERSON, 0n, 50000000n]
};
// A contract created in block 500, with changes given as [block, new state, event].
const chain = (...changes) => ({
  getBlockNumber: async () => LATEST,
  call: async ({ blockTag }) => {
    if (blockTag < 500) return '0x';
    const state = changes.filter(([block]) => block <= blockTag).at(-1)?.[1] ?? 0;
    return ethers.AbiCoder.defaultAbiCoder().encode(['uint8'], [state]);
  },
  getLogs: async ({ fromBlock, toBlock }) => changes
    .filter(([block]) => block >= fromBlock && block <= toBlock)
    .map(([block, , name]) => ({ transactionHash: `tx-${block}`, blockNumber: block, ...events.encodeEventLog(name, ARGS[name]) }))
});
const missed = async (status, provider) => (await findMissed({ contractAddress: CONTRACT, status, provider, wait: 0 }))
  .map(({ event, txHash }) => `${event} ${txHash}`);

test('a payment, dispute or cancellation we never heard about is found', async () => {
  for (const block of [500, 501, 7777, LATEST - 1, LATEST]) {
    assert.deepStrictEqual(await missed('active', chain([block, 2, 'WorkApproved'])), [`paid tx-${block}`]);
  }
  assert.deepStrictEqual(await missed('active', chain([900, 3, 'DisputeRaised'])), ['disputed tx-900']);
  const [cancelled] = await findMissed({ contractAddress: CONTRACT, status: 'active', provider: chain([900, 5, 'ContractCancelled']) });
  assert.deepStrictEqual(cancelled, { event: 'cancelled', txHash: 'tx-900', blockNumber: 900, amount: '50.0' });
});

test('a dispute and its decision are found in order, even in the same block', async () => {
  const both = (a, b) => chain([a, 3, 'DisputeRaised'], [b, 4, 'DisputeResolved']);
  assert.deepStrictEqual(await missed('active', both(900, 1200)), ['disputed tx-900', 'resolved tx-1200']);
  assert.deepStrictEqual(await missed('active', both(900, 900)), ['disputed tx-900', 'resolved tx-900']);
  assert.deepStrictEqual(await missed('disputed', both(900, 1200)), ['resolved tx-1200']);
  assert.deepStrictEqual(await missed('disputed', both(900, 900)), ['resolved tx-900']);
});

test('nothing is reported when nothing was missed, or we cannot tell', async () => {
  assert.deepStrictEqual(await missed('active', chain()), []);
  assert.deepStrictEqual(await missed('disputed', chain([900, 3, 'DisputeRaised'])), []);
  assert.deepStrictEqual(await missed('active', { getBlockNumber: async () => { throw new Error('down'); } }), []);
  assert.deepStrictEqual(await missed('active', { getBlockNumber: async () => 100, call: async () => '0x' }), []);
});

test('a busy node is asked again', async () => {
  const node = chain([900, 2, 'WorkApproved']);
  let calls = 0;
  const busy = { ...node, call: async (request) => {
    calls += 1;
    if (calls % 2) throw new Error('25/second request limit reached');
    return node.call(request);
  } };
  assert.deepStrictEqual(await missed('active', busy), ['paid tx-900']);
});
