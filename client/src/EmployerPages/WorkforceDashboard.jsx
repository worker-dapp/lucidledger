import React, { useEffect, useMemo, useRef, useState } from "react";
import {
  CheckCircle,
  Clock,
  Search,
  Users,
  AlertTriangle,
  ExternalLink,
  Loader2,
  XCircle,
  Zap,
  PlusCircle,
} from "lucide-react";
import { useEmployer } from "../components/EmployerContext";
import apiService from "../services/api";
import ContractCheck from "../components/ContractCheck";
import PendingNotice from "../components/PendingNotice";
import PageSpinner from "../components/PageSpinner";
import {
  getContractState,
  approveAndPay,
  raiseDispute,
  topUpEscrow,
  checkPermissions,
  ContractState,
  StateNames,
} from "../contracts/workContractInteractions";
import { TxSteps, parseAAError } from "../contracts/aaClient";
import { useAuth } from "../hooks/useAuth";
import { recordWithRetry } from "../utils/record";
import { isUnfinished } from "../utils/terms";

const BASESCAN_URL = import.meta.env.VITE_BASESCAN_URL || "https://base-sepolia.blockscout.com";

const statusStyles = {
  active: "bg-green-100 text-green-700",
  completed: "bg-gray-100 text-gray-700",
  disputed: "bg-yellow-100 text-yellow-800",
  terminated: "bg-red-100 text-red-700",
  refunded: "bg-orange-100 text-orange-800",
};

