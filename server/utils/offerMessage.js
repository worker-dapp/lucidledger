// The message a worker signs to accept an offer (#194). The server builds it from the job's
// current terms, so what is signed is what is recorded. Pure functions, no database.
const { ethers } = require('ethers');

// Changing the domain or the fields changes what new offers say. Stored offers carry their
// own copy of both, so they can still be checked.
const DOMAIN = { name: 'LucidLedger', version: '2', chainId: 84532 };

const FIELDS = [
  { name: 'statement', type: 'string' },
  { name: 'applicationId', type: 'uint256' },
  { name: 'jobPostingId', type: 'uint256' },
  { name: 'offerSentAt', type: 'string' },
  { name: 'worker', type: 'address' },
  { name: 'company', type: 'string' },
  { name: 'jobTitle', type: 'string' },
  { name: 'pay', type: 'string' },
  { name: 'additionalCompensation', type: 'string' },
  { name: 'benefits', type: 'string' },
  { name: 'jobType', type: 'string' },
  { name: 'locationType', type: 'string' },
  { name: 'location', type: 'string' },
  { name: 'responsibilities', type: 'string' },
  { name: 'skills', type: 'string' },
  { name: 'description', type: 'string' },
  { name: 'workVerification', type: 'string' },
  { name: 'recruiterFees', type: 'string' }
];

const STATEMENT = 'I accept this job offer on the terms below.';
const NO_RECRUITER_FEES =
  'This job came through a recruiter. Any recruiter fee is paid entirely by the employer. ' +
  'I understand I owe no recruiter fees.';
const NO_RECRUITER = 'No recruiter is involved in this job.';

const text = (value) => (value == null ? '' : String(value));

// A job's terms as they appear in the offer. Also saved when a worker applies.
const offerTerms = (job) => ({
  company: text(job.company_name),
  jobTitle: text(job.title),
  pay: `${text(job.salary)} ${text(job.currency)} / ${text(job.pay_frequency)}`,
  additionalCompensation: text(job.additional_compensation),
  benefits: text(job.employee_benefits),
  jobType: text(job.job_type),
  locationType: text(job.location_type),
  location: text(job.location),
  responsibilities: text(job.responsibilities),
  skills: text(job.skills),
  description: text(job.description),
  workVerification: text(job.selected_oracles),
  recruiterFees: job.recruiter_id != null ? NO_RECRUITER_FEES : NO_RECRUITER
});

// Short id of a job's terms. Pages get it with the job and send it back when the worker applies,
// so the server knows which terms they were looking at.
const termsVersion = (job) => ethers.id(JSON.stringify(offerTerms(job)));

// What differs between two sets of terms, as [{ field, before, after }]. `before` is null for
// applications made before terms were saved, which have nothing to compare with.
const changedTerms = (before, after) => (before
  ? Object.keys(after)
    .filter((field) => before[field] !== after[field])
    .map((field) => ({ field, before: before[field] ?? '', after: after[field] }))
  : []);

// Why the worker may not apply yet, or null: the page they applied from showed other terms.
const appliedTermsProblem = ({ job, version }) => (version !== termsVersion(job)
  ? {
    status: 409,
    code: 'TERMS_CHANGED',
    message: 'This job has changed since you opened the page. Please review it, then apply if you still want it.'
  }
  : null);

// Typed data (EIP-712) in the form wallets sign. The offer date is part of it, so a
// signature cannot be reused for a later offer on the same application.
const offerMessage = ({ application, job, worker }) => ({
  domain: DOMAIN,
  types: {
    EIP712Domain: [
      { name: 'name', type: 'string' },
      { name: 'version', type: 'string' },
      { name: 'chainId', type: 'uint256' }
    ],
    OfferAcceptance: FIELDS
  },
  primaryType: 'OfferAcceptance',
  message: {
    statement: STATEMENT,
    applicationId: String(application.id),
    jobPostingId: String(job.id),
    offerSentAt: application.offer_sent_at ? new Date(application.offer_sent_at).toISOString() : '',
    worker,
    ...offerTerms(job)
  }
});

// Verification methods as the blockchain names them. Older jobs say "manual_verification".
const verificationMethods = (selected) => [...new Set(text(selected).split(',')
  .map((method) => method.trim())
  .filter(Boolean)
  .map((method) => (method === 'manual_verification' ? 'manual' : method)))].sort();

// The parts of a signed offer that its contract must carry. `amount` is null if none was signed
// in USDC, which older offers call USD.
const signedTerms = ({ message }) => {
  const [, amount = null, payFrequency = null] = /^(\d+(?:\.\d+)?) USDC? \/ (.*)$/.exec(message.pay) || [];
  return {
    worker: message.worker,
    jobId: message.jobPostingId,
    pay: message.pay,
    amount,
    payFrequency,
    verification: verificationMethods(message.workVerification)
  };
};

// ethers derives the domain type itself and refuses to be given it.
const parts = ({ domain, types: { EIP712Domain: _domain, ...types }, message }) => [domain, types, message];

// Short id of the exact message. Any change to the terms changes it.
const offerVersion = (offer) => ethers.TypedDataEncoder.hash(...parts(offer));

// The address that signed this message, or null if the signature is not a valid one.
const offerSigner = (offer, signature) => {
  try {
    return ethers.verifyTypedData(...parts(offer), signature);
  } catch {
    return null;
  }
};

// Why this signature may not be accepted, or null. `wallets` are the login's own wallets,
// from Privy.
const signatureProblem = ({ offer, version, signature, wallets = [] }) => {
  if (typeof signature !== 'string' || !signature) {
    return { status: 400, message: 'A signature is required to sign the offer' };
  }
  if (version !== offerVersion(offer)) {
    return {
      status: 409,
      code: 'OFFER_CHANGED',
      message: 'The terms of this offer have changed. Please review them and sign again.'
    };
  }
  const signer = offerSigner(offer, signature)?.toLowerCase();
  if (!signer || !wallets.some((wallet) => wallet.toLowerCase() === signer)) {
    return { status: 403, message: 'This signature was not made by your wallet. Please log out, log back in and try again.' };
  }
  return null;
};

// Why the worker may not sign yet, or null: the terms changed since they applied and they have
// not confirmed it. signatureProblem has already tied the request to these exact terms.
const changesProblem = ({ changes, confirmed }) => (changes.length > 0 && confirmed !== true
  ? {
    status: 409,
    code: 'CHANGES_NOT_CONFIRMED',
    message: 'The terms have changed since you applied. Please review the changes and confirm them before signing.'
  }
  : null);

module.exports = {
  offerTerms, signedTerms, termsVersion, changedTerms, appliedTermsProblem, offerMessage, offerVersion, offerSigner, signatureProblem, changesProblem
};
