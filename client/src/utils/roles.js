// One login, one role (#193). The server says which role a login holds (`role` from
// GET /api/profile-status). What is stored here only decides which pages to show; it never
// grants anything.
//   persistedUserRole  the role the server reported for this login
//   pendingRole        the side someone clicked before they had an account
//   loginIntent        'login' or 'signup' while a click on one of those buttons is in progress

export const ROLE_HOME = {
  employee: '/job-search',
  employer: '/contract-factory',
  recruiter: '/recruiter-dashboard',
  mediator: '/resolve-disputes',
  admin: '/admin',
};

export const ROLE_LABEL = {
  employee: 'a worker',
  employer: 'an employer',
  recruiter: 'a recruiter',
  mediator: 'a mediator',
  admin: 'an admin',
};

export const getStoredRole = () =>
  localStorage.getItem('persistedUserRole') || localStorage.getItem('pendingRole') || '';

// Someone was logged in on this browser and has not logged out.
export const hasKnownLogin = () => !!localStorage.getItem('persistedUserRole');

// The login has this role: remember it, and forget whatever was clicked on the way in.
export const rememberRole = (role) => {
  localStorage.setItem('persistedUserRole', role);
  ['pendingRole', 'loginIntent'].forEach((key) => localStorage.removeItem(key));
};

// The login has no role yet and is about to sign up on this side.
export const startSignup = (role) => {
  localStorage.setItem('pendingRole', role);
  ['persistedUserRole', 'loginIntent'].forEach((key) => localStorage.removeItem(key));
};

// What to do with a login once the server has said which role it holds.
//   role     from the server, or null for a new login
//   pending  the side clicked, if any; `intent` is set only if it was clicked just now
//   path     the public page they are on
export const resolveLanding = ({ role, pending, intent, path }) => {
  if (role) {
    // Admins and mediators have no Log In button of their own, so using another one is not a
    // mistake. Trying to sign up again is.
    const mayUseAnyLogin = role === 'admin' || role === 'mediator';
    const choseSide = intent === 'signup' || (intent === 'login' && !mayUseAnyLogin);
    if (pending && choseSide && pending !== role) return { type: 'wrongSide', role, wanted: pending };
    // Workers use the public pages too, so they stay where they are.
    return role === 'employee' ? { type: 'stay' } : { type: 'go', to: ROLE_HOME[role] };
  }
  const wanted = pending || (path === '/employers' ? 'employer' : 'employee');
  if (wanted === 'recruiter') return { type: 'go', to: '/recruiter' };
  // A worker is asked on the profile page whether they already have an account (#144).
  if (intent === 'login' && wanted === 'employer') return { type: 'noAccount', wanted };
  return { type: 'signup', wanted };
};
