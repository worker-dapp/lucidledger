// Contact details and the wallet come from the caller's login, where Privy verified them,
// and never from the request body. verifyToken puts them on req.user, or sets
// req.contactLookupFailed when Privy could not be reached.

const LOOKUP_FAILED = {
  status: 503,
  message: 'We could not check your login details just now. Please try again in a minute.'
};

// Why the caller may not take a role that needs both a verified email and phone, or null.
// "We could not check" is kept apart from "you have none" (#145): the second tells people
// to link something they may already have linked.
const contactProblem = (req) => {
  if (req.contactLookupFailed) return LOOKUP_FAILED;
  if (!req.user?.email || !req.user?.phone) {
    return { status: 400, message: 'Link a verified email and phone number to your login first' };
  }
  return null;
};

// Why no profile can be created for the caller yet, or null. Pay and fees go to the stored
// wallet, so a profile never starts without it, and no other address is used in its place.
const walletProblem = (req) => {
  if (req.contactLookupFailed) return LOOKUP_FAILED;
  if (!req.user?.smartWallet) {
    return { status: 400, message: 'Your wallet is still being set up. Wait a few seconds and try again.' };
  }
  return null;
};

// The contact and wallet columns to write on update. A detail the login does not have is left alone,
// so a failed lookup or an unlinked method never blanks a stored one.
const contactUpdates = (req) => ({
  ...(req.user?.email ? { email: req.user.email } : {}),
  ...(req.user?.phone ? { phone_number: req.user.phone } : {}),
  ...(req.user?.smartWallet ? { wallet_address: req.user.smartWallet } : {})
});

module.exports = { LOOKUP_FAILED, contactProblem, walletProblem, contactUpdates };
