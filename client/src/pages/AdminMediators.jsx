import React, { useEffect, useState } from "react";
import {
  AlertTriangle,
  ArrowLeft,
  CheckCircle,
  Copy,
  Loader2,
  LogOut,
  Mail,
  Plus,
  Shield,
  Trash2,
  UserCheck,
  UserX,
  Zap,
  XCircle,
} from "lucide-react";
import { Link } from "react-router-dom";
import apiService from "../services/api";
import { assignMediator } from "../contracts/workContractInteractions";
import { notGenuine } from "../utils/terms";
import { parseAAError } from "../contracts/aaClient";
import { getOnChainAdminAddress } from "../contracts/adminUtils";
import { useAuth } from "../hooks/useAuth";
import LogoutButton from "../components/LogoutButton";

const STATUS_BADGES = {
  invited: { label: "invited", className: "bg-blue-100 text-blue-700" },
  pending_confirmation: { label: "needs confirmation", className: "bg-amber-100 text-amber-700" },
  active: { label: "active", className: "bg-green-100 text-green-700" },
  inactive: { label: "inactive", className: "bg-gray-100 text-gray-600" },
};

const displayName = (mediator) =>
  mediator.first_name && mediator.last_name
    ? `${mediator.first_name} ${mediator.last_name}`
    : mediator.email;

