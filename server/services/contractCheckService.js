// Compares a contract on the blockchain with the offer the worker signed (#73). The employer's
// browser creates the contract, so what it reports about it is a claim. This reads the event
// our factory recorded instead.
const { ethers } = require('ethers');
const { signedTerms } = require('../utils/offerMessage');

const factoryInterface = new ethers.Interface([
  'event ContractDeployed(address indexed contractAddress, address indexed employer, address indexed worker, uint256 amount, uint256 jobId, address mediator, string[] oracleTypes)'
]);
const factoryLists = ['function getEmployerContracts(address employer) view returns (address[])'];
const USDC_DECIMALS = 6;
const CHAIN_ID = 84532; // Base Sepolia

const same = (a, b) => String(a ?? '').toLowerCase() === String(b ?? '').toLowerCase();

const getProvider = () => {
  const request = new ethers.FetchRequest(process.env.BASE_RPC_URL || 'https://sepolia.base.org');
  request.timeout = 5000;
  // A fixed network, or ethers retries forever when the node is down.
  return new ethers.JsonRpcProvider(request, CHAIN_ID, { staticNetwork: true });
};

// Our factory's address. When a factory is replaced, the old one stays in the list, so
// contracts made through it can still be checked.
const factoryAddresses = () => (process.env.FACTORY_ADDRESS || '')
  .split(',').map((a) => a.trim()).filter((a) => ethers.isAddress(a));

const unchecked = (reason) => ({ result: 'unchecked', details: { reason } });
const notOurs = { result: 'differs', details: { differences: [{ field: 'contract' }] } };

// What the factory recorded for this contract, or null.
const findDeployment = (receipt, contractAddress, factories) => {
  for (const log of receipt.logs) {
    if (!factories.some((factory) => same(factory, log.address))) continue;
    const event = factoryInterface.parseLog(log);
    if (event && same(event.args.contractAddress, contractAddress)) {
      const { employer, worker, amount, jobId, oracleTypes } = event.args;
      return { employer, worker, amount, jobId: String(jobId), verification: [...oracleTypes].sort() };
    }
  }
  return null;
};

/**
 * Whether one of our factories made this contract for this employer: true, false, or null when we
 * couldn't ask. Needs nothing the employer's browser reported except the address.
 */
const madeByOurFactory = async ({ contractAddress, employerWallet, provider }) => {
  const factories = factoryAddresses();
  if (factories.length === 0 || !ethers.isAddress(employerWallet)) return null;
  const node = provider || getProvider();
  try {
    const lists = await Promise.all(factories.map((address) =>
      new ethers.Contract(address, factoryLists, node).getEmployerContracts(employerWallet)));
    return lists.flat().some((address) => same(address, contractAddress));
  } catch (error) {
    console.error('Could not ask the factory about a contract:', error.message);
    return null;
  }
};

// Whether a contract is old enough that any node must know it. Before that, its absence proves nothing.
const isSettled = ({ created_at }) => Date.now() - new Date(created_at) > 10 * 60 * 1000;

// What differs, as [{ field, signed, actual }].
const findDifferences = ({ terms, employerWallet, deployment }) => {
  const actualAmount = ethers.formatUnits(deployment.amount, USDC_DECIMALS);
  const sameAmount = terms.amount !== null
    && ethers.parseUnits(terms.amount, USDC_DECIMALS) === deployment.amount;
  return [
    !sameAmount && { field: 'pay', signed: terms.amount ?? terms.pay, actual: actualAmount },
    !same(terms.worker, deployment.worker) && { field: 'worker', signed: terms.worker, actual: deployment.worker },
    !same(employerWallet, deployment.employer) && { field: 'employer', signed: employerWallet, actual: deployment.employer },
    !same(terms.jobId, deployment.jobId) && { field: 'job', signed: terms.jobId, actual: deployment.jobId },
    terms.verification.join() !== deployment.verification.join()
      && { field: 'verification', signed: terms.verification.join(), actual: deployment.verification.join() }
  ].filter(Boolean);
};

// { receipt } or { receipt: null, reason }. `tries`: a node can be a moment behind the one the
// browser used.
const getReceipt = async ({ node, txHash, tries = 1, wait = 1500 }) => {
  let reason = 'not_found';
  for (let attempt = 1; attempt <= tries; attempt += 1) {
    if (attempt > 1) await new Promise((resolve) => { setTimeout(resolve, wait); });
    try {
      const receipt = await node.getTransactionReceipt(txHash);
      if (receipt) return { receipt };
      reason = 'not_found';
    } catch (error) {
      console.error('Could not reach the blockchain:', error.message);
      reason = 'unreachable';
    }
  }
  return { receipt: null, reason };
};

/**
 * Returns { result, details, amount }. "Couldn't check" is its own result and is never treated
 * as a match. `amount` is what the contract really holds, when it could be read.
 *
 * @param {Object} params
 * @param {Object} params.offer           the signed_offers message
 * @param {string} params.employerWallet  from the employer's record, not the request
 * @param {string} params.contractAddress as reported by the browser
 * @param {string} params.txHash          as reported by the browser
 * @param {boolean} [params.settled]      old enough that our factory must know it by now
 * @param {number} [params.tries]
 * @param {Object} [params.provider]      a stand-in for tests
 */
const checkContract = async ({ offer, employerWallet, contractAddress, txHash, settled = false, tries = 1, wait = 1500, provider }) => {
  if (!offer) return unchecked('no_signed_offer');
  const factories = factoryAddresses();
  if (factories.length === 0) return unchecked('not_configured');
  // A false transaction number must not leave a made-up contract looking merely unconfirmed.
  const unknown = async (reason) => (
    settled && await madeByOurFactory({ contractAddress, employerWallet, provider }) === false ? notOurs : unchecked(reason)
  );
  if (!/^0x[0-9a-fA-F]{64}$/.test(txHash || '')) return unknown('no_transaction');

  const { receipt, reason } = await getReceipt({ node: provider || getProvider(), txHash, tries, wait });
  if (!receipt) return unknown(reason);
  if (receipt.status === 0) return notOurs;

  const deployment = findDeployment(receipt, contractAddress, factories);
  if (!deployment) return notOurs;

  const differences = findDifferences({ terms: signedTerms(offer), employerWallet, deployment });
  return {
    result: differences.length > 0 ? 'differs' : 'matches',
    details: differences.length > 0 ? { differences } : null,
    amount: ethers.formatUnits(deployment.amount, USDC_DECIMALS)
  };
};

module.exports = { checkContract, madeByOurFactory, isSettled, getProvider, getReceipt };
