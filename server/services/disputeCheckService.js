// What a transaction did to a dispute, read from the work contract's own events. Only meaningful
// for contracts our factory made: any other contract could emit whatever it likes.
const { ethers } = require('ethers');
const { getProvider, getReceipt } = require('./contractCheckService');

const events = new ethers.Interface([
  'event DisputeRaised(address indexed raisedBy, string reason)',
  'event DisputeResolved(address indexed mediator, uint256 workerAmount, uint256 employerAmount)'
]);
const usdc = (units) => ethers.formatUnits(units, 6);

const same = (a, b) => String(a ?? '').toLowerCase() === String(b ?? '').toLowerCase();

// { result: 'found', args, blockNumber }, { result: 'not_found' } or { result: 'waiting', reason }.
// 'waiting' means we couldn't tell.
const readEvent = async (name, { contractAddress, txHash, tries = 1, wait = 1500, provider }) => {
  const { receipt, reason } = await getReceipt({ node: provider || getProvider(), txHash, tries, wait });
  if (!receipt) return { result: 'waiting', reason };
  const { topicHash } = events.getEvent(name);
  const log = receipt.status === 0
    ? null
    : receipt.logs.find(({ address, topics }) => same(address, contractAddress) && topics[0] === topicHash);
  return log
    ? { result: 'found', args: events.parseLog(log).args, blockNumber: receipt.blockNumber }
    : { result: 'not_found' };
};

const checkDisputeRaised = async (params) => {
  const { args, ...found } = await readEvent('DisputeRaised', params);
  return args ? { ...found, raisedBy: args.raisedBy, reason: args.reason } : found;
};

const checkDisputeResolved = async (params) => {
  const { args, ...found } = await readEvent('DisputeResolved', params);
  return args
    ? { ...found, workerAmount: usdc(args.workerAmount), employerAmount: usdc(args.employerAmount) }
    : found;
};

module.exports = { checkDisputeRaised, checkDisputeResolved };
