// The job terms a worker agrees to, as the server names them (server/utils/offerMessage.js).
export const TERM_LABELS = {
  company: "Company",
  jobTitle: "Job title",
  pay: "Pay",
  additionalCompensation: "Additional compensation",
  benefits: "Benefits",
  jobType: "Job type",
  locationType: "Workplace",
  location: "Location",
  responsibilities: "Responsibilities",
  skills: "Skills",
  description: "Description",
  workVerification: "How your work is verified",
  recruiterFees: "Recruiter",
};

// What differs between two sets of terms, as [{ field, before, after }].
export const changedTerms = (before, after) =>
  before && after
    ? Object.keys(after)
        .filter((field) => before[field] !== after[field])
        .map((field) => ({ field, before: before[field], after: after[field] }))
    : [];

// Contracts the blockchain may have moved on from without us hearing.
export const isUnfinished = ({ status } = {}) => status === "active" || status === "disputed";

// Whether the server found that our factory didn't create this contract.
export const notGenuine = ({ terms_check, terms_check_details } = {}) => terms_check === "differs"
  && !!terms_check_details?.differences?.some(({ field }) => field === "contract");
