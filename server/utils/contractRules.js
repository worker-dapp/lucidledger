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

const NOT_PAID = {
  failed: 'That transaction failed, so no money moved.',
  no_transfer: 'That transaction did not send money from this contract to the worker.',
  too_little: "That transaction paid the worker less than this contract's amount."
};

const notPaidMessage = (reason) => `${NOT_PAID[reason]} The contract stays open.`;

module.exports = { FINISHED, paymentProblem, notPaidMessage };
