// One login, one role (#193). The database enforces it (migration 038); this holds the
// wording, so every sign-up explains the refusal the same way.

const LABELS = {
  employee: 'a worker', employer: 'an employer', recruiter: 'a recruiter',
  mediator: 'a mediator', admin: 'an admin'
};

// Why a login holding `held` cannot take the role `wanted`, or null.
const roleProblem = (held, wanted) => {
  if (!held) return null;
  if (held === wanted) {
    return { status: 409, message: 'You already have a profile on this login. Refresh the page.' };
  }
  return {
    status: 409,
    message: `This login is already registered as ${LABELS[held]}, and each login has one role. ` +
      `To be ${LABELS[wanted]}, log out and use a different login, with its own email and phone.`
  };
};

// The role named in the error the migration 038 trigger raises, or null for any other error.
const heldRoleFromError = (error) => {
  const db = error?.original || error?.parent;
  return db?.code === 'LR001' ? db.detail : null;
};

module.exports = { roleProblem, heldRoleFromError };