const WorkforceDashboard = () => {
  const { user, smartWalletClient, smartWalletAddress } = useAuth();
  const { employerId } = useEmployer();
  const [contracts, setContracts] = useState([]);
  const [statusFilter, setStatusFilter] = useState("all");
  // The filter the contracts on screen were loaded for. While it differs from the chosen one, the
  // table shows a spinner; reloading after an action leaves it in place.
  const [loadedFilter, setLoadedFilter] = useState(null);
  const listLoading = loadedFilter !== statusFilter;
  const latestFetch = useRef(0);
  // Reload with whatever filter is chosen by then, which may have changed during a slow action.
  const [reloads, setReloads] = useState(0);
  const reload = () => setReloads((n) => n + 1);
  const [searchTerm, setSearchTerm] = useState("");
  const [selectedContract, setSelectedContract] = useState(null);
  const [oracleVerifications, setOracleVerifications] = useState([]);
  const [paymentTransactions, setPaymentTransactions] = useState([]);
  const [detailLoading, setDetailLoading] = useState(false);
  const [actionMessage, setActionMessage] = useState("");
  const [errorMessage, setErrorMessage] = useState("");

  // Blockchain state
  const [blockchainState, setBlockchainState] = useState(null);
  const [blockchainLoading, setBlockchainLoading] = useState(false);
  const [permissions, setPermissions] = useState(null);

  // Attendance log
  const [presenceEvents, setPresenceEvents] = useState([]);
  const [presenceEventsLoading, setPresenceEventsLoading] = useState(false);


  // Action states
  const [approving, setApproving] = useState(false);
  const [disputing, setDisputing] = useState(false);
  const [showDisputeModal, setShowDisputeModal] = useState(false);
  const [disputeReason, setDisputeReason] = useState("");
  const [toppingUp, setToppingUp] = useState(false);
  const [showTopUpModal, setShowTopUpModal] = useState(false);
  const [topUpAmount, setTopUpAmount] = useState("");
  const [txStep, setTxStep] = useState(TxSteps.IDLE);
  const [txMessage, setTxMessage] = useState("");

  const handleTxStatusChange = ({ step, message }) => {
    setTxStep(step);
    setTxMessage(message);
  };


  const fetchContracts = async () => {
    if (!employerId) {
      return;
    }

    const fetchId = ++latestFetch.current;
    setErrorMessage("");

    try {
      const response = await apiService.getDeployedContracts(employerId, statusFilter);
      const data = response?.data || [];
      if (fetchId !== latestFetch.current) return; // another filter was chosen since
      setContracts(data);
      setSelectedContract((current) => current || data[0] || null);
    } catch (error) {
      if (fetchId !== latestFetch.current) return;
      if (listLoading) setContracts([]); // they belong to the previous filter
      setErrorMessage(error.message || "Failed to load contracts");
    }
    setLoadedFilter(statusFilter);
  };

  useEffect(() => {
    fetchContracts();
    // eslint-disable-next-line react-hooks/exhaustive-deps -- refetches on employer/status change by design; fetchContracts identity is stable
  }, [employerId, statusFilter, reloads]);

  useEffect(() => {
    const fetchDetails = async () => {
      if (!selectedContract?.id) {
        setOracleVerifications([]);
        setPaymentTransactions([]);
        return;
      }

      setDetailLoading(true);
      setActionMessage("");
      try {
        const [oracleResponse, paymentResponse] = await Promise.all([
          apiService.getLatestOracleVerifications(selectedContract.id),
          apiService.getPaymentTransactions(selectedContract.id),
        ]);
        setOracleVerifications(oracleResponse?.data || []);
        setPaymentTransactions(paymentResponse?.data || []);
      } catch (error) {
        setActionMessage(error.message || "Unable to load contract details");
      } finally {
        setDetailLoading(false);
      }
    };

    fetchDetails();
  }, [selectedContract?.id]);

  // Our record can be behind the blockchain, for example if a browser closed right after paying.
  useEffect(() => {
    if (!selectedContract || !isUnfinished(selectedContract)) return undefined;
    let left = false;
    const { id } = selectedContract;
    apiService.catchUpContract(id).then(async ({ data }) => {
      if (data.result !== "updated") return;
      reload();
      if (left) return;
      showResult(data);
      setActionMessage(`Our record of this contract was out of date, so we updated it from the blockchain. It is now ${data.contract.status}.`);
      const payments = await apiService.getPaymentTransactions(id);
      if (!left) setPaymentTransactions(payments?.data || []);
    }).catch((error) => console.error("Couldn't check for missed changes:", error));
    return () => { left = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- once each time a contract is opened
  }, [selectedContract?.id]);

  // Fetch blockchain state when contract is selected
  useEffect(() => {
    const fetchBlockchainState = async () => {
      if (!selectedContract?.contract_address || !smartWalletAddress) {
        setBlockchainState(null);
        setPermissions(null);
        return;
      }

      // Skip if it's a mock address (starts with 0x00...)
      if (selectedContract.contract_address.startsWith("0x00")) {
        setBlockchainState(null);
        setPermissions(null);
        return;
      }

      setBlockchainLoading(true);
      try {
        const [state, perms] = await Promise.all([
          getContractState(selectedContract.contract_address),
          checkPermissions(selectedContract.contract_address, smartWalletAddress),
        ]);
        setBlockchainState(state);
        setPermissions(perms);
      } catch (error) {
        console.error("Error fetching blockchain state:", error);
        setBlockchainState(null);
        setPermissions(null);
      } finally {
        setBlockchainLoading(false);
      }
    };

    fetchBlockchainState();
  }, [selectedContract?.contract_address, smartWalletAddress]);

  // Fetch presence events when selected contract changes (QR/NFC oracle only)
  useEffect(() => {
    const contractId = selectedContract?.id;
    const oracles = selectedContract?.jobPosting?.selected_oracles || selectedContract?.selected_oracles || "";
    const hasAttendanceOracle = oracles.split(",").map(s => s.trim()).some(o => o === "qr" || o === "nfc");
    if (!contractId || !hasAttendanceOracle) { setPresenceEvents([]); return; }
    setPresenceEventsLoading(true);
    apiService.getPresenceEvents(contractId)
      .then(res => setPresenceEvents(res?.data || []))
      .catch(() => setPresenceEvents([]))
      .finally(() => setPresenceEventsLoading(false));
  }, [selectedContract?.id, selectedContract?.jobPosting?.selected_oracles, selectedContract?.selected_oracles]);


  // Update the open contract with what the server found, without reloading its details.
  const showResult = ({ contract, payment }) => {
    const { status, pending_payment_tx, pending_dispute_tx } = contract;
    setSelectedContract((current) => (current?.id === contract.id
      ? { ...current, status, pending_payment_tx, pending_dispute_tx }
      : current));
    if (payment) setPaymentTransactions((current) => [payment, ...current]);
  };

  const handleApproveAndPay = async () => {
    if (!selectedContract?.contract_address || !smartWalletClient || !smartWalletAddress) return;

    setApproving(true);
    setActionMessage("");
    setTxStep(TxSteps.IDLE);

    try {
      // Step 1: Execute on-chain payment (requires user signature)
      const result = await approveAndPay({
        user,
        smartWalletClient,
        contractAddress: selectedContract.contract_address,
        onStatusChange: handleTxStatusChange,
      });

      // Step 2: Tell the server which transaction it was. It reads the payment from the
      // blockchain itself, and completes the contract only if the worker was paid.
      let recorded = null;
      let recordError = null;
      try {
        recorded = await recordWithRetry(() =>
          apiService.completeContractWithPayment(selectedContract.id, { tx_hash: result.txHash }));
      } catch (apiError) {
        recordError = apiError;
      }

      if (!recorded) {
        setActionMessage(
          `Error: the payment was sent but not recorded: ${recordError.message} Don't pay again. Contact support with this transaction: ${result.txHash}`
        );
      } else if (recorded.data.result === "waiting") {
        setActionMessage("Payment sent. We're waiting to confirm it on the blockchain.");
      } else {
        setActionMessage("Payment completed. The money has been released to the worker. To see it on the blockchain, use the Contract Address link above.");
      }

      // Refresh blockchain state
      getContractState(selectedContract.contract_address).then(setBlockchainState).catch(() => {});

      // The money has left, so there is nothing more to approve or dispute here. Keep the contract
      // selected, or the message above would disappear with it.
      setPermissions((current) => current && { ...current, canApprove: false, canDispute: false });
      if (recorded) showResult(recorded.data);
      reload();
    } catch (error) {
      setActionMessage(`Error: ${parseAAError(error)}`);
    } finally {
      setApproving(false);
      setTxStep(TxSteps.IDLE);
    }
  };

  const handleRaiseDispute = async () => {
    if (!selectedContract?.contract_address || !disputeReason.trim() || !smartWalletClient || !smartWalletAddress) return;

    setDisputing(true);
    setActionMessage("");
    setTxStep(TxSteps.IDLE);

    try {
      const result = await raiseDispute({
        user,
        smartWalletClient,
        contractAddress: selectedContract.contract_address,
        reason: disputeReason,
        onStatusChange: handleTxStatusChange,
      });

      setShowDisputeModal(false);
      setDisputeReason("");
      setPermissions((current) => current && { ...current, canApprove: false, canDispute: false });

      // The server reads the dispute from the blockchain itself.
      try {
        const { data } = await recordWithRetry(() =>
          apiService.raiseContractDispute(selectedContract.id, { tx_hash: result.txHash }));
        showResult(data);
        setActionMessage(data.result === "waiting"
          ? "Dispute raised and money frozen. We're waiting to confirm it on the blockchain."
          : "Dispute raised and money frozen. To see it on the blockchain, use the Contract Address link above.");
      } catch (recordError) {
        setActionMessage(
          `Error: the dispute was raised and the money is frozen, but it wasn't recorded: ${recordError.message} Contact support with this transaction: ${result.txHash}`
        );
      }

      getContractState(selectedContract.contract_address).then(setBlockchainState).catch(() => {});
      reload();
    } catch (error) {
      setActionMessage(`Error: ${parseAAError(error)}`);
    } finally {
      setDisputing(false);
      setTxStep(TxSteps.IDLE);
    }
  };

  const handleTopUp = async () => {
    if (!selectedContract?.contract_address || !topUpAmount || !smartWalletClient || !smartWalletAddress) return;

    setToppingUp(true);
    setActionMessage("");
    setTxStep(TxSteps.IDLE);

    try {
      await topUpEscrow({
        user,
        smartWalletClient,
        contractAddress: selectedContract.contract_address,
        amount: topUpAmount,
        onStatusChange: handleTxStatusChange,
      });

      setActionMessage(`Added ${topUpAmount} USDC to the escrow. To see it on the blockchain, use the Contract Address link above.`);
      setShowTopUpModal(false);
      setTopUpAmount("");

      // Refresh blockchain state to show new balance
      const newState = await getContractState(selectedContract.contract_address);
      setBlockchainState(newState);
    } catch (error) {
      setActionMessage(`Error: ${parseAAError(error)}`);
    } finally {
      setToppingUp(false);
      setTxStep(TxSteps.IDLE);
    }
  };

  const filteredContracts = useMemo(() => {
    const term = searchTerm.trim().toLowerCase();
    if (!term) {
      return contracts;
    }

    return contracts.filter((contract) => {
      const title = contract?.jobPosting?.title || "";
      const employeeName = `${contract?.employee?.first_name || ""} ${contract?.employee?.last_name || ""}`.trim();
      return title.toLowerCase().includes(term) || employeeName.toLowerCase().includes(term);
    });
  }, [contracts, searchTerm]);

  const metrics = useMemo(() => {
    const total = contracts.length;
    const pendingPayments = contracts.filter((c) => c.next_payment_date).length;
    return { total, pendingPayments };
  }, [contracts]);

  const formatCurrency = (amount, currency) => {
    if (amount === null || amount === undefined) {
      return "--";
    }
    const formatted = Number(amount).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 });
    return `${currency || "USDC"} ${formatted}`;
  };


  const isRealContract = (contract) => {
    return contract?.contract_address && !contract.contract_address.startsWith("0x00");
  };

  if (!employerId) {
    return (
      <div className="flex items-center justify-center h-96">
        <div className="text-gray-600">Employer profile not found.</div>
      </div>
    );
  }

  if (!loadedFilter) return <PageSpinner />;

  return (
    <main className="container mx-auto">
        <div className="grid grid-cols-1 md:grid-cols-2 gap-4 mb-8">
          <div className="bg-white rounded-xl border border-gray-200 p-5">
            <div className="flex items-center gap-3">
              <Users className="h-6 w-6 text-[#0D3B66]" />
              <div>
                <p className="text-sm text-gray-500">Active Contracts</p>
                <p className="text-2xl font-semibold text-[#0D3B66]">{metrics.total}</p>
              </div>
            </div>
          </div>
          <div className="bg-white rounded-xl border border-gray-200 p-5">
            <div className="flex items-center gap-3">
              <Clock className="h-6 w-6 text-yellow-500" />
              <div>
                <p className="text-sm text-gray-500">Upcoming Payments</p>
                <p className="text-2xl font-semibold text-[#0D3B66]">{metrics.pendingPayments}</p>
              </div>
            </div>
          </div>
        </div>

        <div className="flex flex-col md:flex-row md:items-center md:justify-between gap-4 mb-6">
          {/* Mobile: select dropdown */}
          <select
            className="md:hidden w-full px-3 py-2 border border-gray-200 rounded-lg text-sm text-gray-700 focus:outline-none focus:ring-2 focus:ring-[#EE964B] bg-white"
            value={statusFilter}
            onChange={(e) => setStatusFilter(e.target.value)}
          >
            {["all", "active", "completed", "disputed", "refunded", "terminated"].map((status) => (
              <option key={status} value={status}>
                {status === "all" ? "All Contracts" : status.charAt(0).toUpperCase() + status.slice(1)}
              </option>
            ))}
          </select>
          {/* Desktop: pill buttons */}
          <div className="hidden md:flex items-center gap-3">
            {["all", "active", "completed", "disputed", "refunded", "terminated"].map((status) => (
              <button
                key={status}
                onClick={() => setStatusFilter(status)}
                className={`px-4 py-2 rounded-full text-sm font-medium border ${
                  statusFilter === status
                    ? "border-[#EE964B] text-[#EE964B] bg-[#FFF4E6]"
                    : "border-gray-200 text-gray-600 bg-white hover:border-gray-300"
                }`}
              >
                {status === "all" ? "All Contracts" : status.charAt(0).toUpperCase() + status.slice(1)}
              </button>
            ))}
          </div>

          <div className="relative w-full md:w-72">
            <Search className="absolute left-3 top-3 h-4 w-4 text-gray-400" />
            <input
              value={searchTerm}
              onChange={(event) => setSearchTerm(event.target.value)}
              placeholder="Search worker or job..."
              className="w-full rounded-lg border border-gray-200 pl-9 pr-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-[#EE964B]"
            />
          </div>
        </div>

        {errorMessage && (
          <div className="mb-4 rounded-lg bg-red-50 border border-red-200 p-3 text-sm text-red-700">
            {errorMessage}
          </div>
        )}

        <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
          <div className="lg:col-span-2 bg-white rounded-xl border border-gray-200 overflow-hidden">
            <div className="px-6 py-4 border-b border-gray-200 flex items-center justify-between">
              <div>
                <h2 className="text-lg font-semibold text-[#0D3B66]">
                  {statusFilter === "all" ? "All Contracts" : `${statusFilter.charAt(0).toUpperCase() + statusFilter.slice(1)} Contracts`}
                </h2>
                <p className="text-sm text-gray-500">{listLoading ? "Loading..." : `Showing ${filteredContracts.length} contracts`}</p>
              </div>
            </div>
            <div className="overflow-x-auto">
              <table className="min-w-full text-sm">
                <thead className="bg-gray-50 text-gray-500">
                  <tr>
                    <th className="text-left font-medium px-6 py-3">Worker</th>
                    <th className="text-left font-medium px-6 py-3">Role</th>
                    <th className="text-left font-medium px-6 py-3">Status</th>
                    <th className="text-left font-medium px-6 py-3">On-Chain</th>
                  </tr>
                </thead>
                <tbody>
                  {listLoading && (
                    <tr><td colSpan={4}><PageSpinner className="py-12" /></td></tr>
                  )}
                  {!listLoading && filteredContracts.map((contract) => {
                    const employeeName = `${contract?.employee?.first_name || ""} ${contract?.employee?.last_name || ""}`.trim();
                    const hasRealContract = isRealContract(contract);

                    return (
                      <tr
                        key={contract.id}
                        onClick={() => setSelectedContract(contract)}
                        className={`border-t border-gray-100 cursor-pointer hover:bg-gray-50 ${
                          selectedContract?.id === contract.id ? "bg-[#FFF9F2]" : ""
                        }`}
                      >
                        <td className="px-6 py-4">
                          <div className="font-medium text-[#0D3B66]">
                            {employeeName || "Unknown Worker"}
                          </div>
                          <div className="text-xs text-gray-400">{contract?.employee?.email || ""}</div>
                        </td>
                        <td className="px-6 py-4 text-gray-700">{contract?.jobPosting?.title || "--"}</td>
                        <td className="px-6 py-4">
                          <span className={`inline-flex px-2.5 py-1 rounded-full text-xs font-medium ${statusStyles[contract.status] || "bg-gray-100 text-gray-600"}`}>
                            {contract.status}
                          </span>
                          {contract.terms_check === "differs" && (
                            <span className="ml-1 inline-flex px-2.5 py-1 rounded-full text-xs font-medium bg-red-100 text-red-800">
                              Doesn't match offer
                            </span>
                          )}
                        </td>
                        <td className="px-6 py-4">
                          {hasRealContract ? (
                            <a
                              href={`${BASESCAN_URL}/address/${contract.contract_address}`}
                              target="_blank"
                              rel="noopener noreferrer"
                              onClick={(e) => e.stopPropagation()}
                              className="inline-flex items-center gap-1 text-blue-600 hover:text-blue-800 text-xs"
                            >
                              View
                              <ExternalLink className="h-3 w-3" />
                            </a>
                          ) : (
                            <span className="text-xs text-gray-400">Mock</span>
                          )}
                        </td>
                      </tr>
                    );
                  })}
                  {!listLoading && filteredContracts.length === 0 && (
                    <tr>
                      <td colSpan={4} className="px-6 py-6 text-center text-gray-500">
                        No contracts found for this filter.
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>
          </div>

          <div className="bg-white rounded-xl border border-gray-200 p-6">
            <h2 className="text-lg font-semibold text-[#0D3B66] mb-2">Contract Details</h2>
            {!selectedContract && <p className="text-sm text-gray-500">Select a contract to view details.</p>}
            {selectedContract && (
              <>
                <div className="mb-4 space-y-2">
                  <ContractCheck key={selectedContract.id} contract={selectedContract} viewer="employer" />
                  <PendingNotice
                    key={`pending-${selectedContract.id}`}
                    contract={selectedContract}
                    viewer="employer"
                    onChecked={(message, data) => { setActionMessage(message); showResult(data); reload(); }}
                  />
                </div>
                <div className="space-y-3 text-sm text-gray-700">
                  <div>
                    <p className="text-xs uppercase text-gray-400">Worker</p>
                    <p className="font-medium text-[#0D3B66]">
                      {`${selectedContract?.employee?.first_name || ""} ${selectedContract?.employee?.last_name || ""}`.trim() || "Unknown Worker"}
                    </p>
                  </div>
                  <div>
                    <p className="text-xs uppercase text-gray-400">Role</p>
                    <p>{selectedContract?.jobPosting?.title || "--"}</p>
                  </div>
                  <div>
                    <p className="text-xs uppercase text-gray-400">Contract Address</p>
                    {isRealContract(selectedContract) ? (
                      <a
                        href={`${BASESCAN_URL}/address/${selectedContract.contract_address}`}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="text-blue-600 hover:underline break-all text-xs flex items-center gap-1"
                      >
                        {selectedContract.contract_address.slice(0, 10)}...{selectedContract.contract_address.slice(-8)}
                        <ExternalLink className="h-3 w-3" />
                      </a>
                    ) : (
                      <p className="break-all text-xs text-gray-400">Mock contract</p>
                    )}
                  </div>
                  <div>
                    <p className="text-xs uppercase text-gray-400">Payment</p>
                    <p>{formatCurrency(selectedContract.payment_amount, selectedContract.payment_currency)}</p>
                    <p className="text-xs text-gray-500">{selectedContract.payment_frequency || "--"}</p>
                  </div>
                  {selectedContract.recruiterFeePayments?.length > 0 && (
                    <div>
                      <p className="text-xs uppercase text-gray-400">Recruiter Fee</p>
                      {selectedContract.recruiterFeePayments.map((fee) => (
                        <div key={fee.id} className="mt-1">
                          <p>
                            {formatCurrency(fee.fee_amount, fee.fee_currency)} to{" "}
                            {fee.recruiter?.agency_name || `${fee.recruiter?.first_name || ""} ${fee.recruiter?.last_name || ""}`.trim() || "recruiter"}
                            {" "}
                            <span className={fee.payment_status === "paid" ? "text-green-600" : "text-amber-600"}>
                              ({fee.payment_status})
                            </span>
                          </p>
                          {fee.tx_hash && (
                            <a
                              href={`${BASESCAN_URL}/tx/${fee.tx_hash}`}
                              target="_blank"
                              rel="noopener noreferrer"
                              className="text-blue-600 hover:underline text-xs flex items-center gap-1"
                            >
                              View fee payment on Basescan
                              <ExternalLink className="h-3 w-3" />
                            </a>
                          )}
                        </div>
                      ))}
                    </div>
                  )}
                </div>

                {/* Blockchain State */}
                {isRealContract(selectedContract) && (
                  <div className="mt-5 pt-5 border-t border-gray-200">
                    <h3 className="text-sm font-semibold text-[#0D3B66] mb-3">Blockchain Status</h3>
                    {blockchainLoading ? (
                      <div className="flex items-center gap-2 text-gray-500 text-sm">
                        <Loader2 className="h-4 w-4 animate-spin" />
                        Loading on-chain state...
                      </div>
                    ) : blockchainState ? (
                      <div className="space-y-2 text-sm">
                        <div className="flex justify-between">
                          <span className="text-gray-500">State:</span>
                          <span className={`font-medium ${
                            blockchainState.state === ContractState.Funded ? "text-green-600" :
                            blockchainState.state === ContractState.Active ? "text-blue-600" :
                            blockchainState.state === ContractState.Completed ? "text-blue-600" :
                            blockchainState.state === ContractState.Disputed ? "text-yellow-600" :
                            "text-gray-600"
                          }`}>
                            {blockchainState.stateName}
                          </span>
                        </div>
                        <div className="flex justify-between">
                          <span className="text-gray-500">Escrow:</span>
                          <span className="font-medium">{blockchainState.balance} USDC</span>
                        </div>
                        {blockchainState.disputeReason && (
                          <div className="mt-2 p-2 bg-yellow-50 rounded text-xs">
                            <p className="text-yellow-800 font-medium">Dispute reason:</p>
                            <p className="text-yellow-700">{blockchainState.disputeReason}</p>
                          </div>
                        )}
                      </div>
                    ) : (
                      <p className="text-xs text-gray-400">Unable to load blockchain state</p>
                    )}
                  </div>
                )}

                {/* Action Buttons */}
                {isRealContract(selectedContract) && permissions && (
                  <div className="mt-5 space-y-3">
                    {/* Gas Sponsorship Notice */}
                    {(permissions.canApprove || permissions.canDispute || permissions.isEmployer) && (
                      <div className="flex items-center gap-2 p-2 bg-green-50 rounded-lg border border-green-100">
                        <Zap className="h-4 w-4 text-green-600" />
                        <span className="text-xs text-green-700">Gas fees sponsored — No ETH required</span>
                      </div>
                    )}

                    {/* Transaction Status */}
                    {txStep !== TxSteps.IDLE && (approving || disputing) && (
                      <div className="p-2 bg-blue-50 rounded-lg border border-blue-100 text-xs text-blue-700">
                        {txMessage || "Processing..."}
                      </div>
                    )}

                    {/* Oracle status */}
                    {permissions.oracleCount > 0 && (blockchainState?.state === ContractState.Funded || blockchainState?.state === ContractState.Active) && (
                      <div className={`p-3 rounded-lg text-sm ${permissions.oraclesPassing ? "bg-green-50 border border-green-200" : "bg-yellow-50 border border-yellow-200"}`}>
                        <p className={`font-medium ${permissions.oraclesPassing ? "text-green-800" : "text-yellow-800"}`}>
                          {permissions.oraclesPassing ? "Oracle verification passed" : "Oracle verification pending"}
                        </p>
                        <p className={`text-xs mt-1 ${permissions.oraclesPassing ? "text-green-700" : "text-yellow-700"}`}>
                          {permissions.oraclesPassing
                            ? "All oracles verified. You can now approve and release payment."
                            : "You must verify work before payment can be released."}
                        </p>
                      </div>
                    )}

                    {permissions.canApprove && (
                      <button
                        onClick={handleApproveAndPay}
                        disabled={approving || !smartWalletClient || !smartWalletAddress}
                        className="w-full bg-green-600 text-white py-2 rounded-lg text-sm font-semibold hover:bg-green-700 transition-colors disabled:opacity-50 disabled:cursor-not-allowed flex items-center justify-center gap-2"
                      >
                        {approving ? (
                          <>
                            <Loader2 className="h-4 w-4 animate-spin" />
                            {txStep === TxSteps.SIGNING_USEROP ? "Sign in wallet..." : "Approving..."}
                          </>
                        ) : (
                          <>
                            <CheckCircle className="h-4 w-4" />
                            Approve Work & Pay
                          </>
                        )}
                      </button>
                    )}

                    {permissions.canDispute && (
                      <button
                        onClick={() => setShowDisputeModal(true)}
                        disabled={disputing}
                        className="w-full bg-yellow-500 text-white py-2 rounded-lg text-sm font-semibold hover:bg-yellow-600 transition-colors disabled:opacity-50 disabled:cursor-not-allowed flex items-center justify-center gap-2"
                      >
                        <AlertTriangle className="h-4 w-4" />
                        Raise Dispute
                      </button>
                    )}

                    {permissions.isEmployer && [ContractState.Funded, ContractState.Active, ContractState.Disputed].includes(blockchainState?.state) && (
                      <button
                        onClick={() => setShowTopUpModal(true)}
                        disabled={toppingUp}
                        className="w-full bg-blue-600 text-white py-2 rounded-lg text-sm font-semibold hover:bg-blue-700 transition-colors disabled:opacity-50 disabled:cursor-not-allowed flex items-center justify-center gap-2"
                      >
                        <PlusCircle className="h-4 w-4" />
                        Top Up Escrow
                      </button>
                    )}

                    {blockchainState?.state === ContractState.Disputed && (
                      <div className="p-3 bg-yellow-50 border border-yellow-200 rounded-lg text-sm">
                        <p className="text-yellow-800 font-medium">Contract is disputed</p>
                        <p className="text-yellow-700 text-xs mt-1">
                          The mediator will review and resolve this dispute. Funds are frozen until resolution.
                        </p>
                      </div>
                    )}

                    {/* Not while a message says the same: paying would show two green boxes. */}
                    {blockchainState?.state === ContractState.Completed && (!actionMessage || actionMessage.startsWith("Error")) && (
                      <div className="p-3 bg-green-50 border border-green-200 rounded-lg text-sm">
                        <p className="text-green-800 font-medium">Payment completed</p>
                        <p className="text-green-700 text-xs mt-1">
                          Funds have been released to the worker.
                        </p>
                      </div>
                    )}
                  </div>
                )}

                {actionMessage && (
                  <div className={`mt-3 text-xs p-2 rounded break-words ${
                    actionMessage.startsWith("Error") ? "bg-red-50 text-red-700" : "bg-green-50 text-green-700"
                  }`}>
                    {actionMessage}
                  </div>
                )}

                <div className="mt-6">
                  <h3 className="text-sm font-semibold text-[#0D3B66] mb-2">Latest Oracle Checks</h3>
                  {detailLoading && <p className="text-xs text-gray-400">Loading details...</p>}
                  {!detailLoading && oracleVerifications.length === 0 && (
                    <p className="text-xs text-gray-400">No oracle updates yet.</p>
                  )}
                  <div className="space-y-2">
                    {oracleVerifications.map((verification) => (
                      <div key={verification.id} className="flex items-center justify-between text-xs text-gray-600">
                        <span className="capitalize">{verification.oracle_type?.replace("_", " ")}</span>
                        <span>{verification.verification_status || "pending"}</span>
                      </div>
                    ))}
                  </div>
                </div>

                <div className="mt-6">
                  <h3 className="text-sm font-semibold text-[#0D3B66] mb-2">Payment History</h3>
                  {detailLoading && <p className="text-xs text-gray-400">Loading details...</p>}
                  {!detailLoading && paymentTransactions.length === 0 && (
                    <p className="text-xs text-gray-400">No payments recorded.</p>
                  )}
                  <div className="space-y-2">
                    {paymentTransactions.slice(0, 4).map((payment) => (
                      <div key={payment.id} className="flex items-center justify-between text-xs text-gray-600">
                        <span>{formatCurrency(payment.amount, payment.currency)}</span>
                        <div className="flex items-center gap-2">
                          <span>{payment.status}</span>
                          {payment.tx_hash && (
                            <a
                              href={`${BASESCAN_URL}/tx/${payment.tx_hash}`}
                              target="_blank"
                              rel="noopener noreferrer"
                              className="text-blue-600 hover:text-blue-800"
                            >
                              <ExternalLink className="h-3 w-3" />
                            </a>
                          )}
                        </div>
                      </div>
                    ))}
                  </div>
                </div>

                {/* Attendance Log — QR/NFC oracle contracts only */}
                {(() => {
                  const oracles = selectedContract.jobPosting?.selected_oracles || selectedContract.selected_oracles || "";
                  const hasAttendanceOracle = oracles.split(",").map(s => s.trim()).some(o => o === "qr" || o === "nfc");
                  if (!hasAttendanceOracle) return null;
                  return (
                    <div className="mt-6">
                      <div className="flex items-center justify-between mb-2">
                        <h3 className="text-sm font-semibold text-[#0D3B66]">Attendance Log</h3>
                        {presenceEventsLoading && <Loader2 className="h-3 w-3 animate-spin text-gray-400" />}
                      </div>
                      {!presenceEventsLoading && presenceEvents.length === 0 ? (
                        <p className="text-xs text-gray-400">No clock-in/out events yet.</p>
                      ) : (
                        <div className="space-y-1.5 max-h-48 overflow-y-auto">
                          {presenceEvents.map((evt) => (
                            <div key={evt.id} className="flex items-start justify-between gap-2 text-xs">
                              <div className="flex items-center gap-1.5 min-w-0">
                                <span className={`px-1.5 py-0.5 rounded-full font-semibold ${evt.event_type === "clock_in" ? "bg-green-100 text-green-700" : "bg-amber-100 text-amber-700"}`}>
                                  {evt.event_type === "clock_in" ? "In" : "Out"}
                                </span>
                                {evt.kiosk_device?.site_name && (
                                  <span className="text-gray-500 truncate">{evt.kiosk_device.site_name}</span>
                                )}
                              </div>
                              <span className="text-gray-500 shrink-0">
                                {new Date(evt.server_timestamp).toLocaleString([], { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" })}
                              </span>
                            </div>
                          ))}
                        </div>
                      )}
                    </div>
                  );
                })()}
              </>
            )}
          </div>
        </div>

        {/* Top Up Modal */}
        {showTopUpModal && (
          <div className="fixed inset-0 bg-black bg-opacity-50 flex items-center justify-center z-50">
            <div className="bg-white rounded-xl p-6 max-w-md w-full mx-4">
              <div className="flex items-center justify-between mb-4">
                <h3 className="text-lg font-semibold text-[#0D3B66]">Top Up Escrow</h3>
                <button
                  onClick={() => { setShowTopUpModal(false); setTopUpAmount(""); }}
                  className="text-gray-400 hover:text-gray-600"
                >
                  <XCircle className="h-5 w-5" />
                </button>
              </div>

              <div className="mb-4">
                <p className="text-sm text-gray-600 mb-1">
                  Current escrow balance: <span className="font-medium">{blockchainState?.balance} USDC</span>
                </p>
                <p className="text-sm text-gray-600 mb-4">
                  Add USDC to the escrow. This may be needed if the contracted amount changes or for multi-milestone work.
                </p>
                <label className="block text-sm font-medium text-gray-700 mb-1">
                  Amount to add (USDC) *
                </label>
                <input
                  type="number"
                  min="0.000001"
                  step="any"
                  value={topUpAmount}
                  onChange={(e) => setTopUpAmount(e.target.value)}
                  placeholder="e.g. 50"
                  className="w-full rounded-lg border border-gray-200 p-3 text-sm focus:outline-none focus:ring-2 focus:ring-blue-500"
                />
              </div>

              {/* Transaction Status */}
              {txStep !== TxSteps.IDLE && toppingUp && (
                <div className="p-2 bg-blue-50 rounded-lg border border-blue-100 text-xs text-blue-700 mb-3">
                  {txMessage || "Processing..."}
                </div>
              )}

              <div className="flex gap-3">
                <button
                  onClick={() => { setShowTopUpModal(false); setTopUpAmount(""); }}
                  className="flex-1 px-4 py-2 border border-gray-200 rounded-lg text-sm font-medium text-gray-600 hover:bg-gray-50"
                >
                  Cancel
                </button>
                <button
                  onClick={handleTopUp}
                  disabled={!topUpAmount || parseFloat(topUpAmount) <= 0 || toppingUp}
                  className="flex-1 bg-blue-600 text-white px-4 py-2 rounded-lg text-sm font-semibold hover:bg-blue-700 transition-colors disabled:opacity-50 disabled:cursor-not-allowed flex items-center justify-center gap-2"
                >
                  {toppingUp ? (
                    <>
                      <Loader2 className="h-4 w-4 animate-spin" />
                      {txStep === TxSteps.SIGNING_USEROP ? "Sign in wallet..." : "Processing..."}
                    </>
                  ) : (
                    "Confirm Top Up"
                  )}
                </button>
              </div>
            </div>
          </div>
        )}

        {/* Dispute Modal */}
        {showDisputeModal && (
          <div className="fixed inset-0 bg-black bg-opacity-50 flex items-center justify-center z-50">
            <div className="bg-white rounded-xl p-6 max-w-md w-full mx-4">
              <div className="flex items-center justify-between mb-4">
                <h3 className="text-lg font-semibold text-[#0D3B66]">Raise Dispute</h3>
                <button
                  onClick={() => setShowDisputeModal(false)}
                  className="text-gray-400 hover:text-gray-600"
                >
                  <XCircle className="h-5 w-5" />
                </button>
              </div>

              <div className="mb-4">
                <p className="text-sm text-gray-600 mb-2">
                  Raising a dispute will freeze the escrowed funds until a neutral mediator decides how they are split. Their decision is final.
                </p>
                <label className="block text-sm font-medium text-gray-700 mb-1">
                  Reason for dispute *
                </label>
                <textarea
                  value={disputeReason}
                  onChange={(e) => setDisputeReason(e.target.value)}
                  placeholder="Describe the issue..."
                  className="w-full rounded-lg border border-gray-200 p-3 text-sm focus:outline-none focus:ring-2 focus:ring-yellow-500"
                  rows={4}
                />
              </div>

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
                      Submitting...
                    </>
                  ) : (
                    "Submit Dispute"
                  )}
                </button>
              </div>
            </div>
          </div>
        )}

    </main>
  );
};

export default WorkforceDashboard;