const AdminMediators = () => {
  const { user, login, smartWalletClient, smartWalletAddress } = useAuth();
  const [loading, setLoading] = useState(true);
  const [mediators, setMediators] = useState([]);
  const [disputedContracts, setDisputedContracts] = useState([]);
  const [assignmentSelection, setAssignmentSelection] = useState({});
  const [assigningId, setAssigningId] = useState(null);
  const [error, setError] = useState("");
  const [success, setSuccess] = useState("");
  const [showAddForm, setShowAddForm] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [txMessage, setTxMessage] = useState("");
  const [newMediator, setNewMediator] = useState({
    email: "",
    first_name: "",
    last_name: "",
  });
  // The latest invitation link. Shown once: the server keeps only a hash of it.
  const [invitation, setInvitation] = useState(null);
  const [copied, setCopied] = useState(false);
  const [busyId, setBusyId] = useState(null);

  // On-chain admin wallet mismatch detection
  const [onChainAdmin, setOnChainAdmin] = useState(null);
  const [walletMismatch, setWalletMismatch] = useState(false);
  const [isAdmin, setIsAdmin] = useState(false);
  const [adminCheckComplete, setAdminCheckComplete] = useState(false);

  // Get current user's email
  const userEmail = user?.email?.address?.toLowerCase() || "";

  const handleTxStatusChange = ({ message }) => {
    setTxMessage(message);
  };

  // Check admin status server-side by attempting to fetch admin data
  useEffect(() => {
    const checkAdminStatus = async () => {
      // Check if user has a session (wallet or user object)
      if (!user && !smartWalletAddress) {
        setAdminCheckComplete(true);
        return;
      }

      try {
        // Attempt to fetch mediators - will fail with 403 if not admin
        const response = await apiService.getAllMediators();
        if (response.success) {
          setIsAdmin(true);
        }
      } catch (err) {
        // 403 means not admin, which is expected for non-admins
        if (err.status !== 403) {
          console.error("Error checking admin status:", err);
        }
        setIsAdmin(false);
      } finally {
        setAdminCheckComplete(true);
      }
    };

    checkAdminStatus();
  }, [user, smartWalletAddress]);

  // Fetch on-chain admin address on mount
  useEffect(() => {
    const fetchOnChainAdmin = async () => {
      const admin = await getOnChainAdminAddress();
      setOnChainAdmin(admin);
    };
    fetchOnChainAdmin();
  }, []);

  // Check for wallet mismatch when wallet or onChainAdmin changes
  useEffect(() => {
    if (onChainAdmin && smartWalletAddress) {
      const mismatch = onChainAdmin.toLowerCase() !== smartWalletAddress.toLowerCase();
      setWalletMismatch(mismatch);
    } else {
      setWalletMismatch(false);
    }
  }, [onChainAdmin, smartWalletAddress]);

  // Fetch mediators and disputed contracts after admin check completes
  useEffect(() => {
    const fetchAdminData = async () => {
      // Wait for admin check to complete
      if (!adminCheckComplete) {
        return;
      }

      if ((!user && !smartWalletAddress) || !isAdmin) {
        setLoading(false);
        return;
      }

      try {
        const [mediatorsResponse, disputesResponse] = await Promise.all([
          apiService.getAllMediators(),
          apiService.getDisputedContractsForAdmin(),
        ]);

        if (mediatorsResponse.success) {
          setMediators(mediatorsResponse.data);
        }

        if (disputesResponse.success) {
          setDisputedContracts(disputesResponse.data);
          const selections = {};
          disputesResponse.data.forEach((contract) => {
            if (contract.mediator_id || contract.mediator?.id) {
              selections[contract.id] = String(contract.mediator_id || contract.mediator.id);
            }
          });
          setAssignmentSelection(selections);
        }
      } catch (err) {
        console.error("Error fetching mediators:", err);
        setError(err.message || "Failed to fetch mediators");
      } finally {
        setLoading(false);
      }
    };

    fetchAdminData();
  }, [user, smartWalletAddress, isAdmin, adminCheckComplete]);

  const flash = (message) => {
    setSuccess(message);
    setTimeout(() => setSuccess(""), 3000);
  };

  const replaceMediator = (updated) =>
    setMediators((prev) => prev.map((m) => (m.id === updated.id ? updated : m)));

  const showInvitation = (mediator, link) => {
    setCopied(false);
    setInvitation({ mediatorId: mediator.id, email: mediator.invited_email, ...link });
  };

  const handleInvite = async (e) => {
    e.preventDefault();
    setSubmitting(true);
    setError("");
    setSuccess("");

    try {
      const response = await apiService.inviteMediator(newMediator);
      setMediators((prev) => [response.data, ...prev]);
      showInvitation(response.data, response.invitation);
      setNewMediator({ email: "", first_name: "", last_name: "" });
      setShowAddForm(false);
    } catch (err) {
      console.error("Error inviting mediator:", err);
      setError(err.message || "Failed to invite mediator");
    } finally {
      setSubmitting(false);
    }
  };

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(invitation.url);
      setCopied(true);
    } catch {
      setError("Could not copy automatically. Select the link and copy it instead.");
    }
  };

  // Runs one action on one mediator, with its buttons disabled meanwhile.
  const runAction = async (mediator, action, message) => {
    setBusyId(mediator.id);
    setError("");
    try {
      const response = await action();
      replaceMediator(response.data);
      // Any change to a mediator makes the link on screen out of date.
      setInvitation((prev) => (prev?.mediatorId === mediator.id ? null : prev));
      if (response.invitation) showInvitation(response.data, response.invitation);
      if (message) flash(message);
    } catch (err) {
      console.error("Error updating mediator:", err);
      setError(err.message || "Failed to update mediator");
    } finally {
      setBusyId(null);
    }
  };

  const handleReinvite = (mediator) =>
    runAction(mediator, () => apiService.reinviteMediator(mediator.id));

  const handleRevoke = (mediator) =>
    runAction(
      mediator,
      () => apiService.revokeMediatorInvitation(mediator.id),
      mediator.status === "invited" ? "Invitation revoked" : "Mediator rejected"
    );

  const handleConfirm = (mediator) =>
    runAction(
      mediator,
      () => apiService.confirmMediator(mediator.id, mediator.wallet_address),
      "Mediator confirmed"
    );

  const handleToggleStatus = (mediator) => {
    const status = mediator.status === "active" ? "inactive" : "active";
    return runAction(
      mediator,
      () => apiService.updateMediator(mediator.id, { status }),
      status === "active" ? "Mediator activated" : "Mediator deactivated"
    );
  };

  const handleDelete = async (mediator) => {
    if (!confirm(`Are you sure you want to delete ${mediator.email}?`)) {
      return;
    }

    setError("");
    try {
      await apiService.deleteMediator(mediator.id);
      setMediators((prev) => prev.filter((m) => m.id !== mediator.id));
      setInvitation((prev) => (prev?.mediatorId === mediator.id ? null : prev));
      flash("Mediator deleted successfully");
    } catch (err) {
      console.error("Error deleting mediator:", err);
      setError(err.message || "Failed to delete mediator");
    }
  };

  const activeMediators = mediators.filter(
    (mediator) => mediator.status === "active" && mediator.wallet_address
  );

  const handleAssignMediator = async (contract) => {
    const selectedMediatorId = assignmentSelection[contract.id];
    if (!selectedMediatorId) {
      setError("Select a mediator before assigning.");
      return;
    }

    if (!smartWalletClient || !smartWalletAddress) {
      setError("Connect the admin wallet to assign mediators.");
      return;
    }

    setAssigningId(contract.id);
    setError("");
    setSuccess("");
    setTxMessage("");

    try {
      const mediator = mediators.find((m) => String(m.id) === String(selectedMediatorId));
      if (!mediator?.wallet_address) {
        throw new Error("Selected mediator has no wallet address");
      }

      await assignMediator({
        smartWalletClient,
        contractAddress: contract.contract_address,
        mediatorAddress: mediator.wallet_address,
        onStatusChange: handleTxStatusChange,
      });

      const response = await apiService.assignMediatorToDeployedContract(
        contract.id,
        selectedMediatorId
      );

      if (response.success) {
        const mediator = mediators.find((m) => String(m.id) === String(selectedMediatorId));
        setDisputedContracts((prev) =>
          prev.map((item) =>
            item.id === contract.id
              ? { ...item, mediator_id: Number(selectedMediatorId), mediator }
              : item
          )
        );
        setSuccess("Mediator assigned successfully");
        setTimeout(() => setSuccess(""), 3000);
      }
    } catch (err) {
      console.error("Error assigning mediator:", err);
      setError(parseAAError(err) || err.message || "Failed to assign mediator");
    } finally {
      setAssigningId(null);
      setTxMessage("");
    }
  };

  if (loading) {
    return (
      <div className="min-h-screen bg-gray-50 flex items-center justify-center">
        <div className="flex items-center gap-3 text-gray-600">
          <Loader2 className="h-6 w-6 animate-spin" />
          Checking authorization...
        </div>
      </div>
    );
  }

  // Show login if no session at all
  if (!user && !smartWalletAddress) {
    return (
      <div className="min-h-screen bg-gray-50 flex items-center justify-center">
        <div className="bg-white rounded-xl border border-gray-200 p-8 max-w-md text-center">
          <Shield className="h-12 w-12 text-blue-500 mx-auto mb-4" />
          <h1 className="text-xl font-semibold text-gray-800 mb-2">
            Administrator Login
          </h1>
          <p className="text-gray-600 mb-6">
            Sign in with your authorized email address to access the admin dashboard.
          </p>
          <button
            onClick={login}
            className="px-4 py-2 bg-[#0D3B66] text-white rounded-lg hover:bg-[#0a2d4d] transition-colors"
          >
            Sign In
          </button>
          <p className="text-xs text-gray-400 mt-4">
            Only authorized administrators can access this page.
          </p>
        </div>
      </div>
    );
  }

  if (!isAdmin) {
    return (
      <div className="min-h-screen bg-gray-50 flex items-center justify-center">
        <div className="bg-white rounded-xl border border-red-200 p-8 max-w-md text-center">
          <XCircle className="h-12 w-12 text-red-500 mx-auto mb-4" />
          <h1 className="text-xl font-semibold text-gray-800 mb-2">
            Access Denied
          </h1>
          <p className="text-gray-600 mb-4">
            This page is only accessible to platform administrators.
          </p>
          <div className="bg-gray-50 rounded-lg p-3 text-sm mb-4">
            <p className="text-gray-500 mb-1">Your email:</p>
            <p className="font-mono text-xs text-gray-700 break-all">
              {userEmail || "Not available"}
            </p>
          </div>
          <LogoutButton className="flex items-center gap-2 px-4 py-2 mx-auto text-sm text-gray-600 hover:text-gray-800 hover:bg-gray-100 rounded-lg transition-colors border border-gray-200">
            <LogOut className="h-4 w-4" />
            Sign Out & Try Another Account
          </LogoutButton>
        </div>
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-gray-50">
      {/* Header */}
      <header className="bg-white border-b border-gray-200">
        <div className="container mx-auto px-6 py-4">
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-3">
              <Link to="/admin" className="text-gray-400 hover:text-gray-600 transition-colors">
                <ArrowLeft className="h-5 w-5" />
              </Link>
              <Shield className="h-8 w-8 text-[#0D3B66]" />
              <div>
                <h1 className="text-xl font-semibold text-[#0D3B66]">
                  Admin: Mediator Management
                </h1>
                <p className="text-sm text-gray-500">
                  Invite, confirm, and manage mediators
                </p>
              </div>
            </div>
            <LogoutButton className="flex items-center gap-2 px-3 py-2 text-sm text-gray-600 hover:text-gray-800 hover:bg-gray-100 rounded-lg transition-colors">
              <LogOut className="h-4 w-4" />
              Sign Out
            </LogoutButton>
          </div>
        </div>
      </header>

      {/* Wallet Mismatch Warning */}
      {walletMismatch && (
        <div className="bg-amber-50 border-b border-amber-200">
          <div className="container mx-auto px-6 py-3">
            <div className="flex items-start gap-3">
              <AlertTriangle className="h-5 w-5 text-amber-600 flex-shrink-0 mt-0.5" />
              <div>
                <p className="font-medium text-amber-800">Wallet Mismatch Detected</p>
                <p className="text-sm text-amber-700 mt-1">
                  Your connected wallet does not match the on-chain admin address.
                  Mediator assignment transactions will fail.
                </p>
                <div className="mt-2 text-xs font-mono">
                  <p className="text-amber-600">Connected: {smartWalletAddress}</p>
                  <p className="text-amber-600">Expected: {onChainAdmin}</p>
                </div>
                <p className="text-sm text-amber-700 mt-2">
                  Please connect the correct smart wallet, or redeploy the
                  factory with the current wallet as admin.
                </p>
              </div>
            </div>
          </div>
        </div>
      )}

      <main className="container mx-auto px-6 py-8 max-w-4xl">
        {/* Messages */}
        {error && (
          <div className="mb-6 rounded-xl p-4 bg-red-50 border border-red-200 text-red-700 flex items-center gap-2">
            <AlertTriangle className="h-5 w-5" />
            {error}
            <button onClick={() => setError("")} className="ml-auto">
              <XCircle className="h-4 w-4" />
            </button>
          </div>
        )}

        {success && (
          <div className="mb-6 rounded-xl p-4 bg-green-50 border border-green-200 text-green-700 flex items-center gap-2">
            <CheckCircle className="h-5 w-5" />
            {success}
          </div>
        )}

        {/* Invite Mediator Button */}
        <div className="mb-6">
          <button
            onClick={() => setShowAddForm(!showAddForm)}
            className="flex items-center gap-2 px-4 py-2 bg-[#0D3B66] text-white rounded-lg hover:bg-[#0a2d4d] transition-colors"
          >
            <Plus className="h-4 w-4" />
            Invite Mediator
          </button>
        </div>

        {/* Invite Mediator Form */}
        {showAddForm && (
          <div className="mb-6 bg-white rounded-xl border border-gray-200 p-6">
            <h2 className="text-lg font-semibold text-[#0D3B66] mb-4">
              Invite a Mediator
            </h2>
            <p className="text-sm text-gray-500 mb-4">
              They get a link that works once and expires in 7 days. When they accept, their verified
              email, phone and wallet appear here for you to confirm.
            </p>
            <form onSubmit={handleInvite} className="space-y-4">
              <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                <div>
                  <label className="block text-sm font-medium text-gray-700 mb-1">
                    Email *
                  </label>
                  <input
                    type="email"
                    required
                    value={newMediator.email}
                    onChange={(e) => setNewMediator({ ...newMediator, email: e.target.value })}
                    className="w-full px-3 py-2 border border-gray-300 rounded-lg focus:ring-2 focus:ring-[#0D3B66] focus:border-transparent"
                    placeholder="mediator@example.com"
                  />
                </div>
                <div>
                  <label className="block text-sm font-medium text-gray-700 mb-1">
                    First Name
                  </label>
                  <input
                    type="text"
                    value={newMediator.first_name}
                    onChange={(e) => setNewMediator({ ...newMediator, first_name: e.target.value })}
                    className="w-full px-3 py-2 border border-gray-300 rounded-lg focus:ring-2 focus:ring-[#0D3B66] focus:border-transparent"
                    placeholder="John"
                  />
                </div>
                <div>
                  <label className="block text-sm font-medium text-gray-700 mb-1">
                    Last Name
                  </label>
                  <input
                    type="text"
                    value={newMediator.last_name}
                    onChange={(e) => setNewMediator({ ...newMediator, last_name: e.target.value })}
                    className="w-full px-3 py-2 border border-gray-300 rounded-lg focus:ring-2 focus:ring-[#0D3B66] focus:border-transparent"
                    placeholder="Doe"
                  />
                </div>
              </div>
              <div className="flex gap-3">
                <button
                  type="submit"
                  disabled={submitting}
                  className="px-4 py-2 bg-[#EE964B] text-white rounded-lg hover:bg-[#d97b33] transition-colors disabled:opacity-50 flex items-center gap-2"
                >
                  {submitting ? (
                    <>
                      <Loader2 className="h-4 w-4 animate-spin" />
                      Creating...
                    </>
                  ) : (
                    <>
                      <Mail className="h-4 w-4" />
                      Create Invitation
                    </>
                  )}
                </button>
                <button
                  type="button"
                  onClick={() => setShowAddForm(false)}
                  className="px-4 py-2 border border-gray-300 text-gray-700 rounded-lg hover:bg-gray-50 transition-colors"
                >
                  Cancel
                </button>
              </div>
            </form>
          </div>
        )}

        {/* Invitation link */}
        {invitation && (
          <div className="mb-6 bg-white rounded-xl border border-blue-200 p-6">
            <div className="flex items-start justify-between gap-4">
              <h2 className="text-lg font-semibold text-[#0D3B66]">Invitation for {invitation.email}</h2>
              <button onClick={() => setInvitation(null)} aria-label="Close" className="text-gray-400 hover:text-gray-600">
                <XCircle className="h-5 w-5" />
              </button>
            </div>
            <p className={`text-sm mt-1 mb-3 ${invitation.email_failed ? "text-red-600" : "text-gray-600"}`}>
              {invitation.email_sent
                ? "Emailed. You can also copy the link and send it yourself."
                : invitation.email_failed
                ? "The email could not be sent. Copy the link and send it yourself."
                : "Copy this link and send it to them."}{" "}
              It is only shown now; if you lose it, create a new one.
            </p>
            <div className="flex gap-2">
              <input
                readOnly
                aria-label="Invitation link"
                value={invitation.url}
                onFocus={(e) => e.target.select()}
                className="flex-1 min-w-0 px-3 py-2 border border-gray-300 rounded-lg text-xs font-mono bg-gray-50"
              />
              <button
                onClick={handleCopy}
                className="flex items-center gap-2 px-4 py-2 bg-[#0D3B66] text-white rounded-lg hover:bg-[#0a2d4d] transition-colors"
              >
                {copied ? <CheckCircle className="h-4 w-4" /> : <Copy className="h-4 w-4" />}
                {copied ? "Copied" : "Copy link"}
              </button>
            </div>
          </div>
        )}

        {/* Disputed Contract Assignments */}
        <div className="mb-8 bg-white rounded-xl border border-gray-200 overflow-hidden">
          <div className="px-6 py-4 border-b border-gray-200">
            <h2 className="text-lg font-semibold text-[#0D3B66]">
              Contracts Needing Attention
            </h2>
            <p className="text-sm text-gray-500">
              {disputedContracts.length} contract(s) that are disputed or may not be genuine
            </p>
          </div>

          {txMessage && (
            <div className="px-6 py-3 border-b border-gray-100 text-sm text-gray-600 flex items-center gap-2">
              <Zap className="h-4 w-4 text-[#0D3B66]" />
              {txMessage}
            </div>
          )}

          {disputedContracts.length === 0 ? (
            <div className="px-6 py-12 text-center text-gray-500">
              <Shield className="h-12 w-12 text-gray-300 mx-auto mb-3" />
              <p>No contracts need attention.</p>
            </div>
          ) : (
            <div className="divide-y divide-gray-100">
              {activeMediators.length === 0 && (
                <div className="px-6 py-3 bg-amber-50 border-b border-amber-200">
                  <p className="text-sm text-amber-800">
                    <strong>No mediators available for assignment.</strong> Invite a mediator, then confirm
                    them below once they accept.
                  </p>
                </div>
              )}
              {disputedContracts.map((contract) => {
                const jobTitle = contract.jobPosting?.title || "Untitled role";
                const employerName = contract.employer?.company_name || "Unknown employer";
                const employeeName = contract.employee
                  ? `${contract.employee.first_name || ""} ${contract.employee.last_name || ""}`.trim()
                  : "Unknown worker";
                const assignedMediator = contract.mediator?.email || "Unassigned";
                const selectedValue = assignmentSelection[contract.id] || "";
                const isAssigned = !!(contract.mediator_id || contract.mediator?.id);
                const suspicious = notGenuine(contract);

                return (
                  <div key={contract.id} className="px-6 py-4 flex flex-col gap-3 md:flex-row md:items-center md:justify-between">
                    <div>
                      <p className="font-medium text-[#0D3B66]">{jobTitle}</p>
                      <p className="text-sm text-gray-500">
                        Employer: {employerName} · Worker: {employeeName}
                      </p>
                      <p className="text-xs text-gray-400">
                        Contract: {contract.contract_address}
                      </p>
                      <p className="text-xs text-gray-400">
                        Current mediator: {assignedMediator}
                      </p>
                      {contract.dispute && (
                        <p className="mt-2 text-sm text-gray-700 break-words">
                          <strong>{contract.dispute.raised_by_role === "employer" ? "Employer" : "Worker"} wrote:</strong>{" "}
                          {contract.dispute.reason}
                        </p>
                      )}
                      {suspicious && (
                        <p className="mt-2 text-sm text-red-800 bg-red-50 border border-red-300 rounded-lg p-2">
                          <strong>May not be genuine.</strong> Our factory didn't create this contract, so a mediator can't
                          release its money. {contract.status === "disputed" ? "The worker has reported it. " : ""}
                          Contact both sides, and consider rejecting the employer, which pauses their jobs.
                        </p>
                      )}
                    </div>
                    <div className={`${suspicious ? "hidden" : "flex"} flex-col md:flex-row gap-2 md:items-center`}>
                      <select
                        value={selectedValue}
                        disabled={isAssigned}
                        onChange={(e) =>
                          setAssignmentSelection((prev) => ({
                            ...prev,
                            [contract.id]: e.target.value,
                          }))
                        }
                        className="px-3 py-2 border border-gray-300 rounded-lg text-sm focus:ring-2 focus:ring-[#0D3B66] focus:border-transparent disabled:bg-gray-100"
                      >
                        <option value="">Select mediator</option>
                        {activeMediators.map((mediator) => (
                          <option key={mediator.id} value={mediator.id}>
                            {mediator.first_name && mediator.last_name
                              ? `${mediator.first_name} ${mediator.last_name}`
                              : mediator.email}
                          </option>
                        ))}
                      </select>
                      <button
                        onClick={() => handleAssignMediator(contract)}
                        disabled={isAssigned || !activeMediators.length || assigningId === contract.id || walletMismatch}
                        className="px-4 py-2 bg-[#0D3B66] text-white rounded-lg hover:bg-[#0a2d4d] transition-colors disabled:opacity-50 flex items-center gap-2"
                        title={walletMismatch ? "Wallet mismatch - connect correct admin wallet" : undefined}
                      >
                        {assigningId === contract.id ? (
                          <>
                            <Loader2 className="h-4 w-4 animate-spin" />
                            Assigning...
                          </>
                        ) : (
                          "Assign"
                        )}
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>

        {/* Mediators List */}
        <div className="bg-white rounded-xl border border-gray-200 overflow-hidden">
          <div className="px-6 py-4 border-b border-gray-200">
            <h2 className="text-lg font-semibold text-[#0D3B66]">
              Mediators
            </h2>
            <p className="text-sm text-gray-500">
              {activeMediators.length} active, {mediators.length} in total
            </p>
          </div>

          {mediators.length === 0 ? (
            <div className="px-6 py-12 text-center text-gray-500">
              <Shield className="h-12 w-12 text-gray-300 mx-auto mb-3" />
              <p>No mediators yet.</p>
              <p className="text-sm mt-1">
                Click "Invite Mediator" to send your first invitation.
              </p>
            </div>
          ) : (
            <div className="divide-y divide-gray-100">
              {mediators.map((mediator) => {
                const badge = STATUS_BADGES[mediator.status] || STATUS_BADGES.inactive;
                const busy = busyId === mediator.id;
                const isPending = mediator.status === "pending_confirmation";
                const isInvited = mediator.status === "invited";
                const isInactive = mediator.status === "inactive";
                const expires = mediator.invitation_expires_at && new Date(mediator.invitation_expires_at);
                const expired = isInvited && expires && expires < new Date();
                const otherEmail =
                  isPending && mediator.invited_email && mediator.invited_email !== mediator.email;
                const actionClass =
                  "px-3 py-1.5 rounded-lg text-sm font-medium transition-colors disabled:opacity-50";

                return (
                  <div
                    key={mediator.id}
                    className="px-6 py-4 flex flex-col gap-3 md:flex-row md:items-center md:justify-between"
                  >
                    <div className="flex items-start gap-4 min-w-0">
                      <div className={`w-10 h-10 rounded-full flex-shrink-0 flex items-center justify-center ${
                        mediator.status === "active"
                          ? "bg-green-100 text-green-600"
                          : "bg-gray-100 text-gray-400"
                      }`}>
                        {isInactive ? <UserX className="h-5 w-5" /> : <UserCheck className="h-5 w-5" />}
                      </div>
                      <div className="min-w-0">
                        <p className="font-medium text-[#0D3B66]">{displayName(mediator)}</p>
                        <p className="text-sm text-gray-500 break-all">
                          {mediator.email}
                          {mediator.phone_number && ` · ${mediator.phone_number}`}
                        </p>
                        {mediator.wallet_address && (
                          <p className="text-xs text-gray-400 font-mono break-all">{mediator.wallet_address}</p>
                        )}
                        {otherEmail && (
                          <p className="text-sm text-amber-700 mt-1">
                            You invited {mediator.invited_email}, but a different email accepted. Check that
                            this is the right person before confirming.
                          </p>
                        )}
                        {isPending && (
                          <p className="text-sm text-gray-600 mt-1">
                            Confirm that these details are theirs. This wallet will be able to decide where
                            disputed escrow goes.
                          </p>
                        )}
                        {isInvited && expires && (
                          <p className={`text-xs mt-1 ${expired ? "text-red-600" : "text-gray-500"}`}>
                            {expired ? "Invitation expired" : "Invitation expires"} {expires.toLocaleDateString()}
                          </p>
                        )}
                      </div>
                    </div>
                    <div className="flex flex-wrap items-center gap-2 md:justify-end flex-shrink-0">
                      <span className={`px-2.5 py-1 rounded-full text-xs font-medium ${badge.className}`}>
                        {expired ? "expired" : badge.label}
                      </span>
                      {isPending && (
                        <button
                          disabled={busy}
                          onClick={() => handleConfirm(mediator)}
                          className={`${actionClass} bg-green-600 text-white hover:bg-green-700`}
                        >
                          Confirm
                        </button>
                      )}
                      {(isInvited || isInactive) && (
                        <button
                          disabled={busy}
                          onClick={() => handleReinvite(mediator)}
                          className={`${actionClass} bg-blue-100 text-blue-700 hover:bg-blue-200`}
                        >
                          New invitation
                        </button>
                      )}
                      {(isInvited || isPending) && (
                        <button
                          disabled={busy}
                          onClick={() => handleRevoke(mediator)}
                          className={`${actionClass} bg-yellow-100 text-yellow-700 hover:bg-yellow-200`}
                        >
                          {isInvited ? "Revoke" : "Reject"}
                        </button>
                      )}
                      {(mediator.status === "active" || (isInactive && mediator.has_login)) && (
                        <button
                          disabled={busy}
                          onClick={() => handleToggleStatus(mediator)}
                          className={`${actionClass} ${
                            isInactive
                              ? "bg-green-100 text-green-700 hover:bg-green-200"
                              : "bg-yellow-100 text-yellow-700 hover:bg-yellow-200"
                          }`}
                        >
                          {isInactive ? "Activate" : "Deactivate"}
                        </button>
                      )}
                      <button
                        disabled={busy}
                        onClick={() => handleDelete(mediator)}
                        className="p-1.5 text-red-500 hover:bg-red-50 rounded-lg transition-colors disabled:opacity-50"
                        title="Delete mediator"
                      >
                        <Trash2 className="h-4 w-4" />
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      </main>
    </div>
  );
};

export default AdminMediators;
