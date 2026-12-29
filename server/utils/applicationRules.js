// Who may make which change to a hiring record. The route guards answer "is the caller
// involved in this record?"; these answer "is this change theirs to make, and does it make
// sense now?" Pure functions, so CI can test them without a database.

const AWAITING_REVIEW = [null, 'pending', 'applied'];
const OFFER_OPEN = ['accepted'];

// role -> new status -> the statuses it may come from. Anything not listed is refused.
// 'deployed' and 'completed' are absent on purpose: only the server sets them, when a
// contract is recorded or finished.
const TRANSITIONS = {
  employer: { accepted: AWAITING_REVIEW, rejected: AWAITING_REVIEW },
  recruiter: { accepted: AWAITING_REVIEW, rejected: AWAITING_REVIEW },
  worker: { signed: OFFER_OPEN, declined: OFFER_OPEN }
};

// The statuses `role` may move to `status` from, or null if that change is never theirs.
const allowedFrom = (role, status) => {
  const changes = Object.hasOwn(TRANSITIONS, role) ? TRANSITIONS[role] : {};
  return typeof status === 'string' && Object.hasOwn(changes, status) ? changes[status] : null;
};

const sameId = (a, b) => a != null && b != null && String(a) === String(b);

// Why this contract may not be recorded, or null. `application` is the worker's signed
// application for the job, or null when there is none.
const contractProblem = ({ job, employer, employee, application }) => {
  if (!job || !employer || !sameId(job.employer_id, employer.id)) {
    return { status: 403, message: 'This job does not belong to this employer' };
  }
  if (employee && employee.auth_subject === employer.auth_subject) {
    return { status: 403, message: 'The employer and worker cannot be the same person' };
  }
  if (!employee || !application) {
    return { status: 409, message: 'This worker has no signed offer waiting for a contract on this job' };
  }
  return null;
};

// Why this recruiter fee may not be recorded, or null. `sameTx` is any fee record that
// already uses the transaction. Another employer's unconfirmed claim does not count: it
// proves nothing, and must not block the employer who really paid.
const feeProblem = ({ job, employer, recruiterId, sameTx = [] }) => {
  if (!job || !sameId(job.employer_id, employer.id)) {
    return { status: 403, message: 'This job does not belong to this employer' };
  }
  if (!sameId(job.recruiter_id, recruiterId)) {
    return { status: 409, message: 'This recruiter is not assigned to this job' };
  }
  if (sameTx.some((fee) => fee.payment_status === 'paid' || sameId(fee.employer_id, employer.id))) {
    return { status: 409, message: 'This payment has already been recorded' };
  }
  return null;
};

// Why this mediator may not decide this contract, or null. Compares logins as well as
// wallets: either one matching means the mediator would be judging their own contract.
const mediatorProblem = ({ mediator, employee, employer }) => {
  const sameText = (a, b) => !!a && !!b && a.toLowerCase() === b.toLowerCase();
  const isParty = (party) => !!party && (
    (!!mediator.auth_subject && mediator.auth_subject === party.auth_subject) ||
    sameText(mediator.wallet_address, party.wallet_address)
  );
  if (isParty(employee)) return { status: 400, message: 'Mediator cannot be the employee of this contract' };
  if (isParty(employer)) return { status: 400, message: 'Mediator cannot be the employer of this contract' };
  return null;
};

module.exports = { allowedFrom, contractProblem, feeProblem, mediatorProblem };
