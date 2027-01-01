import React, { useCallback, useEffect, useState } from "react";
import { LogOut, Shield, XCircle } from "lucide-react";
import apiService from "../services/api";
import { useAuth } from "../hooks/useAuth";
import LogoutButton from "./LogoutButton";
import PageSpinner from "./PageSpinner";

const Card = ({ children, border = "border-gray-200" }) => (
  <div className="min-h-screen bg-gray-50 flex items-center justify-center">
    <div className={`bg-white rounded-xl border ${border} p-8 max-w-md text-center`}>{children}</div>
  </div>
);

// Shows an admin page only once the server has said this login is an admin. This only decides
// what to draw: every admin route checks again on the server.
const AdminGate = ({ children }) => {
  const { user, isLoading, login } = useAuth();
  // The answer for one login, so a different login never sees the last one's.
  const [answer, setAnswer] = useState(null); // { userId, isAdmin } or { userId, failed }
  const userId = user?.id;

  const check = useCallback(async () => {
    if (!userId) return;
    setAnswer(null);
    try {
      const response = await apiService.getProfileStatus();
      setAnswer({ userId, isAdmin: response?.data?.role === "admin" });
    } catch (err) {
      console.error("Error checking admin status:", err);
      setAnswer({ userId, failed: true });
    }
  }, [userId]);

  useEffect(() => { check(); }, [check]);

  if (isLoading || (user && answer?.userId !== userId)) {
    return <PageSpinner className="min-h-screen bg-gray-50" />;
  }

  if (!user) {
    return (
      <Card>
        <Shield className="h-12 w-12 text-blue-500 mx-auto mb-4" />
        <h1 className="text-xl font-semibold text-gray-800 mb-2">Administrator Login</h1>
        <p className="text-gray-600 mb-6">Sign in with your authorized email address.</p>
        <button
          onClick={login}
          className="px-4 py-2 bg-[#0D3B66] text-white rounded-lg hover:bg-[#0a2d4d] transition-colors"
        >
          Sign In
        </button>
        <p className="text-xs text-gray-400 mt-4">Only authorized administrators can access this page.</p>
      </Card>
    );
  }

  if (answer.failed) {
    return (
      <Card>
        <h1 className="text-xl font-semibold text-gray-800 mb-2">Couldn't check your access</h1>
        <p className="text-gray-600 mb-6">Something went wrong on our side. Please try again.</p>
        <button
          onClick={check}
          className="px-4 py-2 bg-[#0D3B66] text-white rounded-lg hover:bg-[#0a2d4d] transition-colors"
        >
          Try Again
        </button>
      </Card>
    );
  }

  if (!answer.isAdmin) {
    return (
      <Card border="border-red-200">
        <XCircle className="h-12 w-12 text-red-500 mx-auto mb-4" />
        <h1 className="text-xl font-semibold text-gray-800 mb-2">Access Denied</h1>
        <p className="text-gray-600 mb-4">This page is only accessible to platform administrators.</p>
        <div className="bg-gray-50 rounded-lg p-3 text-sm mb-4">
          <p className="text-gray-500 mb-1">Your email:</p>
          <p className="font-mono text-xs text-gray-700 break-all">{user.email?.address || "Not available"}</p>
        </div>
        <LogoutButton className="flex items-center gap-2 px-4 py-2 mx-auto text-sm text-gray-600 hover:text-gray-800 hover:bg-gray-100 rounded-lg transition-colors border border-gray-200">
          <LogOut className="h-4 w-4" />
          Sign Out & Try Another Account
        </LogoutButton>
      </Card>
    );
  }

  return children;
};

export default AdminGate;
