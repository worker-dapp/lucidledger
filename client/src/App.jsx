import { Routes, Route, Navigate, useNavigate, useLocation } from "react-router-dom";
import { PrivyProvider } from "@privy-io/react-auth";
import { SmartWalletsProvider } from "@privy-io/react-auth/smart-wallets";
import { baseSepolia } from "viem/chains";
import LandingPage from "./pages/LandingPage";
import EmployerLandingPage from "./pages/EmployerLandingPage";
import AboutPage from "./pages/NewAbout";
import WorkforceDashboard from "./EmployerPages/WorkforceDashboard";
import ComplianceHub from "./EmployerPages/ComplianceHub";
import EmployerProfile from "./EmployerPages/EmployerProfile";
import EmployeeProfile from "./EmployeePages/EmployeeProfile";
import ContractFactory from "./EmployerPages/ContractFactory";
import EmployeeJobsPage from "./EmployeePages/EmployeeJobsPage";
import JobTracker from "./EmployeePages/JobTracker";
import SupportCenter from "./EmployeePages/SupportCenter";
import { useEffect, useState, useRef } from "react";
import UserProfile from "./pages/UserProfile";
import EmployerSupportCenter from "./EmployerPages/EmployerSupportCenter";
import MediatorResolution from "./pages/MediatorResolution";
import MediatorInvitation from "./pages/MediatorInvitation";
import RecruiterLandingPage from "./pages/RecruiterLandingPage";
import RecruiterLayout from "./RecruiterPages/RecruiterLayout";
import RecruiterDashboard from "./RecruiterPages/RecruiterDashboard";
import CandidatePipelineTab from "./RecruiterPages/CandidatePipelineTab";
import RecruiterProfile from "./RecruiterPages/RecruiterProfile";
import KioskPage from "./pages/KioskPage";
import KioskManagement from "./EmployerPages/KioskManagement";
import AdminMediators from "./pages/AdminMediators";
import AdminDashboard from "./pages/AdminDashboard";
import AdminDeployFactory from "./pages/AdminDeployFactory";
import AdminEmployers from "./pages/AdminEmployers";
import apiService from "./services/api";
import { setAuthTokenProvider } from "./services/authToken";
import { useAuth } from "./hooks/useAuth";
import { useIdleTimeout } from "./hooks/useIdleTimeout";
import IdleTimeoutWarning from "./components/IdleTimeoutWarning";

import AdminGate from "./components/AdminGate";
import ProtectedRoute from "./components/ProtectedRoute";
import WrongRoleNotice from "./components/WrongRoleNotice";
import { ROLE_HOME, rememberRole, resolveLanding, startSignup } from "./utils/roles";
import EmployeeLayout from "./components/EmployeeLayout";
import EmployerLayout from "./components/EmployerLayout";

// Pages anyone can open. A login arriving on one is sent to its own home page.
const PUBLIC_PAGES = ['/', '/about-us', '/employers', '/job-search'];

