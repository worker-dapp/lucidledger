// What may happen to a contract once it is recorded. Pure functions, so CI can test them
// without a database. The counterpart for applications is applicationRules.js.

// The contract's life is over; nothing changes it after this.
const FINISHED = ['completed', 'refunded', 'terminated'];

// Why a payment may not be recorded on a contract with this status, or null.
const paymentProblem = (status) => {
  if (status === 'disputed') {
    return { status: 409, message: 'This contract is disputed, so the mediator decides how the money is paid.' };
  }
  return FINISHED.includes(status)
    ? { status: 409, message: `This contract is already ${status}.` }
    : null;
};

// Why a dispute may not be raised on a contract with this status, or null. Disputes are about money
// still held in the contract; complaints about finished work need another route (#116).
const disputeProblem = (status) => {
  if (status === 'active') return null;
  return {
    status: 409,
    message: status === 'disputed'
      ? 'This contract is already disputed.'
      : `This contract is already ${status}, so there is no money left in it to dispute.`
  };
};

// Why a mediator's decision may not be recorded on a contract with this status, or null.
const resolutionProblem = (status) => (status === 'disputed'
  ? null
  : { status: 409, message: `This contract is ${status}, so there is no dispute to resolve.` });

// How a mediator's split ended the contract. Any pay to the worker completes it.
const outcomeOf = ({ workerAmount, employerAmount }) => {
  if (Number(workerAmount) === 0) return { status: 'refunded', verification_status: 'failed', resolution: 'employer_refunded' };
  return {
    status: 'completed',
    verification_status: 'verified',
    resolution: Number(employerAmount) === 0 ? 'worker_paid' : 'split'
  };
};

// Whether we already know that our factory did not make this contract.
const notGenuine = ({ terms_check, terms_check_details }) => terms_check === 'differs'
  && !!terms_check_details?.differences?.some(({ field }) => field === 'contract');

const NOT_PAID = {
  failed: 'That transaction failed, so no money moved.',
  no_transfer: 'That transaction did not send money from this contract to the worker.',
  too_little: "That transaction paid the worker less than this contract's amount."
};

const notPaidMessage = (reason) => `${NOT_PAID[reason]} The contract stays open.`;

module.exports = { FINISHED, paymentProblem, disputeProblem, resolutionProblem, outcomeOf, notGenuine, notPaidMessage };
