// Finds what happened to one of our contracts that nobody told us about. The contract says what state
// it is in; asking for its state at earlier blocks finds when that changed, and the transaction.
const { ethers } = require('ethers');
const { getProvider } = require('./contractCheckService');

const contractInterface = new ethers.Interface([
  'function state() view returns (uint8)',
  'event WorkApproved(address indexed worker, uint256 amount)',
  'event ContractCancelled(address indexed employer, uint256 refundAmount)',
  'event DisputeRaised(address indexed raisedBy, string reason)',
  'event DisputeResolved(address indexed mediator, uint256 workerAmount, uint256 employerAmount)'
]);
const EVENTS = {
  WorkApproved: 'paid', ContractCancelled: 'cancelled', DisputeRaised: 'disputed', DisputeResolved: 'resolved'
};
// The contract's own numbering: 0 funded, 1 active (unused), 2 completed, 3 disputed, 4 refunded, 5 cancelled.
const DISPUTED = 3;
const isOpen = (state) => state <= 1;

// Asks the node, pausing to try again if it is busy.
const patiently = async (ask, wait, tries = 3) => {
  for (let attempt = 1; ; attempt += 1) {
    try {
      return await ask();
    } catch (error) {
      if (attempt >= tries) throw error;
      await new Promise((resolve) => { setTimeout(resolve, wait); });
    }
  }
};

/**
 * Returns the missed events in order, as [{ event, txHash, blockNumber, amount }], where event is
 * 'paid', 'disputed', 'resolved' or 'cancelled'. Empty when nothing was missed or we couldn't tell.
 *
 * @param {Object} params
 * @param {string} params.contractAddress
 * @param {string} params.status      what our record says: 'active' or 'disputed'
 * @param {Object} [params.provider]  a stand-in for tests
 */
const findMissed = async ({ contractAddress, status, wait = 1000, provider }) => {
  const node = provider || getProvider();
  const data = contractInterface.encodeFunctionData('state');
  // -1 before the contract existed.
  const stateAt = async (blockTag) => {
    const answer = await patiently(() => node.call({ to: contractAddress, data, blockTag }), wait);
    return answer === '0x' ? -1 : Number(contractInterface.decodeFunctionResult('state', answer)[0]);
  };
  // A contract's state only ever moves forward, so the first block where `reached` holds can be
  // found by halving. One question at a time: nodes limit how many we may ask each second.
  const firstBlock = async (reached, from, latest) => {
    let [before, after] = [from, latest];
    while (after - before > 1) {
      const middle = Math.floor((before + after) / 2);
      if (reached(await stateAt(middle))) after = middle;
      else before = middle;
    }
    return after;
  };
  const eventsIn = async (block) => {
    const logs = await patiently(() => node.getLogs({ address: contractAddress, fromBlock: block, toBlock: block }), wait);
    return logs.flatMap((log) => {
      const parsed = contractInterface.parseLog(log);
      if (!parsed) return [];
      return [{
        event: EVENTS[parsed.name],
        txHash: log.transactionHash,
        blockNumber: log.blockNumber,
        amount: parsed.name === 'ContractCancelled' ? ethers.formatUnits(parsed.args.refundAmount, 6) : null
      }];
    });
  };

  try {
    const latest = await node.getBlockNumber();
    const state = await stateAt(latest);
    if (isOpen(state) || (state === DISPUTED && status === 'disputed')) return [];

    const blocks = new Set();
    let from = 0;
    if (status === 'active') {
      const changed = await firstBlock((s) => !isOpen(s), from, latest);
      blocks.add(changed);
      from = changed - 1; // the dispute, if there was one, came before its decision
    }
    if (state !== DISPUTED) blocks.add(await firstBlock((s) => !isOpen(s) && s !== DISPUTED, from, latest));

    const found = [];
    for (const block of blocks) found.push(...await eventsIn(block));
    return status === 'disputed' ? found.filter(({ event }) => event !== 'disputed') : found;
  } catch (error) {
    console.error('Could not check a contract for missed changes:', error.shortMessage || error.message);
    return [];
  }
};

module.exports = { findMissed };