// Inner component to handle redirects based on auth state
const AppContent = () => {
  const {
    user,
    isAuthenticated,
    isLoading,
    getAccessToken,
    primaryWallet,
    smartWalletAddress,
    logout,
    logoutForCertain,
  } = useAuth();
  const navigate = useNavigate();
  const location = useLocation();
  const [hasRedirected, setHasRedirected] = useState(false);
  const [checkingProfile, setCheckingProfile] = useState(false);
  const [initialLoadComplete, setInitialLoadComplete] = useState(false);
  // { type: 'wrongSide', role, wanted } or { type: 'noAccount', wanted }: see resolveLanding
  const [notice, setNotice] = useState(null);

  // Track live auth state so the profile-check timeout can abort on logout
  const isAuthenticatedRef = useRef(isAuthenticated);

  // Number of the latest profile check. Privy can update the user while a check is still
  // running, which starts another; only the latest may act on its result.
  const profileCheckRef = useRef(0);

  useEffect(() => {
    if (getAccessToken) {
      setAuthTokenProvider(() => getAccessToken());
    }
  }, [getAccessToken]);

  // Keep isAuthenticatedRef in sync so setTimeout callbacks can read live auth state
  useEffect(() => { isAuthenticatedRef.current = isAuthenticated; }, [isAuthenticated]);

  // Track previous user ID to detect new logins AND logouts
  const prevUserIdRef = useRef(user?.id);

  useEffect(() => {
    // Reset redirect flags when user ID changes (new login) OR when user logs out
    if (user?.id && user.id !== prevUserIdRef.current) {
      // New login or different user
      setHasRedirected(false);
      setCheckingProfile(false);
      prevUserIdRef.current = user.id;
    } else if (!user && prevUserIdRef.current) {
      // User logged out - reset flags so next login triggers profile check
      setHasRedirected(false);
      setCheckingProfile(false);
      prevUserIdRef.current = null;
    }
  }, [user?.id, user]);

  // Mark initial load as complete after Privy finishes loading
  // Handle isLoading being undefined (not just false) as "loading complete"
  useEffect(() => {
    if (isLoading !== true && !initialLoadComplete) {
      setInitialLoadComplete(true);
    }
  }, [isLoading, initialLoadComplete]);

  // Track previous pathname to detect actual navigation
  const prevPathnameRef = useRef(location.pathname);

  // Reset hasRedirected when:
  // 1. User navigates TO a public page FROM a non-public page
  // 2. User moves between the worker (/) and employer (/employers) landing pages
  // This prevents infinite loops while still allowing re-check when returning to public pages
  useEffect(() => {
    const isPublicPage = PUBLIC_PAGES.includes(location.pathname);
    const wasPublicPage = PUBLIC_PAGES.includes(prevPathnameRef.current);

    const isEmployeeLanding = location.pathname === '/';
    const isEmployerLanding = location.pathname === '/employers';
    const wasEmployeeLanding = prevPathnameRef.current === '/';
    const wasEmployerLanding = prevPathnameRef.current === '/employers';
    const switchedLanding = (isEmployeeLanding && wasEmployerLanding) || (isEmployerLanding && wasEmployeeLanding);

    // Reset if we navigated TO a public page FROM a non-public page, OR if we moved between the two landing pages
    if (hasRedirected && (isPublicPage && !wasPublicPage || switchedLanding)) {
      setHasRedirected(false);
      setCheckingProfile(false);
    }

    prevPathnameRef.current = location.pathname;
  }, [location.pathname, hasRedirected]);

  useEffect(() => {
    // Wait for loading to complete and user to be available
    // Redirect authenticated users from landing page or any public page
    const isPublicPage = PUBLIC_PAGES.includes(location.pathname);
    // isLoading can be undefined initially, so treat undefined as "not loading"
    const loadingComplete = isLoading !== true; // Handle both false AND undefined as "loading complete"
    // Don't run check until initial load is complete to prevent FOUC
    // Use user object as primary auth check - if user exists, they're authenticated
    const isUserAuthenticated = isAuthenticated === true || (user && isAuthenticated !== false);
    // Also require smartWalletAddress to be initialized before checking — it is the primary
    // DB identity key. Without it the wallet lookup is skipped entirely, profileExists stays
    // false, and existing users get incorrectly routed to onboarding. smartWalletAddress is
    // already in the dep array so the effect re-fires automatically when it becomes available.
    const shouldCheck = loadingComplete && initialLoadComplete && isUserAuthenticated && user && isPublicPage && !hasRedirected && !checkingProfile && !notice && !!smartWalletAddress;

    if (shouldCheck) {
      setHasRedirected(true);
      setCheckingProfile(true);

      // Check if user already has a profile in backend (works for both email and phone login)
      const checkId = ++profileCheckRef.current;
      // A worker who clicked Save or Apply before logging in goes back to that job.
      const resumePendingAction = () => {
        const pendingAction = localStorage.getItem('pendingAction');
        if (!pendingAction) return;
        try {
          const { type, jobId, timestamp } = JSON.parse(pendingAction);
          if (Date.now() - timestamp < 10 * 60 * 1000) {
            navigate(`/job-search?action=${type}&jobId=${jobId}`, { replace: true });
            return;
          }
        } catch (e) {
          console.error('Error parsing pending action:', e);
        }
        localStorage.removeItem('pendingAction');
      };
      const checkProfileAndRedirect = async () => {
        // Abort if user logged out before the check could run
        if (isAuthenticatedRef.current === false) {
          setCheckingProfile(false);
          return;
        }
        try {
          const statusResponse = await apiService.getProfileStatus();
          if (checkId !== profileCheckRef.current) return;
          const landing = resolveLanding({
            role: statusResponse?.data?.role ?? null,
            pending: localStorage.getItem('pendingRole'),
            intent: localStorage.getItem('loginIntent'),
            path: location.pathname,
          });

          if (landing.type === 'wrongSide' || landing.type === 'noAccount') {
            localStorage.removeItem('loginIntent');
            setNotice(landing);
          } else if (landing.type === 'signup') {
            startSignup(landing.wanted);
            navigate('/user-profile', { replace: true });
          } else if (landing.type === 'go') {
            if (statusResponse?.data?.role) rememberRole(statusResponse.data.role);
            navigate(landing.to, { replace: true });
          } else {
            rememberRole('employee');
            resumePendingAction();
          }
        } catch (error) {
          if (checkId !== profileCheckRef.current) return;
          console.error('Error during profile check:', error);
          // A network or server error during the check does NOT mean the user has no profile.
          // Routing to /user-profile here would send established users back to onboarding
          // every time there's a transient API failure. Reset flags so they can retry.
          // Wait first: resetting at once would repeat the request in a tight loop.
          setTimeout(() => {
            if (checkId === profileCheckRef.current) setHasRedirected(false);
          }, 5000);
        } finally {
          if (checkId === profileCheckRef.current) setCheckingProfile(false);
        }
      };

      // smartWalletAddress is now guaranteed non-null before this block runs,
      // so no artificial delay is needed. Run immediately.
      checkProfileAndRedirect();
    }
  }, [isLoading, isAuthenticated, user, primaryWallet, smartWalletAddress, location.pathname, navigate, hasRedirected, checkingProfile, initialLoadComplete, notice]);

  // Automatic logout after 15 minutes without activity (a warning at 13). Off in demo mode.
  const [loggingOut, setLoggingOut] = useState(false);
  const handleIdleTimeout = () => {
    setLoggingOut(true);
    logoutForCertain();
  };

  const { showWarning, stayLoggedIn } = useIdleTimeout({
    enabled: import.meta.env.VITE_DEMO_MODE !== 'true' && isAuthenticated === true && !loggingOut,
    loggedOut: isLoading === false && isAuthenticated === false,
    onTimeout: handleIdleTimeout,
  });

  const handleNoticeSignUp = () => {
    startSignup(notice.wanted);
    setNotice(null);
    navigate('/user-profile', { replace: true });
  };

  const handleNoticeContinue = () => {
    rememberRole(notice.role);
    setNotice(null);
    navigate(ROLE_HOME[notice.role], { replace: true });
  };

  const handleNoticeLogout = async () => {
    setNotice(null);
    await logout();
  };

  if (!showWarning && !loggingOut && !notice) return null;

  return (
    <>
      {(showWarning || loggingOut) && (
        <IdleTimeoutWarning
          loggingOut={loggingOut}
          onStayLoggedIn={stayLoggedIn}
          onLogOut={handleIdleTimeout}
        />
      )}
      {notice && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 px-4">
          {notice.type === 'wrongSide' ? (
            <WrongRoleNotice
              role={notice.role}
              wanted={notice.wanted}
              onContinue={handleNoticeContinue}
              onLogout={handleNoticeLogout}
            />
          ) : (
            <div className="bg-white rounded-2xl shadow-xl max-w-sm w-full p-8 text-center">
              <div className="text-4xl mb-3">🔍</div>
              <h2 className="text-2xl font-bold text-[#0D3B66] mb-2">No account found!</h2>
              <p className="text-gray-500 mb-6">
                It looks like you don't have an account yet.
              </p>
              <button
                onClick={handleNoticeSignUp}
                className="w-full px-4 py-3 bg-[#EE964B] text-white rounded-lg font-bold text-lg hover:bg-[#d97b33] transition-colors mb-4"
              >
                Sign Up
              </button>
              <button
                onClick={handleNoticeLogout}
                className="w-full px-4 py-2 text-sm text-gray-400 hover:text-gray-600 transition-colors mt-1"
              >
                Cancel
              </button>
            </div>
          )}
        </div>
      )}
    </>
  );
};

