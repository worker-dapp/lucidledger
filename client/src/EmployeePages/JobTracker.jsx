import React, { useEffect, useMemo, useRef, useState } from "react";
import { AlertTriangle, Loader2, XCircle, Zap, ExternalLink, HandCoins } from "lucide-react";
import EmployeeLayout from "../components/EmployeeLayout";
import PageSpinner from "../components/PageSpinner";
import { useEmployee } from "../components/EmployeeContext";
import EmployeeNavbar from "../components/EmployeeNavbar";
import ContractCheck from "../components/ContractCheck";
import PendingNotice from "../components/PendingNotice";
import Footer from "../components/Footer";
import { useNavigate } from "react-router-dom";
import apiService from "../services/api";
import { useAuth } from "../hooks/useAuth";
import { raiseDispute, ContractState } from "../contracts/workContractInteractions";
import { TxSteps, parseAAError } from "../contracts/aaClient";
import { formatDay } from "../utils/dates";
import { isUnfinished, notGenuine } from "../utils/terms";
import { recordWithRetry } from "../utils/record";
import QrClockModal from "./QrClockModal";

const BASESCAN_URL = import.meta.env.VITE_BASESCAN_URL || "https://base-sepolia.blockscout.com";

// What ContractCheck and PendingNotice need from a contract, kept apart from the job's own id.
const checkOf = ({ id, signed_offer_id, terms_check, terms_check_details, offer_withdrawn_at, status, pending_payment_tx, pending_dispute_tx, cancel_tx_hash }) =>
  ({ id, signed_offer_id, terms_check, terms_check_details, offer_withdrawn_at, status, pending_payment_tx, pending_dispute_tx, cancel_tx_hash });

const CLOSED = {
  refunded: { short: "Refunded", long: "Refunded to Employer", style: "bg-orange-100 text-orange-800" },
  terminated: { short: "Terminated", long: "Terminated", style: "bg-red-100 text-red-800" },
  withdrawn: { short: "Offer Withdrawn", long: "Offer Withdrawn", style: "bg-orange-100 text-orange-800" },
};
const RECENT_MS = 14 * 24 * 60 * 60 * 1000;

