import { usePrivy, useWallets, useLinkAccount, useUpdateAccount } from "@privy-io/react-auth";
import { useSmartWallets } from "@privy-io/react-auth/smart-wallets";

const getPrimaryWallet = (wallets) => {
  if (!wallets || wallets.length === 0) {
    return null;
  }

  return wallets.find((wallet) => wallet.chainType === "ethereum") || wallets[0];
};

const APP_STORAGE_KEYS = [
  'pendingRole',
  'persistedUserRole',
  'loginIntent',
  'pendingAction',
];

// Where Privy keeps the login in this browser.
const PRIVY_LOGIN_KEYS = ['privy:token', 'privy:refresh_token', 'privy:pat', 'privy:id_token'];
const PRIVY_LOGIN_COOKIES = ['privy-token', 'privy-refresh-token', 'privy-session', 'privy-id-token'];
const LOGOUT_LIMIT_MS = 10 * 1000;

export const useAuth = (linkCallbacks, updateCallbacks) => {
  const { user, authenticated, ready, login, logout: privyLogout, getAccessToken } = usePrivy();
  const { wallets } = useWallets();
  const { client: smartWalletClient } = useSmartWallets();
  const { linkEmail, linkPhone } = useLinkAccount(linkCallbacks);
  const { updateEmail, updatePhone } = useUpdateAccount(updateCallbacks);
  const smartWalletAccount = user?.linkedAccounts?.find(
    (account) => account.type === "smart_wallet"
  );

  const logout = async () => {
    // Privy first: a page that is still open would otherwise see someone logged in with no role,
    // and briefly send them elsewhere (#70).
    await privyLogout();
    APP_STORAGE_KEYS.forEach((key) => localStorage.removeItem(key));
  };

  // For the automatic logout, when nobody is there to try again. Privy's logout can fail or never
  // finish (#122), so after a limit the login is removed from this browser anyway. Loading the
  // home page afresh also clears everything the last person had on screen.
  const logoutForCertain = async () => {
    try {
      await Promise.race([logout(), new Promise((resolve) => setTimeout(resolve, LOGOUT_LIMIT_MS))]);
    } catch (error) {
      console.error('Privy logout failed:', error);
    }
    [...APP_STORAGE_KEYS, ...PRIVY_LOGIN_KEYS].forEach((key) => localStorage.removeItem(key));
    PRIVY_LOGIN_COOKIES.forEach((name) => { document.cookie = `${name}=; Max-Age=0; path=/`; });
    window.location.replace('/');
  };

  return {
    user,
    isAuthenticated: authenticated,
    isLoading: !ready,
    login,
    logout,
    logoutForCertain,
    getAccessToken,
    wallets,
    primaryWallet: getPrimaryWallet(wallets),
    smartWalletClient,
    smartWalletAddress: smartWalletAccount?.address || null,
    linkEmail,
    linkPhone,
    updateEmail,
    updatePhone,
  };
};

export default useAuth;