const App = () => {
  // Kiosk page is fully standalone — no Privy, no auth, works over HTTP
  if (window.location.pathname === '/kiosk') {
    return <KioskPage />;
  }

  // Check if Privy app ID is configured
  const privyAppId = import.meta.env.VITE_PRIVY_APP_ID;

  if (!privyAppId) {
    console.error('VITE_PRIVY_APP_ID is not configured. Please set this environment variable.');
    return (
      <div style={{ padding: '20px', textAlign: 'center' }}>
        <h2>Configuration Error</h2>
        <p>Privy App ID is not configured.</p>
        <p>Please contact the administrator.</p>
      </div>
    );
  }

  return (
    <PrivyProvider
      appId={privyAppId}
      config={{
        embeddedWallets: {
          createOnLogin: "users-without-wallets",
        },
        defaultChain: baseSepolia,
        supportedChains: [baseSepolia],
      }}
    >
      <SmartWalletsProvider>
        <AppContent />
        <div>
          <Routes>
            {/* Public Routes */}
            <Route path="/" element={<LandingPage />} />
            <Route path="/employers" element={<EmployerLandingPage />} />
            <Route path="/about-us" element={<AboutPage />} />

            {/* Protected Routes */}
            <Route path="/user-profile" element={
              <ProtectedRoute>
                <UserProfile />
              </ProtectedRoute>
            } />

            {/* Employee Routes */}
            <Route element={<EmployeeLayout />}>
              <Route path="/job-search" element={<EmployeeJobsPage />} />
              <Route path="/job-tracker" element={
                <ProtectedRoute requiredRole="employee">
                  <JobTracker />
                </ProtectedRoute>
              } />
              <Route path="/support-center" element={
                <ProtectedRoute requiredRole="employee">
                  <SupportCenter />
                </ProtectedRoute>
              } />
              <Route path="/employee-profile" element={
                <ProtectedRoute requiredRole="employee">
                  <EmployeeProfile />
                </ProtectedRoute>
              } />
            </Route>

            {/* Employer Routes */}
            <Route path="/employerDashboard" element={<Navigate to="/contract-factory" replace />} />
            {/* Redirect old job posting route to Recruitment Hub */}
            <Route path="/job" element={<Navigate to="/contract-factory" replace />} />
            <Route element={<EmployerLayout />}>
              <Route path="/employer-profile" element={
                <ProtectedRoute requiredRole="employer">
                  <EmployerProfile />
                </ProtectedRoute>
              } />
              <Route path="/contract-factory" element={
                <ProtectedRoute requiredRole="employer">
                  <ContractFactory />
                </ProtectedRoute>
              } />
              <Route path="/workforce" element={
                <ProtectedRoute requiredRole="employer">
                  <WorkforceDashboard />
                </ProtectedRoute>
              } />
              <Route path="/compliance" element={
                <ProtectedRoute requiredRole="employer">
                  <ComplianceHub />
                </ProtectedRoute>
              } />
              <Route path="/employer-support" element={
                <ProtectedRoute requiredRole="employer">
                  <EmployerSupportCenter />
                </ProtectedRoute>
              } />
              <Route path="/kiosks" element={
                <ProtectedRoute requiredRole="employer">
                  <KioskManagement />
                </ProtectedRoute>
              } />
            </Route>

            {/* Mediator Route - Self-validates via DB-backed mediator list */}
            <Route path="/resolve-disputes" element={<MediatorResolution />} />
            <Route path="/mediator-invitation" element={<MediatorInvitation />} />

            {/* Recruiter Routes - Self-signup, DB-backed */}
            <Route path="/recruiter" element={<RecruiterLandingPage />} />
            <Route element={<RecruiterLayout />}>
              <Route path="/recruiter-dashboard" element={<RecruiterDashboard />} />
              <Route path="/recruiter-candidates" element={<CandidatePipelineTab />} />
              <Route path="/recruiter-profile" element={<RecruiterProfile />} />
            </Route>

            {/* Admin Routes - AdminGate asks the server (ADMIN_EMAILS) */}
            <Route path="/admin" element={<AdminGate><AdminDashboard /></AdminGate>} />
            <Route path="/admin/employers" element={<AdminGate><AdminEmployers /></AdminGate>} />
            <Route path="/admin/mediators" element={<AdminGate><AdminMediators /></AdminGate>} />
            <Route path="/admin/deploy-factory" element={<AdminGate><AdminDeployFactory /></AdminGate>} />

            {/* 404 - Must be last */}
            <Route path="*" element={<h1>404 - Not Found</h1>} />
          </Routes>
        </div>
      </SmartWalletsProvider>
    </PrivyProvider>
  );
};

export default App;
