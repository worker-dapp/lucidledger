// Whether a contract's pay really reached the worker. The employer's browser says which
// transaction to look at; everything else is read from the blockchain.
const { ethers } = require('ethers');
const { getProvider, getReceipt } = require('./contractCheckService');

const usdcInterface = new ethers.Interface(['event Transfer(address indexed from, address indexed to, uint256 value)']);
const USDC_DECIMALS = 6;
const TRANSFER = usdcInterface.getEvent('Transfer').topicHash;

const same = (a, b) => String(a ?? '').toLowerCase() === String(b ?? '').toLowerCase();
const toCents = (units) => (units + 5000n) / 10000n; // our records keep two decimals

/**
 * Returns { result: 'paid', amount, from, to, blockNumber }, { result: 'not_paid', reason } or
 * { result: 'waiting', reason }. 'waiting' means we couldn't tell, and is never treated as paid.
 *
 * @param {Object} params
 * @param {string} params.contractAddress  the money must come from here
 * @param {string} params.workerWallet     and go here
 * @param {string|number} params.amount    the least that counts as paid; top-ups can make it more
 * @param {string} params.txHash           as reported by the browser
 * @param {number} [params.tries]
 * @param {Object} [params.provider]       a stand-in for tests
 */
const checkPayment = async ({ contractAddress, workerWallet, amount, txHash, tries = 1, wait = 1500, provider }) => {
  const usdc = process.env.USDC_ADDRESS;
  if (!usdc) return { result: 'waiting', reason: 'not_configured' };
  if (!workerWallet) return { result: 'waiting', reason: 'no_wallet' };

  const { receipt, reason } = await getReceipt({ node: provider || getProvider(), txHash, tries, wait });
  if (!receipt) return { result: 'waiting', reason };
  if (receipt.status === 0) return { result: 'not_paid', reason: 'failed' };

  const paid = receipt.logs
    .filter((log) => same(log.address, usdc) && log.topics[0] === TRANSFER)
    .map((log) => usdcInterface.parseLog(log).args)
    .filter(({ from, to }) => same(from, contractAddress) && same(to, workerWallet))
    .reduce((total, { value }) => total + value, 0n);

  if (paid === 0n) return { result: 'not_paid', reason: 'no_transfer' };
  if (toCents(paid) < toCents(ethers.parseUnits(String(amount), USDC_DECIMALS))) {
    return { result: 'not_paid', reason: 'too_little' };
  }
  return {
    result: 'paid',
    amount: ethers.formatUnits(paid, USDC_DECIMALS),
    from: contractAddress,
    to: workerWallet,
    blockNumber: receipt.blockNumber
  };
};

module.exports = { checkPayment };