const TxRow = ({ tx, formatDate, basescanUrl }) => (
  <div className="p-4 hover:bg-gray-50 transition-all">
    <div className="flex items-center justify-between gap-4">
      <div className="flex-1 min-w-0">
        <h3 className="text-sm font-semibold text-[#0D3B66] truncate">
          {tx.deployedContract?.jobPosting?.title || "Contract Payment"}
        </h3>
        <p className="text-xs text-gray-500">
          {tx.deployedContract?.employer?.company_name ||
            tx.deployedContract?.jobPosting?.company_name ||
            "—"}
        </p>
        <p className="text-xs text-gray-400 mt-1">{formatDate(tx.created_at)}</p>
      </div>
      <div className="text-right">
        <p className="text-sm font-bold text-emerald-600">
          +${parseFloat(tx.amount).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
        </p>
        <p className="text-xs text-gray-500">{tx.currency || "USDC"}</p>
        <span
          className={`inline-block mt-1 px-2 py-0.5 rounded-full text-[10px] font-semibold ${
            tx.status === "completed"
              ? "bg-emerald-100 text-emerald-700"
              : "bg-amber-100 text-amber-700"
          }`}
        >
          {tx.status === "completed" ? "Paid" : "Pending"}
        </span>
      </div>
    </div>
    {tx.tx_hash && (
      <a
        href={`${basescanUrl}/tx/${tx.tx_hash}`}
        target="_blank"
        rel="noopener noreferrer"
        className="inline-flex items-center gap-1 mt-2 text-xs text-blue-600 hover:text-blue-800"
      >
        View on-chain
        <ExternalLink className="h-3 w-3" />
      </a>
    )}
  </div>
);

const JobTrackerInner = () => {
  const navigate = useNavigate();
  const { user, smartWalletAddress, smartWalletClient } = useAuth();
  const { employeeData, isLoading: profileLoading } = useEmployee();
  const [openContracts, setOpenContracts] = useState([]);
  const [completedContracts, setCompletedContracts] = useState([]);
  const [closedContracts, setClosedContracts] = useState([]);
  const [disputedContracts, setDisputedContracts] = useState([]);
  const [activeTab, setActiveTab] = useState("earnings");
  const [selectedContract, setSelectedContract] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");

  // Earnings state
  const [earnings, setEarnings] = useState([]);
  const [totalEarnings, setTotalEarnings] = useState(0);
  const [earningsLoading, setEarningsLoading] = useState(true);

  // Earnings filters
  const [dateFrom, setDateFrom] = useState("");
  const [dateTo, setDateTo] = useState("");
  const [groupBy, setGroupBy] = useState("none"); // "none" | "employer" | "month"

  // QR clock modal state
  const [showQrModal, setShowQrModal] = useState(false);

  // Attendance log state
  const [presenceEvents, setPresenceEvents] = useState([]);
  const [presenceEventsLoading, setPresenceEventsLoading] = useState(false);

  // Dispute modal state
  const [showDisputeModal, setShowDisputeModal] = useState(false);
  const [disputeReason, setDisputeReason] = useState("");
  const [disputing, setDisputing] = useState(false);
  const [disputeMessage, setDisputeMessage] = useState("");
  const [txStep, setTxStep] = useState(TxSteps.IDLE);
  const [txMessage, setTxMessage] = useState("");

  const handleTxStatusChange = ({ step, message }) => {
    setTxStep(step);
    setTxMessage(message);
  };


  const fetchContracts = async () => {
    if (!employeeData?.id) {
      setOpenContracts([]);
      setCompletedContracts([]);
      setError("Unable to load contracts. Please refresh the page.");
      setLoading(false);
      return;
    }

    setError("");
    try {
      // Fetch job applications (for signed contracts pending deployment)
      const applicationsResponse = await apiService.getAppliedJobs();
      const applicationsData = applicationsResponse.data || [];

      // Signed contracts waiting for deployment
      const pendingContracts = applicationsData
        .filter(app => app.application_status === "signed")
        .map(app => ({
          ...app.job,
          application_status: app.application_status,
          application_id: app.id,
          offer_accepted_at: app.offer_accepted_at,
          applied_at: app.applied_at,
          source: "application"
        }));

      // Offers the worker signed and the employer then withdrew. Nothing was funded.
      const withdrawnOffers = applicationsData
        .filter(app => app.application_status === "withdrawn")
        .map(app => ({
          ...app.job,
          application_status: "withdrawn",
          application_id: app.id,
          payment_amount: app.contract_snapshot?.salary,
          payment_currency: app.contract_snapshot?.currency,
          contract_snapshot: app.contract_snapshot,
          withdrawal_reason: app.withdrawal_reason,
          closed_at: app.withdrawn_at,
          source: "withdrawn_offer"
        }));

      // Fetch deployed contracts from deployed_contracts table
      const deployedResponse = await apiService.getDeployedContractsByEmployee(employeeData.id);
      const deployedData = deployedResponse.data || [];

      // Active deployed contracts
      const activeContracts = deployedData
        .filter(dc => dc.status === "active")
        .map(dc => ({
          ...dc.jobPosting,
          contract_address: dc.contract_address,
          payment_amount: dc.payment_amount,
          payment_currency: dc.payment_currency,
          deployed_contract_id: dc.id,
          application_status: "deployed",
          deployed_at: dc.deployed_at,
          contract_snapshot: dc.contract_snapshot,
          check: checkOf(dc),
          offer_accepted_at: dc.contract_snapshot?.snapshot_taken_at, // taken when the worker signed
          source: "deployed_contract"
        }));

      // Completed contracts
      const completed = deployedData
        .filter(dc => dc.status === "completed")
        .map(dc => ({
          ...dc.jobPosting,
          contract_address: dc.contract_address,
          payment_amount: dc.payment_amount,
          payment_currency: dc.payment_currency,
          deployed_contract_id: dc.id,
          application_status: "completed",
          deployed_at: dc.deployed_at,
          completed_at: dc.updated_at,
          contract_snapshot: dc.contract_snapshot,
          check: checkOf(dc),
          offer_accepted_at: dc.contract_snapshot?.snapshot_taken_at, // taken when the worker signed
          source: "deployed_contract"
        }));

      // Disputed contracts
      const disputed = deployedData
        .filter(dc => dc.status === "disputed")
        .map(dc => ({
          ...dc.jobPosting,
          contract_address: dc.contract_address,
          payment_amount: dc.payment_amount,
          payment_currency: dc.payment_currency,
          deployed_contract_id: dc.id,
          application_status: "disputed",
          deployed_at: dc.deployed_at,
          dispute_reason: dc.dispute_reason,
          mediator_id: dc.mediator_id,
          mediator: dc.mediator,
          employer_name: dc.employer?.company_name,
          contract_snapshot: dc.contract_snapshot,
          check: checkOf(dc),
          offer_accepted_at: dc.contract_snapshot?.snapshot_taken_at, // taken when the worker signed
          source: "deployed_contract"
        }));

      // Closed contracts (refunded/terminated - no payment received)
      const closed = deployedData
        .filter(dc => dc.status === "refunded" || dc.status === "terminated")
        .map(dc => ({
          ...dc.jobPosting,
          contract_address: dc.contract_address,
          payment_amount: dc.payment_amount,
          payment_currency: dc.payment_currency,
          deployed_contract_id: dc.id,
          application_status: dc.status,
          deployed_at: dc.deployed_at,
          closed_at: dc.updated_at,
          employer_name: dc.employer?.company_name,
          contract_snapshot: dc.contract_snapshot,
          check: checkOf(dc),
          offer_accepted_at: dc.contract_snapshot?.snapshot_taken_at, // taken when the worker signed
          source: "deployed_contract"
        }));

      setOpenContracts([...pendingContracts, ...activeContracts]);
      setCompletedContracts(completed);
      setClosedContracts([...withdrawnOffers, ...closed]);
      setDisputedContracts(disputed);
    } catch (err) {
      console.error("Error fetching contracts:", err);
      setError("Unable to load contracts. Please try again.");
    } finally {
      setLoading(false);
    }
  };

  const fetchEarnings = async () => {
    if (!employeeData?.id) {
      setEarnings([]);
      setTotalEarnings(0);
      setEarningsLoading(false);
      return;
    }

    try {
      const response = await apiService.getPaymentTransactionsByEmployee();
      setEarnings(response.data || []);
      setTotalEarnings(response.totalEarnings || 0);
    } catch (err) {
      console.error("Error fetching earnings:", err);
      // Don't set error state - just show empty earnings
      setEarnings([]);
      setTotalEarnings(0);
    } finally {
      setEarningsLoading(false);
    }
  };

  useEffect(() => {
    if (profileLoading) return; // not yet known: keep the spinners
    fetchContracts();
    fetchEarnings();
    // eslint-disable-next-line react-hooks/exhaustive-deps -- loads on employee change by design; fetch fn identities are stable
  }, [profileLoading, employeeData?.id]);

  // Our record can be behind the blockchain, for example if the employer's browser closed right
  // after paying. Asked once for each unfinished contract while this page is open.
  const caughtUp = useRef(new Set());
  useEffect(() => {
    const ids = [...openContracts, ...disputedContracts]
      .map(({ check }) => check)
      .filter((check) => check && isUnfinished(check) && !caughtUp.current.has(check.id))
      .map(({ id }) => id);
    if (ids.length === 0) return;
    ids.forEach((id) => caughtUp.current.add(id));
    Promise.allSettled(ids.map((id) => apiService.catchUpContract(id))).then((answers) => {
      if (!answers.some(({ value }) => value?.data.result === "updated")) return;
      setSelectedContract(null);
      fetchContracts();
      fetchEarnings();
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps -- follows the lists; fetch fn identities are stable
  }, [openContracts, disputedContracts]);

  // Our factory didn't create this contract, so it can't be trusted to freeze any money. The
  // worker reports it to us instead of raising a dispute on the blockchain.
  const reporting = notGenuine(selectedContract?.check);

  // Handle raising a dispute
  const handleRaiseDispute = async () => {
    const id = selectedContract?.deployed_contract_id;
    if (!id || !disputeReason.trim() || (!reporting && (!smartWalletClient || !smartWalletAddress))) {
      setDisputeMessage("Error: unable to file dispute. Please ensure your wallet is connected.");
      return;
    }

    setDisputing(true);
    setDisputeMessage("");
    setTxStep(TxSteps.IDLE);

    const finish = (message) => {
      setDisputeMessage(message);
      setShowDisputeModal(false);
      setDisputeReason("");
      setSelectedContract(null);
      fetchContracts();
    };

    try {
      if (reporting) {
        await apiService.raiseContractDispute(id, { reason: disputeReason });
        finish("Thank you. Your report has been sent to us. We can't freeze the money in this contract, so please keep your messages and records.");
        return;
      }

      const { txHash } = await raiseDispute({
        user,
        smartWalletClient,
        contractAddress: selectedContract.contract_address,
        reason: disputeReason,
        onStatusChange: handleTxStatusChange,
      });

      // The server reads the dispute from the blockchain itself.
      try {
        const { data } = await recordWithRetry(() => apiService.raiseContractDispute(id, { tx_hash: txHash }));
        finish(data.result === "waiting"
          ? "Your dispute was filed and the money is frozen. We're waiting to confirm it on the blockchain."
          : "Dispute filed successfully (gas-free). Funds are now frozen until a mediator decides how they are split.");
      } catch (recordError) {
        finish(`Error: your dispute was filed and the money is frozen, but it wasn't recorded: ${recordError.message} Contact support with this transaction: ${txHash}`);
      }
    } catch (error) {
      console.error("Error raising dispute:", error);
      setDisputeMessage(`Error: ${parseAAError(error)}`);
    } finally {
      setDisputing(false);
      setTxStep(TxSteps.IDLE);
    }
  };

  useEffect(() => {
    if (activeTab === "open") {
      setSelectedContract(openContracts[0] || null);
    } else if (activeTab === "completed") {
      setSelectedContract(completedContracts[0] || null);
    } else if (activeTab === "closed") {
      setSelectedContract(closedContracts[0] || null);
    }
    // No selection needed for earnings tab
  }, [activeTab, openContracts, completedContracts, closedContracts]);

  // Fetch presence events when selected contract changes (QR/NFC oracle only)
  useEffect(() => {
    const contractId = selectedContract?.deployed_contract_id;
    const oracles = selectedContract?.selected_oracles || "";
    const hasAttendanceOracle = oracles.split(",").map(s => s.trim()).some(o => o === "qr" || o === "nfc");

    if (!contractId || !hasAttendanceOracle) {
      setPresenceEvents([]);
      return;
    }

    setPresenceEventsLoading(true);
    apiService.getPresenceEvents(contractId)
      .then(res => setPresenceEvents(res?.data || []))
      .catch(() => setPresenceEvents([]))
      .finally(() => setPresenceEventsLoading(false));
  }, [selectedContract]);

  // Filtered earnings (apply date range)
  const filteredEarnings = useMemo(() => {
    return earnings.filter((tx) => {
      const txDate = new Date(tx.created_at);
      if (dateFrom && txDate < new Date(dateFrom)) return false;
      if (dateTo && txDate > new Date(dateTo + "T23:59:59")) return false;
      return true;
    });
  }, [earnings, dateFrom, dateTo]);

  const filteredTotal = useMemo(
    () => filteredEarnings.reduce((sum, tx) => sum + parseFloat(tx.amount || 0), 0),
    [filteredEarnings]
  );

  // Grouped earnings
  const groupedEarnings = useMemo(() => {
    if (groupBy === "none") return null;
    const groups = {};
    filteredEarnings.forEach((tx) => {
      let key;
      if (groupBy === "employer") {
        key =
          tx.deployedContract?.employer?.company_name ||
          tx.deployedContract?.jobPosting?.company_name ||
          "Unknown Employer";
      } else {
        const d = new Date(tx.created_at);
        key = d.toLocaleDateString("en-US", { year: "numeric", month: "long" });
      }
      if (!groups[key]) groups[key] = [];
      groups[key].push(tx);
    });
    return Object.entries(groups).map(([label, txs]) => ({
      label,
      txs,
      total: txs.reduce((sum, tx) => sum + parseFloat(tx.amount || 0), 0),
    }));
  }, [filteredEarnings, groupBy]);

  // Both lists load before anything below the welcome box is drawn, or what sits under them would
  // show for a moment and then be pushed down. Later updates happen in place.
  const ready = !loading && !earningsLoading;

  const hasFilters = dateFrom || dateTo || groupBy !== "none";

  const formatDate = (value) => {
    if (!value) return "Not specified";
    const date = new Date(value);
    if (Number.isNaN(date.getTime())) return "Not specified";
    return date.toLocaleDateString("en-US", {
      year: "numeric",
      month: "long",
      day: "numeric"
    });
  };

  return (
    <div className="min-h-screen bg-gray-50">
      <EmployeeNavbar />

      {/* At least a screen tall, so the footer stays out of sight while the lists load. */}
      <main className="min-h-screen pt-32 pb-12">
        {/* Welcome Section */}
        <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8">
          <div className="bg-white rounded-2xl shadow-sm border border-gray-200 p-8 mb-8">
            <h1 className="text-3xl md:text-4xl font-bold text-[#0D3B66] mb-4">
              Welcome to your Work Tracker
            </h1>
            <p className="text-lg text-gray-600 mb-6">
              Keep track of every step — from finding a job to getting paid.
            </p>
            
            <div className="grid md:grid-cols-3 gap-6 mb-8">
              <div className="flex items-start gap-3">
                <HandCoins className="h-6 w-6 text-emerald-600" />
                <div>
                  <h3 className="font-semibold text-[#0D3B66]">Check Your Earnings</h3>
                  <p className="text-sm text-gray-600">See how much you have earned.</p>
                </div>
              </div>
              <div className="flex items-start gap-3">
                <span className="text-2xl">📋</span>
                <div>
                  <h3 className="font-semibold text-[#0D3B66]">Track Your Contracts</h3>
                  <p className="text-sm text-gray-600">View jobs you've applied for, those in progress, and contracts you've completed.</p>
                </div>
              </div>
              <div className="flex items-start gap-3">
                <span className="text-2xl">⭐</span>
                <div>
                  <h3 className="font-semibold text-[#0D3B66]">Build Your Reputation</h3>
                  <p className="text-sm text-gray-600">See your reputation score grow as you complete work — earn trust and better jobs.</p>
                </div>
              </div>
            </div>
            
            <button
              onClick={() => navigate('/job-search')}
              className="bg-[#EE964B] hover:bg-[#d97b33] text-white px-6 py-3 rounded-lg font-semibold transition-all"
            >
              Search for Jobs
            </button>
          </div>
          
          {/* Success/Error Message */}
          {disputeMessage && !showDisputeModal && (
            <div className={`mb-6 rounded-xl p-4 ${
              disputeMessage.startsWith("Error")
                ? "bg-red-50 border border-red-200 text-red-700"
                : "bg-green-50 border border-green-200 text-green-700"
            }`}>
              {disputeMessage}
              <button
                onClick={() => setDisputeMessage("")}
                className="ml-2 text-current opacity-60 hover:opacity-100"
              >
                ✕
              </button>
            </div>
          )}

          {!ready ? <PageSpinner className="py-16" /> : (<>
          {/* There are no notifications yet, so say it where the worker lands. */}
          {closedContracts.some((c) => c.application_status === "withdrawn" && Date.now() - new Date(c.closed_at) < RECENT_MS) && (
            <div className="mb-6 rounded-xl p-4 bg-orange-50 border border-orange-200 text-orange-900 text-sm">
              <strong>An employer withdrew an offer you signed.</strong>{" "}
              <button onClick={() => setActiveTab("closed")} className="font-semibold underline">See why</button>
            </div>
          )}

          {/* Contracts & Earnings Section */}
          <div className="bg-white rounded-2xl shadow-sm border border-gray-200 p-4 md:p-8 mb-8">
            <h2 className="text-2xl font-bold text-[#0D3B66] mb-6">Contracts & Earnings</h2>

            {/* Tabs */}
            {/* Mobile: dropdown */}
            <select
              className="sm:hidden w-full px-3 py-2 mb-6 border border-gray-200 rounded-lg text-sm font-medium text-gray-700 bg-white focus:outline-none focus:ring-2 focus:ring-[#EE964B]"
              value={activeTab}
              onChange={(e) => setActiveTab(e.target.value)}
            >
              <option value="earnings">Earnings</option>
              <option value="open">Open Contracts</option>
              <option value="completed">Completed Contracts</option>
              <option value="closed">Closed Contracts</option>
            </select>

            {/* Desktop: tab buttons */}
            <div className="hidden sm:flex gap-4 mb-6 border-b border-gray-200">
              {[
                { id: "earnings", long: "Earnings" },
                { id: "open", long: "Open Contracts" },
                { id: "completed", long: "Completed Contracts" },
                { id: "closed", long: "Closed Contracts" },
              ].map(({ id, long }) => (
                <button
                  key={id}
                  onClick={() => setActiveTab(id)}
                  className={`px-3 py-2 border-b-2 font-semibold whitespace-nowrap ${
                    activeTab === id
                      ? "border-[#EE964B] text-[#EE964B]"
                      : "border-transparent text-gray-500 hover:text-[#0D3B66]"
                  }`}
                >
                  {long}
                </button>
              ))}
            </div>

            {activeTab === "earnings" ? (
              earnings.length === 0 ? (
                <div className="text-center py-12">
                  <HandCoins className="h-16 w-16 text-emerald-600 mx-auto mb-4" />
                  <h3 className="text-xl font-semibold text-[#0D3B66] mb-2">No earnings yet</h3>
                  <p className="text-gray-600 mb-4">Complete your first contract to see payments here.</p>
                  <button
                    onClick={() => setActiveTab("open")}
                    className="text-[#EE964B] hover:text-[#d97b33] font-semibold"
                  >
                    View Open Contracts →
                  </button>
                </div>
              ) : (
                <div>
                  {/* Filter Bar + Earnings Summary — side by side */}
                  <div className="grid grid-cols-1 md:grid-cols-2 gap-4 mb-6">
                    {/* Filter Bar */}
                    <div className="flex flex-col justify-center gap-3 p-4 bg-gray-50 rounded-xl border border-gray-200">
                      <div className="flex flex-wrap gap-3">
                        <div>
                          <label className="block text-xs font-medium text-gray-500 mb-1">From</label>
                          <input
                            type="date"
                            value={dateFrom}
                            onChange={(e) => setDateFrom(e.target.value)}
                            className="text-sm border border-gray-200 rounded-lg px-3 py-1.5 focus:outline-none focus:ring-2 focus:ring-[#EE964B]"
                          />
                        </div>
                        <div>
                          <label className="block text-xs font-medium text-gray-500 mb-1">To</label>
                          <input
                            type="date"
                            value={dateTo}
                            onChange={(e) => setDateTo(e.target.value)}
                            className="text-sm border border-gray-200 rounded-lg px-3 py-1.5 focus:outline-none focus:ring-2 focus:ring-[#EE964B]"
                          />
                        </div>
                        <div>
                          <label className="block text-xs font-medium text-gray-500 mb-1">Group by</label>
                          <select
                            value={groupBy}
                            onChange={(e) => setGroupBy(e.target.value)}
                            className="text-sm border border-gray-200 rounded-lg px-3 py-1.5 focus:outline-none focus:ring-2 focus:ring-[#EE964B] bg-white"
                          >
                            <option value="none">None</option>
                            <option value="employer">Employer</option>
                            <option value="month">Month</option>
                          </select>
                        </div>
                      </div>
                      {hasFilters && (
                        <button
                          onClick={() => { setDateFrom(""); setDateTo(""); setGroupBy("none"); }}
                          className="text-sm text-gray-500 hover:text-gray-700 underline text-left"
                        >
                          Clear filters
                        </button>
                      )}
                    </div>

                    {/* Earnings Summary */}
                    <div className="bg-gradient-to-r from-emerald-50 to-green-50 border border-emerald-200 rounded-xl p-6 flex items-center justify-between">
                      <div>
                        <p className="text-sm font-medium text-emerald-700 mb-1">
                          {hasFilters ? "Filtered Earnings" : "Total Earnings"}
                        </p>
                        <p className="text-3xl font-bold text-emerald-800">
                          ${filteredTotal.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
                        </p>
                        {hasFilters ? (
                          <p className="text-xs text-emerald-600 mt-1">
                            Lifetime: ${totalEarnings.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })} USDC
                          </p>
                        ) : (
                          <p className="text-xs text-emerald-600 mt-1">USDC</p>
                        )}
                      </div>
                      <HandCoins className="h-12 w-12 text-emerald-600" />
                    </div>
                  </div>

                  {/* Transactions List */}
                  <div className="border border-gray-200 rounded-xl overflow-hidden">
                    <div className="p-4 border-b border-gray-200 bg-gray-50 text-sm text-gray-600">
                      {filteredEarnings.length} of {earnings.length} transaction(s)
                    </div>
                    {filteredEarnings.length === 0 ? (
                      <div className="py-8 text-center text-sm text-gray-400">
                        No transactions match the selected date range.
                      </div>
                    ) : groupedEarnings ? (
                      <div className="divide-y divide-gray-100">
                        {groupedEarnings.map((group) => (
                          <div key={group.label}>
                            <div className="flex items-center justify-between px-4 py-2 bg-gray-100">
                              <span className="text-xs font-semibold text-gray-600 uppercase tracking-wide">
                                {group.label}
                              </span>
                              <span className="text-xs font-bold text-emerald-700">
                                +${group.total.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
                              </span>
                            </div>
                            <div className="divide-y divide-gray-100">
                              {group.txs.map((tx) => (
                                <TxRow key={tx.id} tx={tx} formatDate={formatDate} basescanUrl={BASESCAN_URL} />
                              ))}
                            </div>
                          </div>
                        ))}
                      </div>
                    ) : (
                      <div className="max-h-[400px] overflow-y-auto divide-y divide-gray-100">
                        {filteredEarnings.map((tx) => (
                          <TxRow key={tx.id} tx={tx} formatDate={formatDate} basescanUrl={BASESCAN_URL} />
                        ))}
                      </div>
                    )}
                  </div>
                </div>
              )
            ) : error ? (
              <div className="text-center py-12 text-red-600">{error}</div>
            ) : activeTab === "open" && openContracts.length === 0 ? (
              <div className="text-center py-12">
                <div className="text-6xl mb-4">📄</div>
                <h3 className="text-xl font-semibold text-[#0D3B66] mb-2">No active contracts yet</h3>
                <p className="text-gray-600 mb-4">Once you sign a contract, it will appear here.</p>
                <button
                  onClick={() => navigate('/job-search')}
                  className="text-[#EE964B] hover:text-[#d97b33] font-semibold"
                >
                  Job search →
                </button>
              </div>
            ) : activeTab === "completed" && completedContracts.length === 0 ? (
              <div className="text-center py-12">
                <div className="text-6xl mb-4">✅</div>
                <h3 className="text-xl font-semibold text-[#0D3B66] mb-2">No completed contracts yet</h3>
                <p className="text-gray-600">When contracts finish, they will show up here.</p>
              </div>
            ) : activeTab === "closed" && closedContracts.length === 0 ? (
              <div className="text-center py-12">
                <div className="text-6xl mb-4">📁</div>
                <h3 className="text-xl font-semibold text-[#0D3B66] mb-2">No closed contracts</h3>
                <p className="text-gray-600">Contracts that were cancelled or resolved against you will appear here.</p>
              </div>
            ) : activeTab === "closed" ? (
              <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
                <div className="lg:col-span-4 border border-gray-200 rounded-xl overflow-hidden">
                  <div className="p-4 border-b border-gray-200 bg-gray-50 text-sm text-gray-600">
                    {closedContracts.length} closed contract(s)
                  </div>
                  <div className="max-h-[520px] overflow-y-auto divide-y divide-gray-100">
                    {closedContracts.map(contract => (
                      <button
                        key={contract.deployed_contract_id || `offer-${contract.application_id}`}
                        onClick={() => setSelectedContract(contract)}
                        className={`w-full text-left p-4 hover:bg-gray-50 transition-all ${
                          selectedContract?.deployed_contract_id === contract.deployed_contract_id &&
                          selectedContract?.application_id === contract.application_id
                            ? "bg-[#FFF9F2]" : "bg-white"
                        }`}
                      >
                        <div className="flex items-center justify-between gap-3">
                          <div>
                            <h3 className="text-sm font-semibold text-[#0D3B66]">{contract.title}</h3>
                            <p className="text-xs text-gray-500">{contract.company_name || contract.employer_name}</p>
                          </div>
                          <span className={`px-2 py-1 rounded-full text-[10px] font-semibold ${CLOSED[contract.application_status].style}`}>
                            {CLOSED[contract.application_status].short}
                          </span>
                        </div>
                        <div className="mt-2 text-xs text-gray-400">
                          Closed: {formatDate(contract.closed_at)}
                        </div>
                      </button>
                    ))}
                  </div>
                </div>

                <div className="lg:col-span-8 border border-gray-200 rounded-xl p-6 bg-white">
                  {selectedContract ? (
                    <div className="space-y-5">
                      <div className="border-b border-gray-200 pb-4">
                        <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
                          <div>
                            <h3 className="text-xl font-bold text-[#0D3B66]">{selectedContract.title}</h3>
                            <p className="text-sm text-gray-500">{selectedContract.company_name || selectedContract.employer_name}</p>
                          </div>
                          <span className={`px-3 py-1 rounded-full text-xs font-semibold ${CLOSED[selectedContract.application_status]?.style || ""}`}>
                            {CLOSED[selectedContract.application_status]?.long}
                          </span>
                        </div>
                      </div>

                      {/* No Payment Notice */}
                      <div className="bg-orange-50 border border-orange-200 rounded-lg p-4">
                        {selectedContract.application_status === "withdrawn" ? (
                          <div className="text-sm text-orange-800 space-y-2 break-words">
                            <p>
                              <strong>The employer withdrew this offer after you signed it.</strong> No contract was
                              funded, so there is no job to start.
                            </p>
                            <p><strong>Their reason:</strong> {selectedContract.withdrawal_reason}</p>
                            {selectedContract.status === "active" && (
                              <p>This job is still open, so you can apply again from Job Search.</p>
                            )}
                          </div>
                        ) : selectedContract.check?.cancel_tx_hash ? (
                          <p className="text-sm text-orange-800">
                            <strong>Your employer cancelled this contract and took the money back.</strong> You did not
                            cause this. If you did any work, contact us and keep your records.
                          </p>
                        ) : (
                          <p className="text-sm text-orange-800">
                            <strong>No payment received.</strong> This contract was {selectedContract.application_status === "refunded" ? "refunded to the employer" : "terminated"} and no funds were released to you.
                          </p>
                        )}
                      </div>

                      {selectedContract.check && (
                        <ContractCheck key={selectedContract.check.id} contract={selectedContract.check} viewer="worker" />
                      )}

                      <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                        <div className="bg-gray-50 p-4 rounded-lg">
                          <p className="text-xs font-semibold text-gray-500 mb-1">Original Amount</p>
                          <p className="text-sm text-gray-700 line-through">
                            {selectedContract.payment_currency || "USDC"} {selectedContract.payment_amount}
                          </p>
                        </div>
                        <div className="bg-gray-50 p-4 rounded-lg">
                          <p className="text-xs font-semibold text-gray-500 mb-1">
                            {selectedContract.application_status === "withdrawn" ? "Withdrawn On" : "Closed Date"}
                          </p>
                          <p className="text-sm text-gray-700">{formatDate(selectedContract.closed_at)}</p>
                        </div>
                      </div>

                      {selectedContract.description && (
                        <div>
                          <h4 className="text-sm font-semibold text-[#0D3B66] mb-2">Contract Summary</h4>
                          <p className="text-sm text-gray-600">{selectedContract.description}</p>
                        </div>
                      )}

                      {/* Terms at Signing — immutable snapshot */}
                      {["deployed_contract", "withdrawn_offer"].includes(selectedContract.source) && (
                        <div className="border border-gray-200 rounded-lg overflow-hidden">
                          <div className="bg-gray-100 px-4 py-2 flex items-center justify-between">
                            <h4 className="text-xs font-semibold text-gray-600 uppercase tracking-wide">Terms at Signing</h4>
                            {selectedContract.contract_snapshot ? (
                              <span className="text-xs text-emerald-600 font-medium">Verified snapshot</span>
                            ) : (
                              <span className="text-xs text-amber-600 font-medium">Live posting data</span>
                            )}
                          </div>
                          {selectedContract.contract_snapshot ? (
                            <div className="p-4 space-y-3">
                              {selectedContract.contract_snapshot.responsibilities && (
                                <div>
                                  <p className="text-xs font-semibold text-gray-500 mb-1">Responsibilities</p>
                                  <p className="text-sm text-gray-700 whitespace-pre-line">{selectedContract.contract_snapshot.responsibilities}</p>
                                </div>
                              )}
                              {selectedContract.contract_snapshot.employee_benefits && (
                                <div>
                                  <p className="text-xs font-semibold text-gray-500 mb-1">Benefits</p>
                                  <p className="text-sm text-gray-700 whitespace-pre-line">{selectedContract.contract_snapshot.employee_benefits}</p>
                                </div>
                              )}
                              {selectedContract.contract_snapshot.additional_compensation && (
                                <div>
                                  <p className="text-xs font-semibold text-gray-500 mb-1">Additional Compensation</p>
                                  <p className="text-sm text-gray-700">{selectedContract.contract_snapshot.additional_compensation}</p>
                                </div>
                              )}
                              {selectedContract.contract_snapshot.application_deadline && (
                                <div>
                                  <p className="text-xs font-semibold text-gray-500 mb-1">Application Deadline (at signing)</p>
                                  <p className="text-sm text-gray-700">{formatDay(selectedContract.contract_snapshot.application_deadline, { year: "numeric", month: "long", day: "numeric" })}</p>
                                </div>
                              )}
                              <p className="text-xs text-gray-400 pt-1">
                                Snapshot recorded {formatDate(selectedContract.contract_snapshot.snapshot_taken_at)}
                              </p>
                            </div>
                          ) : (
                            <div className="p-4">
                              {selectedContract.responsibilities && (
                                <div className="mb-3">
                                  <p className="text-xs font-semibold text-gray-500 mb-1">Responsibilities</p>
                                  <p className="text-sm text-gray-700 whitespace-pre-line">{selectedContract.responsibilities}</p>
                                </div>
                              )}
                              {selectedContract.employee_benefits && (
                                <div className="mb-3">
                                  <p className="text-xs font-semibold text-gray-500 mb-1">Benefits</p>
                                  <p className="text-sm text-gray-700 whitespace-pre-line">{selectedContract.employee_benefits}</p>
                                </div>
                              )}
                              <p className="text-xs text-amber-600">
                                No snapshot recorded for this contract — showing current job posting data, which may have changed since signing.
                              </p>
                            </div>
                          )}
                        </div>
                      )}
                    </div>
                  ) : (
                    <div className="text-center py-12 text-gray-500">
                      Select a contract to view details.
                    </div>
                  )}
                </div>
              </div>
            ) : (
              <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
                <div className="lg:col-span-4 border border-gray-200 rounded-xl overflow-hidden">
                  <div className="p-4 border-b border-gray-200 bg-gray-50 text-sm text-gray-600">
                    {activeTab === "open" ? `${openContracts.length} open contract(s)` : `${completedContracts.length} completed contract(s)`}
                  </div>
                  <div className="max-h-[520px] overflow-y-auto divide-y divide-gray-100">
                    {(activeTab === "open" ? openContracts : completedContracts).map(contract => (
                      <button
                        key={contract.deployed_contract_id || contract.application_id}
                        onClick={() => setSelectedContract(contract)}
                        className={`w-full text-left p-4 hover:bg-gray-50 transition-all ${
                          (selectedContract?.deployed_contract_id === contract.deployed_contract_id && contract.deployed_contract_id) ||
                          (selectedContract?.application_id === contract.application_id && contract.application_id)
                            ? "bg-[#FFF9F2]" : "bg-white"
                        }`}
                      >
                        <div className="flex items-center justify-between gap-3">
                          <div>
                            <h3 className="text-sm font-semibold text-[#0D3B66]">{contract.title}</h3>
                            <p className="text-xs text-gray-500">{contract.company_name}</p>
                          </div>
                          {activeTab === "open" ? (
                            contract.application_status === "signed" ? (
                              <span className="px-2 py-1 rounded-full text-[10px] font-semibold bg-amber-100 text-amber-800">
                                Pending
                              </span>
                            ) : (
                              <span className="px-2 py-1 rounded-full text-[10px] font-semibold bg-emerald-100 text-emerald-800">
                                Active
                              </span>
                            )
                          ) : (
                            <span className="px-2 py-1 rounded-full text-[10px] font-semibold bg-blue-100 text-blue-800">
                              Paid
                            </span>
                          )}
                        </div>
                        <div className="mt-2 text-xs text-gray-400">
                          Signed: {formatDate(contract.offer_accepted_at || contract.applied_at)}
                        </div>
                      </button>
                    ))}
                  </div>
                </div>

                <div className="lg:col-span-8 border border-gray-200 rounded-xl p-6 bg-white">
                  {selectedContract ? (
                    <div className="space-y-5">
                      <div className="border-b border-gray-200 pb-4">
                        <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
                          <div>
                            <h3 className="text-xl font-bold text-[#0D3B66]">{selectedContract.title}</h3>
                            <p className="text-sm text-gray-500">{selectedContract.company_name}</p>
                          </div>
                          {activeTab === "open" ? (
                            selectedContract.application_status === "signed" ? (
                              <span className="px-3 py-1 rounded-full text-xs font-semibold bg-amber-100 text-amber-800">
                                Pending Deployment
                              </span>
                            ) : (
                              <span className="px-3 py-1 rounded-full text-xs font-semibold bg-emerald-100 text-emerald-800">
                                Active Contract
                              </span>
                            )
                          ) : (
                            <span className="px-3 py-1 rounded-full text-xs font-semibold bg-blue-100 text-blue-800">
                              Completed & Paid
                            </span>
                          )}
                        </div>
                      </div>

                      {selectedContract.check && (
                        <ContractCheck key={selectedContract.check.id} contract={selectedContract.check} viewer="worker" />
                      )}
                      {selectedContract.application_status === "deployed" && (
                        <PendingNotice
                          key={`pending-${selectedContract.check.id}`}
                          contract={selectedContract.check}
                          viewer="worker"
                          onChecked={(message) => { alert(message); fetchContracts(); fetchEarnings(); }}
                        />
                      )}

                      <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                        <div className="bg-gray-50 p-4 rounded-lg">
                          <p className="text-xs font-semibold text-gray-500 mb-1">Location</p>
                          <p className="text-sm text-gray-700">{selectedContract.location || "Not specified"}</p>
                        </div>
                        <div className="bg-gray-50 p-4 rounded-lg">
                          <p className="text-xs font-semibold text-gray-500 mb-1">Compensation</p>
                          <p className="text-sm text-gray-700">
                            {selectedContract.payment_currency || selectedContract.currency || "USDC"} {selectedContract.payment_amount || selectedContract.salary}/{selectedContract.pay_frequency}
                          </p>
                        </div>
                        <div className="bg-gray-50 p-4 rounded-lg">
                          <p className="text-xs font-semibold text-gray-500 mb-1">{activeTab === "completed" ? "Completed" : "Signed"}</p>
                          <p className="text-sm text-gray-700">
                            {formatDate(activeTab === "completed" ? selectedContract.completed_at : (selectedContract.offer_accepted_at || selectedContract.deployed_at || selectedContract.applied_at))}
                          </p>
                        </div>
                        <div className="bg-gray-50 p-4 rounded-lg">
                          <p className="text-xs font-semibold text-gray-500 mb-1">Type</p>
                          <p className="text-sm text-gray-700">{selectedContract.job_type || "Not specified"}</p>
                        </div>
                      </div>

                      {selectedContract.description && (
                        <div>
                          <h4 className="text-sm font-semibold text-[#0D3B66] mb-2">Contract Summary</h4>
                          <p className="text-sm text-gray-600">{selectedContract.description}</p>
                        </div>
                      )}

                      {/* Terms at Signing — immutable snapshot */}
                      {selectedContract.source === "deployed_contract" && (
                        <div className="border border-gray-200 rounded-lg overflow-hidden">
                          <div className="bg-gray-100 px-4 py-2 flex items-center justify-between">
                            <h4 className="text-xs font-semibold text-gray-600 uppercase tracking-wide">Terms at Signing</h4>
                            {selectedContract.contract_snapshot ? (
                              <span className="text-xs text-emerald-600 font-medium">Verified snapshot</span>
                            ) : (
                              <span className="text-xs text-amber-600 font-medium">Live posting data</span>
                            )}
                          </div>
                          {selectedContract.contract_snapshot ? (
                            <div className="p-4 space-y-3">
                              {selectedContract.contract_snapshot.responsibilities && (
                                <div>
                                  <p className="text-xs font-semibold text-gray-500 mb-1">Responsibilities</p>
                                  <p className="text-sm text-gray-700 whitespace-pre-line">{selectedContract.contract_snapshot.responsibilities}</p>
                                </div>
                              )}
                              {selectedContract.contract_snapshot.employee_benefits && (
                                <div>
                                  <p className="text-xs font-semibold text-gray-500 mb-1">Benefits</p>
                                  <p className="text-sm text-gray-700 whitespace-pre-line">{selectedContract.contract_snapshot.employee_benefits}</p>
                                </div>
                              )}
                              {selectedContract.contract_snapshot.additional_compensation && (
                                <div>
                                  <p className="text-xs font-semibold text-gray-500 mb-1">Additional Compensation</p>
                                  <p className="text-sm text-gray-700">{selectedContract.contract_snapshot.additional_compensation}</p>
                                </div>
                              )}
                              {selectedContract.contract_snapshot.application_deadline && (
                                <div>
                                  <p className="text-xs font-semibold text-gray-500 mb-1">Application Deadline (at signing)</p>
                                  <p className="text-sm text-gray-700">{formatDay(selectedContract.contract_snapshot.application_deadline, { year: "numeric", month: "long", day: "numeric" })}</p>
                                </div>
                              )}
                              <p className="text-xs text-gray-400 pt-1">
                                Snapshot recorded {formatDate(selectedContract.contract_snapshot.snapshot_taken_at)}
                              </p>
                            </div>
                          ) : (
                            <div className="p-4">
                              {selectedContract.responsibilities && (
                                <div className="mb-3">
                                  <p className="text-xs font-semibold text-gray-500 mb-1">Responsibilities</p>
                                  <p className="text-sm text-gray-700 whitespace-pre-line">{selectedContract.responsibilities}</p>
                                </div>
                              )}
                              {selectedContract.employee_benefits && (
                                <div className="mb-3">
                                  <p className="text-xs font-semibold text-gray-500 mb-1">Benefits</p>
                                  <p className="text-sm text-gray-700 whitespace-pre-line">{selectedContract.employee_benefits}</p>
                                </div>
                              )}
                              <p className="text-xs text-amber-600">
                                No snapshot recorded for this contract — showing current job posting data, which may have changed since signing.
                              </p>
                            </div>
                          )}
                        </div>
                      )}

                      {/* Attendance Log — shown for QR/NFC oracle contracts */}
                      {(() => {
                        const oracles = selectedContract.selected_oracles || "";
                        const hasAttendanceOracle = oracles.split(",").map(s => s.trim()).some(o => o === "qr" || o === "nfc");
                        if (!hasAttendanceOracle) return null;
                        return (
                          <div className="border border-gray-200 rounded-lg overflow-hidden">
                            <div className="bg-gray-50 px-4 py-2 flex items-center justify-between border-b border-gray-200">
                              <h4 className="text-xs font-semibold text-gray-600 uppercase tracking-wide">Attendance Log</h4>
                              {presenceEventsLoading && (
                                <span className="text-xs text-gray-400">Loading…</span>
                              )}
                            </div>
                            {!presenceEventsLoading && presenceEvents.length === 0 ? (
                              <p className="text-sm text-gray-400 text-center py-6">No clock-in/out events yet.</p>
                            ) : (
                              <div className="divide-y divide-gray-100 max-h-64 overflow-y-auto">
                                {presenceEvents.map((evt) => (
                                  <div key={evt.id} className="px-4 py-3 flex items-start justify-between gap-3">
                                    <div className="flex items-center gap-2 min-w-0">
                                      <span className={`inline-flex items-center px-2 py-0.5 rounded-full text-xs font-semibold ${evt.event_type === "clock_in" ? "bg-green-100 text-green-700" : "bg-amber-100 text-amber-700"}`}>
                                        {evt.event_type === "clock_in" ? "In" : "Out"}
                                      </span>
                                      {evt.kiosk_device?.site_name && (
                                        <span className="text-xs text-gray-500 truncate">{evt.kiosk_device.site_name}</span>
                                      )}
                                    </div>
                                    <div className="text-right shrink-0">
                                      <p className="text-xs font-medium text-gray-700">
                                        {new Date(evt.server_timestamp).toLocaleString([], { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" })}
                                      </p>
                                      {evt.latitude && evt.longitude && (
                                        <p className="text-xs text-gray-400">
                                          {Number(evt.latitude).toFixed(4)}, {Number(evt.longitude).toFixed(4)}
                                        </p>
                                      )}
                                    </div>
                                  </div>
                                ))}
                              </div>
                            )}
                          </div>
                        );
                      })()}

                      {/* Action buttons for deployed contracts */}
                      {activeTab === "open" && selectedContract.application_status === "deployed" && selectedContract.contract_address && (
                        <div className="pt-4 border-t border-gray-200 flex flex-col gap-2">
                          {/* QR Clock In/Out — shown when contract uses the QR oracle */}
                          {selectedContract.selected_oracles?.split(",").map(s => s.trim()).includes("qr") && (
                            <button
                              onClick={() => setShowQrModal(true)}
                              className="w-full py-3 px-4 rounded-lg font-semibold text-sm bg-[#0D3B66] text-white hover:bg-[#0a2f52] flex items-center justify-center gap-2"
                            >
                              <Zap className="h-4 w-4" />
                              Clock In / Out
                            </button>
                          )}
                          <button
                            onClick={() => {
                              setDisputeMessage("");
                              setShowDisputeModal(true);
                            }}
                            disabled={!reporting && (!smartWalletClient || !smartWalletAddress || !!selectedContract.check?.pending_dispute_tx)}
                            className="w-full py-3 px-4 rounded-lg font-semibold text-sm bg-yellow-100 text-yellow-800 hover:bg-yellow-200 disabled:opacity-50 disabled:cursor-not-allowed flex items-center justify-center gap-2"
                          >
                            <AlertTriangle className="h-4 w-4" />
                            {reporting ? "Report this contract" : "Raise Dispute"}
                          </button>
                        </div>
                      )}
                      {activeTab === "open" && selectedContract.application_status === "signed" && (
                        <div className="pt-4 border-t border-gray-200">
                          <p className="text-sm text-gray-500 text-center">
                            Waiting for employer to deploy contract on-chain
                          </p>
                        </div>
                      )}
                    </div>
                  ) : (
                    <div className="text-center py-12 text-gray-500">
                      Select a contract to view details.
                    </div>
                  )}
                </div>
              </div>
            )}
          </div>
          
          {/* Reputation Section */}
          <div className="grid md:grid-cols-2 gap-8">
            <div className="bg-white rounded-2xl shadow-sm border border-gray-200 p-8">
              <h2 className="text-2xl font-bold text-[#0D3B66] mb-4">Reputation</h2>
              <div className="text-center py-8">
                <div className="text-6xl mb-4">🏆</div>
                <p className="text-gray-500">Coming Soon</p>
                <p className="text-sm text-gray-400 mt-2">Your reputation score will be displayed here</p>
              </div>
            </div>
            
            {/* Disputes Section */}
            <div className="bg-white rounded-2xl shadow-sm border border-gray-200 p-8">
              <h2 className="text-2xl font-bold text-[#0D3B66] mb-4">Disputes</h2>
              {disputedContracts.length === 0 ? (
                <div className="text-center py-8">
                  <div className="text-6xl mb-4">⚖️</div>
                  <p className="text-gray-500">No active disputes</p>
                  <p className="text-sm text-gray-400 mt-2">Any ongoing disputes will appear here</p>
                </div>
              ) : (
                <div className="space-y-3">
                  {disputedContracts.map((contract) => (
                    <div key={contract.deployed_contract_id} className="p-4 border border-yellow-200 bg-yellow-50 rounded-xl">
                      <div className="flex items-start justify-between gap-2">
                        <div>
                          <h3 className="text-sm font-semibold text-[#0D3B66]">{contract.title}</h3>
                          <p className="text-xs text-gray-500 mt-0.5">{contract.employer_name || contract.company_name}</p>
                        </div>
                        <span className={`px-2 py-1 rounded-full text-[10px] font-semibold ${
                          contract.mediator_id ? "bg-blue-100 text-blue-700" : "bg-yellow-100 text-yellow-800"
                        }`}>
                          {notGenuine(contract.check) ? "Reported to Us" : contract.mediator_id ? "Mediator Assigned" : "Awaiting Mediator"}
                        </span>
                      </div>
                      <div className="mt-2 text-xs text-gray-600">
                        <span>Escrow: {contract.payment_currency || "USDC"} {contract.payment_amount}</span>
                      </div>
                      <div className="mt-2">
                        <ContractCheck contract={contract.check} viewer="worker" />
                      </div>
                      <div className="mt-2">
                        <PendingNotice
                          contract={contract.check}
                          viewer="worker"
                          onChecked={(message) => { alert(message); fetchContracts(); fetchEarnings(); }}
                        />
                      </div>
                      {contract.dispute_reason && (
                        <p className="mt-2 text-xs text-yellow-800 bg-yellow-100 p-2 rounded">
                          {contract.dispute_reason}
                        </p>
                      )}
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>
          </>)}
        </div>
      </main>

      {/* Dispute Modal */}
      {showDisputeModal && (
        <div className="fixed inset-0 bg-black/40 z-50 flex items-center justify-center p-4">
          <div className="bg-white rounded-xl shadow-lg max-w-md w-full p-6">
            <div className="flex items-center justify-between mb-4">
              <h3 className="text-lg font-semibold text-[#0D3B66]">{reporting ? "Report this contract" : "Raise Dispute"}</h3>
              <button
                onClick={() => setShowDisputeModal(false)}
                className="text-gray-400 hover:text-gray-600"
              >
                <XCircle className="h-5 w-5" />
              </button>
            </div>

            {/* Gas Sponsorship Notice */}
            {!reporting && (
              <div className="flex items-center gap-2 p-2 bg-green-50 rounded-lg border border-green-100 mb-4">
                <Zap className="h-4 w-4 text-green-600" />
                <span className="text-xs text-green-700">Gas fees sponsored — No ETH required</span>
              </div>
            )}

            <div className="mb-4">
              <p className="text-sm text-gray-600 mb-3">
                {reporting
                  ? "This contract does not appear to have been created through Lucid Ledger, so we can't freeze the money in it. Tell us what happened, and we will look into it."
                  : "Raising a dispute will freeze the escrowed funds until a neutral mediator decides how they are split. Their decision is final."}
                {" "}Please describe the problem clearly.
              </p>
              <label className="block text-sm font-medium text-gray-700 mb-1">
                {reporting ? "What happened? *" : "Reason for dispute *"}
              </label>
              <textarea
                value={disputeReason}
                onChange={(e) => setDisputeReason(e.target.value)}
                placeholder="Describe the issue (e.g., work completed but payment not approved, unsafe conditions, contract terms not honored...)"
                className="w-full rounded-lg border border-gray-200 p-3 text-sm focus:outline-none focus:ring-2 focus:ring-yellow-500"
                rows={4}
              />
            </div>

            {/* Transaction Status */}
            {txStep !== TxSteps.IDLE && disputing && (
              <div className="p-2 bg-blue-50 rounded-lg border border-blue-100 text-xs text-blue-700 mb-3">
                {txMessage || "Processing..."}
              </div>
            )}

            {disputeMessage && (
              <div className={`p-3 rounded-lg text-sm mb-4 ${
                disputeMessage.startsWith("Error")
                  ? "bg-red-50 border border-red-200 text-red-700"
                  : "bg-green-50 border border-green-200 text-green-700"
              }`}>
                {disputeMessage}
              </div>
            )}

            <div className="flex gap-3">
              <button
                onClick={() => setShowDisputeModal(false)}
                className="flex-1 px-4 py-2 border border-gray-200 rounded-lg text-sm font-medium text-gray-600 hover:bg-gray-50"
              >
                Cancel
              </button>
              <button
                onClick={handleRaiseDispute}
                disabled={!disputeReason.trim() || disputing}
                className="flex-1 bg-yellow-500 text-white px-4 py-2 rounded-lg text-sm font-semibold hover:bg-yellow-600 transition-colors disabled:opacity-50 disabled:cursor-not-allowed flex items-center justify-center gap-2"
              >
                {disputing ? (
                  <>
                    <Loader2 className="h-4 w-4 animate-spin" />
                    {txStep === TxSteps.SIGNING_USEROP ? "Sign in wallet..." : "Submitting..."}
                  </>
                ) : (
                  reporting ? "Send Report" : "Submit Dispute"
                )}
              </button>
            </div>
          </div>
        </div>
      )}
      
      {/* QR Clock In/Out modal */}
      {showQrModal && selectedContract && (
        <QrClockModal
          contract={selectedContract}
          onClose={() => setShowQrModal(false)}
        />
      )}

      <Footer />
    </div>
  );
};

export { JobTrackerInner as default };
