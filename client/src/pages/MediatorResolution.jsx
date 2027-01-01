import React, { useEffect, useState } from "react";
import {
  AlertTriangle,
  CheckCircle,
  ExternalLink,
  Loader2,
  LogOut,
  Scale,
  Shield,
  XCircle,
  Zap,
} from "lucide-react";
import apiService from "../services/api";
import ContractCheck from "../components/ContractCheck";
import PendingNotice from "../components/PendingNotice";
import {
  getContractState,
  resolveDispute,
  ContractState,
} from "../contracts/workContractInteractions";
import { TxSteps, parseAAError } from "../contracts/aaClient";
import { useAuth } from "../hooks/useAuth";
import { recordWithRetry } from "../utils/record";
import LogoutButton from "../components/LogoutButton";
import PageSpinner from "../components/PageSpinner";

const BASESCAN_URL = import.meta.env.VITE_BASESCAN_URL || "https://base-sepolia.blockscout.com";

const MediatorResolution = () => {
  const { user, isAuthenticated, isLoading: authLoading, login, smartWalletClient, smartWalletAddress } = useAuth();
  const [isAuthorized, setIsAuthorized] = useState(false);
  const [isPending, setIsPending] = useState(false);
  const [mediatorData, setMediatorData] = useState(null);
  const [checkedUserId, setCheckedUserId] = useState(null); // the login the answer below is for
  const [disputedContracts, setDisputedContracts] = useState([]);
  const [disputesLoading, setDisputesLoading] = useState(true);
  const [selectedContract, setSelectedContract] = useState(null);
  const [blockchainState, setBlockchainState] = useState(null);
  const [resolving, setResolving] = useState(false);
  const [workerPercentage, setWorkerPercentage] = useState(100);
  const [message, setMessage] = useState("");
  const [decisionUrl, setDecisionUrl] = useState(""); // the last decision, on the blockchain
  const [txStep, setTxStep] = useState(TxSteps.IDLE);
  const [txMessage, setTxMessage] = useState("");
  const [presenceEvents, setPresenceEvents] = useState([]);
  const [presenceEventsLoading, setPresenceEventsLoading] = useState(false);

  const handleTxStatusChange = ({ step, message }) => {
    setTxStep(step);
    setTxMessage(message);
  };

  // Get user's email from Privy
  const userEmail = user?.email?.address?.toLowerCase() || "";

  // Is this login an active mediator, or one waiting for an admin to confirm it?
  useEffect(() => {
    const checkAuthorization = async () => {
      setIsPending(false);
      if (!isAuthenticated || !user?.id) {
        setIsAuthorized(false);
        setCheckedUserId(null);
        return;
      }

      try {
        const response = await apiService.checkMediator();
        if (response.success && response.isMediator) {
          setIsAuthorized(true);
          setMediatorData(response.data);
        } else {
          setIsAuthorized(false);
          setIsPending(!!response.pending);
        }
      } catch (error) {
        console.error("Error checking mediator status:", error);
        setIsAuthorized(false);
      } finally {
        setCheckedUserId(user.id);
      }
    };

    checkAuthorization();
  }, [isAuthenticated, user?.id]);

  // Fetch disputed contracts assigned to this mediator
  useEffect(() => {
    const fetchDisputedContracts = async () => {
      if (!isAuthorized || !mediatorData?.id) return;

      try {
        // Fetch only disputes assigned to this specific mediator
        const response = await apiService.getDisputedContractsByMediator(mediatorData.id);
        if (response?.data) {
          setDisputedContracts(response.data);
        }
      } catch (error) {
        console.error("Error fetching disputed contracts:", error);
        setDisputedContracts([]);
      } finally {
        setDisputesLoading(false);
      }
    };

    fetchDisputedContracts();
  }, [isAuthorized, mediatorData?.id]);

  // Reset percentage slider and fetch presence events when a new contract is selected
  useEffect(() => {
    setWorkerPercentage(100);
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

  // Our record can be behind the blockchain, for example if a browser closed right after deciding.
  useEffect(() => {
    if (!selectedContract?.id) return undefined;
    let left = false;
    const { id } = selectedContract;
    apiService.catchUpContract(id).then(({ data }) => {
      if (data.result !== "updated") return;
      setDisputedContracts((current) => current.filter((c) => c.id !== id));
      if (left) return;
      setSelectedContract(null);
      setMessage(`This dispute was already decided, so we updated our record from the blockchain. The contract is now ${data.contract.status}.`);
    }).catch((error) => console.error("Couldn't check for missed changes:", error));
    return () => { left = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- once each time a contract is opened
  }, [selectedContract?.id]);

  // Fetch blockchain state for selected contract
  useEffect(() => {
    const fetchBlockchainState = async () => {
      if (!selectedContract?.contract_address) {
        setBlockchainState(null);
        return;
      }

      // Skip blockchain check for mock contracts
      if (selectedContract.contract_address.startsWith("0x000000")) {
        setBlockchainState(null);
        return;
      }

      try {
        const state = await getContractState(selectedContract.contract_address);
        setBlockchainState(state);
      } catch (error) {
        console.error("Error fetching blockchain state:", error);
        setBlockchainState(null);
      }
    };

    fetchBlockchainState();
  }, [selectedContract?.contract_address]);

  const showResult = ({ contract: { status, pending_dispute_tx } }) => {
    const update = (contract) => ({ ...contract, status, pending_dispute_tx });
    setSelectedContract((current) => current && update(current));
    setDisputedContracts((current) => current.map((c) => (c.id === selectedContract.id ? update(c) : c)));
  };
  // Only refreshes the page, so a failure must not replace the message shown.
  const refreshState = () =>
    getContractState(selectedContract.contract_address).then(setBlockchainState).catch(() => {});
  const removeSelected = () => {
    setDisputedContracts((current) => current.filter((c) => c.id !== selectedContract.id));
    setSelectedContract(null);
  };

  const handleResolve = async () => {
    if (!selectedContract?.contract_address || !smartWalletClient || !smartWalletAddress) return;

    setResolving(true);
    setMessage("");
    setTxStep(TxSteps.IDLE);

    const pct = Number(workerPercentage);

    try {
      const result = await resolveDispute({
        user,
        smartWalletClient,
        contractAddress: selectedContract.contract_address,
        workerPercentage: pct,
        onStatusChange: handleTxStatusChange,
      });

      // The server reads the decision from the blockchain, then closes the contract and records
      // the payment, any refund and the outcome together.
      try {
        const { data } = await recordWithRetry(() =>
          apiService.resolveContractDispute(selectedContract.id, result.txHash));
        if (data.result === "waiting") {
          setMessage("Your decision was sent and the money has moved. We're waiting to confirm it on the blockchain.");
          showResult(data);
          refreshState();
        } else {
          setMessage(
            `Dispute resolved. Worker: ${data.workerAmount} USDC / Employer: ${data.employerAmount} USDC.`
          );
          setDecisionUrl(result.basescanUrl);
          removeSelected();
        }
      } catch (recordError) {
        refreshState();
        setMessage(
          `Error: the money has moved, but your decision wasn't recorded: ${recordError.message} Don't submit it again. Contact support with this transaction: ${result.txHash}`
        );
      }
    } catch (error) {
      setMessage(`Error: ${parseAAError(error)}`);
    } finally {
      setResolving(false);
      setTxStep(TxSteps.IDLE);
    }
  };

  if (authLoading || (isAuthenticated && (!user || checkedUserId !== user.id))) {
    return (
      <div className="min-h-screen bg-gray-50 flex items-center justify-center">
        <div className="flex items-center gap-3 text-gray-600">
          <Loader2 className="h-6 w-6 animate-spin" />
          Checking authorization...
        </div>
      </div>
    );
  }

  if (!isAuthenticated) {
    return (
      <div className="min-h-screen bg-gray-50 flex items-center justify-center">
        <div className="bg-white rounded-xl border border-gray-200 p-8 max-w-md text-center">
          <Shield className="h-12 w-12 text-gray-400 mx-auto mb-4" />
          <h1 className="text-xl font-semibold text-gray-800 mb-2">
            Authentication Required
          </h1>
          <p className="text-gray-600 mb-6">
            Please log in to access the Dispute Resolution Center.
          </p>
          <button
            onClick={login}
            className="bg-[#0D3B66] text-white px-6 py-3 rounded-lg font-semibold hover:bg-[#0a2f52] transition-colors"
          >
            Log In
          </button>
        </div>
      </div>
    );
  }

  if (isPending) {
    return (
      <div className="min-h-screen bg-gray-50 flex items-center justify-center">
        <div className="bg-white rounded-xl border border-gray-200 p-8 max-w-md text-center">
          <Shield className="h-12 w-12 text-[#0D3B66] mx-auto mb-4" />
          <h1 className="text-xl font-semibold text-gray-800 mb-2">
            Waiting for Confirmation
          </h1>
          <p className="text-gray-600 mb-6">
            You have accepted your invitation. An administrator needs to confirm your account
            before you can be assigned disputes.
          </p>
          <LogoutButton className="flex items-center gap-2 px-4 py-2 mx-auto text-sm text-gray-600 hover:text-gray-800 hover:bg-gray-100 rounded-lg transition-colors border border-gray-200">
            <LogOut className="h-4 w-4" />
            Sign Out
          </LogoutButton>
        </div>
      </div>
    );
  }

  if (!isAuthorized) {
    return (
      <div className="min-h-screen bg-gray-50 flex items-center justify-center">
        <div className="bg-white rounded-xl border border-red-200 p-8 max-w-md text-center">
          <XCircle className="h-12 w-12 text-red-500 mx-auto mb-4" />
          <h1 className="text-xl font-semibold text-gray-800 mb-2">
            Access Denied
          </h1>
          <p className="text-gray-600 mb-4">
            This page is only accessible to approved mediators.
          </p>
          <div className="bg-gray-50 rounded-lg p-3 text-sm mb-4">
            <p className="text-gray-500 mb-1">Your email:</p>
            <p className="font-mono text-xs text-gray-700 break-all">
              {userEmail || "Not available"}
            </p>
          </div>
          <LogoutButton className="flex items-center gap-2 px-4 py-2 mx-auto text-sm text-gray-600 hover:text-gray-800 hover:bg-gray-100 rounded-lg transition-colors border border-gray-200 mb-4">
            <LogOut className="h-4 w-4" />
            Sign Out & Try Another Account
          </LogoutButton>
          <p className="text-sm text-gray-500">
            If you believe you should have access, please contact a platform administrator.
          </p>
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
              <Scale className="h-8 w-8 text-[#0D3B66]" />
              <div>
                <h1 className="text-xl font-semibold text-[#0D3B66]">
                  Dispute Resolution Center
                </h1>
                <p className="text-sm text-gray-500">
                  Mediator Dashboard - Review and resolve contract disputes
                </p>
              </div>
            </div>
            <LogoutButton className="flex items-center gap-2 px-4 py-2 text-sm text-gray-600 hover:text-gray-800 hover:bg-gray-100 rounded-lg transition-colors">
              <LogOut className="h-4 w-4" />
              Sign Out
            </LogoutButton>
          </div>
        </div>
      </header>

      <main className="container mx-auto px-6 py-8">
        {/* Info Banner */}
        <div className="bg-blue-50 border border-blue-200 rounded-xl p-4 mb-6">
          <div className="flex items-start gap-3">
            <Shield className="h-5 w-5 text-blue-600 mt-0.5" />
            <div className="text-sm">
              <p className="font-medium text-blue-800">
                Welcome, {mediatorData?.first_name || userEmail}
              </p>
              <p className="text-blue-700 mt-1">
                Review disputed contracts carefully. Your decision will release
                the escrowed funds to either the worker or employer.
              </p>
            </div>
          </div>
        </div>

        {message && (
          <div
            className={`mb-6 rounded-xl p-4 break-words ${
              message.startsWith("Error")
                ? "bg-red-50 border border-red-200 text-red-700"
                : "bg-green-50 border border-green-200 text-green-700"
            }`}
          >
            {message}
            {decisionUrl && message.startsWith("Dispute resolved") && (
              <>
                {" "}
                <a href={decisionUrl} target="_blank" rel="noopener noreferrer" className="font-semibold underline">
                  View on the blockchain
                </a>
              </>
            )}
          </div>
        )}

        <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
          {/* Disputes List */}
          <div className="lg:col-span-2 bg-white rounded-xl border border-gray-200 overflow-hidden">
            <div className="px-6 py-4 border-b border-gray-200">
              <h2 className="text-lg font-semibold text-[#0D3B66]">
                Pending Disputes
              </h2>
              <p className="text-sm text-gray-500">
                {disputesLoading ? "Loading..." : `${disputedContracts.length} dispute(s) awaiting resolution`}
              </p>
            </div>

            {disputesLoading ? (
              <PageSpinner className="py-12" />
            ) : disputedContracts.length === 0 ? (
              <div className="px-6 py-12 text-center text-gray-500">
                <CheckCircle className="h-12 w-12 text-green-400 mx-auto mb-3" />
                <p>No pending disputes.</p>
                <p className="text-sm mt-1">
                  All contracts are operating normally.
                </p>
              </div>
            ) : (
              <div className="divide-y divide-gray-100">
                {disputedContracts.map((contract) => (
                  <div
                    key={contract.id}
                    onClick={() => setSelectedContract(contract)}
                    className={`px-6 py-4 cursor-pointer hover:bg-gray-50 transition-colors ${
                      selectedContract?.id === contract.id ? "bg-yellow-50" : ""
                    }`}
                  >
                    <div className="flex items-start justify-between">
                      <div>
                        <p className="font-medium text-[#0D3B66]">
                          {contract?.jobPosting?.title || "Unknown Job"}
                        </p>
                        <p className="text-sm text-gray-500 mt-1">
                          Worker:{" "}
                          {`${contract?.employee?.first_name || ""} ${contract?.employee?.last_name || ""}`.trim() ||
                            "Unknown"}
                        </p>
                        <p className="text-sm text-gray-500">
                          Employer: {contract?.employer?.company_name || "Unknown"}
                        </p>
                      </div>
                      <div className="text-right">
                        <span className="inline-flex px-2.5 py-1 rounded-full text-xs font-medium bg-yellow-100 text-yellow-800">
                          Disputed
                        </span>
                        <p className="text-sm text-gray-500 mt-2">
                          {contract.payment_amount} {contract.payment_currency || "USDC"}
                        </p>
                      </div>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>

          {/* Selected Dispute Details */}
          <div className="bg-white rounded-xl border border-gray-200 p-6">
            <h2 className="text-lg font-semibold text-[#0D3B66] mb-4">
              Dispute Details
            </h2>

            {!selectedContract ? (
              <p className="text-sm text-gray-500">
                Select a disputed contract to view details and resolve.
              </p>
            ) : (
              <div className="space-y-4">
                <ContractCheck key={selectedContract.id} contract={selectedContract} viewer="mediator" />
                <PendingNotice
                  key={`pending-${selectedContract.id}`}
                  contract={selectedContract}
                  viewer="mediator"
                  onChecked={(text, data) => {
                    setMessage(text);
                    if (data.contract.status === "disputed") showResult(data);
                    else removeSelected();
                  }}
                />
                <div>
                  <p className="text-xs uppercase text-gray-400">Job</p>
                  <p className="font-medium text-[#0D3B66]">
                    {selectedContract?.jobPosting?.title || "Unknown"}
                  </p>
                </div>

                <div>
                  <p className="text-xs uppercase text-gray-400">Contract Address</p>
                  {selectedContract.contract_address?.startsWith("0x000000") ? (
                    <p className="text-sm text-gray-500 italic">Mock contract (not on-chain)</p>
                  ) : (
                    <a
                      href={`${BASESCAN_URL}/address/${selectedContract.contract_address}`}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="text-blue-600 hover:underline text-sm flex items-center gap-1"
                    >
                      {selectedContract.contract_address?.slice(0, 10)}...
                      {selectedContract.contract_address?.slice(-8)}
                      <ExternalLink className="h-3 w-3" />
                    </a>
                  )}
                </div>

                <div>
                  <p className="text-xs uppercase text-gray-400">Amount in Escrow</p>
                  <p className="font-medium">
                    {blockchainState?.balance || selectedContract.payment_amount}{" "}
                    {selectedContract.payment_currency || "USDC"}
                  </p>
                </div>

                <div>
                  <p className="text-xs uppercase text-gray-400">Worker</p>
                  <p className="text-sm">
                    {`${selectedContract?.employee?.first_name || ""} ${selectedContract?.employee?.last_name || ""}`.trim()}
                  </p>
                  <p className="text-xs text-gray-500 font-mono">
                    {selectedContract?.employee?.wallet_address?.slice(0, 10)}...
                  </p>
                </div>

                <div>
                  <p className="text-xs uppercase text-gray-400">Employer</p>
                  <p className="text-sm">
                    {selectedContract?.employer?.company_name || "Unknown"}
                  </p>
                </div>

                {blockchainState?.disputeReason && (
                  <div className="bg-yellow-50 border border-yellow-200 rounded-lg p-3">
                    <p className="text-xs uppercase text-yellow-700 font-medium mb-1">
                      Dispute Reason
                    </p>
                    <p className="text-sm text-yellow-800">
                      {blockchainState.disputeReason}
                    </p>
                  </div>
                )}

                {/* Attendance Log — read-only, QR/NFC oracle contracts only */}
                {(() => {
                  const oracles = selectedContract.jobPosting?.selected_oracles || selectedContract.selected_oracles || "";
                  const hasAttendanceOracle = oracles.split(",").map(s => s.trim()).some(o => o === "qr" || o === "nfc");
                  if (!hasAttendanceOracle) return null;
                  return (
                    <div className="border border-gray-200 rounded-lg overflow-hidden">
                      <div className="bg-gray-50 px-3 py-2 flex items-center justify-between border-b border-gray-200">
                        <h4 className="text-xs font-semibold text-gray-600 uppercase tracking-wide">Attendance Log</h4>
                        {presenceEventsLoading && <Loader2 className="h-3 w-3 animate-spin text-gray-400" />}
                      </div>
                      {!presenceEventsLoading && presenceEvents.length === 0 ? (
                        <p className="text-xs text-gray-400 text-center py-4">No clock-in/out events recorded.</p>
                      ) : (
                        <div className="divide-y divide-gray-100 max-h-48 overflow-y-auto">
                          {presenceEvents.map((evt) => (
                            <div key={evt.id} className="px-3 py-2 flex items-center justify-between gap-2 text-xs">
                              <div className="flex items-center gap-1.5 min-w-0">
                                <span className={`px-1.5 py-0.5 rounded-full font-semibold shrink-0 ${evt.event_type === "clock_in" ? "bg-green-100 text-green-700" : "bg-amber-100 text-amber-700"}`}>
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

                <div className="pt-4 border-t border-gray-200">
                  {/* Gas Sponsorship Notice */}
                  <div className="flex items-center gap-2 p-2 bg-green-50 rounded-lg border border-green-100 mb-4">
                    <Zap className="h-4 w-4 text-green-600" />
                    <span className="text-xs text-green-700">Gas fees sponsored — No ETH required</span>
                  </div>

                  <p className="text-sm text-gray-600 mb-4">
                    <AlertTriangle className="inline-block h-4 w-4 text-yellow-500 mr-1" />
                    Your decision is final and will transfer the escrowed funds
                    immediately.
                  </p>

                  {/* Transaction Status */}
                  {txStep !== TxSteps.IDLE && resolving && (
                    <div className="p-2 bg-blue-50 rounded-lg border border-blue-100 text-xs text-blue-700 mb-3">
                      {txMessage || "Processing..."}
                    </div>
                  )}

                  {/* Percentage Slider */}
                  <div className="space-y-4">
                    <div>
                      <div className="flex justify-between text-xs text-gray-500 mb-1">
                        <span>Full refund to employer</span>
                        <span>Full payment to worker</span>
                      </div>
                      <input
                        type="range"
                        min="0"
                        max="100"
                        value={workerPercentage}
                        onChange={(e) => setWorkerPercentage(Number(e.target.value))}
                        disabled={resolving}
                        className="w-full accent-[#0D3B66]"
                      />
                      <div className="flex justify-between mt-2">
                        {[0, 25, 50, 75, 100].map((pct) => (
                          <button
                            key={pct}
                            onClick={() => setWorkerPercentage(pct)}
                            disabled={resolving}
                            className={`text-xs px-2 py-1 rounded ${
                              workerPercentage === pct
                                ? "bg-[#0D3B66] text-white"
                                : "bg-gray-100 text-gray-600 hover:bg-gray-200"
                            }`}
                          >
                            {pct}%
                          </button>
                        ))}
                      </div>
                    </div>

                    {/* Split Preview */}
                    <div className="bg-gray-50 border border-gray-200 rounded-lg p-3 text-sm">
                      <p className="text-xs font-medium text-gray-500 mb-2">Split preview</p>
                      <div className="flex justify-between">
                        <span className="text-gray-700">Worker receives</span>
                        <span className="font-semibold text-green-700">
                          {((parseFloat(blockchainState?.balance || selectedContract.payment_amount || 0) * workerPercentage) / 100).toFixed(2)} USDC
                        </span>
                      </div>
                      <div className="flex justify-between mt-1">
                        <span className="text-gray-700">Employer receives</span>
                        <span className="font-semibold text-blue-700">
                          {(parseFloat(blockchainState?.balance || selectedContract.payment_amount || 0) * (100 - workerPercentage) / 100).toFixed(2)} USDC
                        </span>
                      </div>
                    </div>

                    <button
                      onClick={handleResolve}
                      disabled={resolving || !smartWalletClient || !smartWalletAddress || !!selectedContract.pending_dispute_tx || (blockchainState && blockchainState.state !== ContractState.Disputed)}
                      className="w-full bg-[#0D3B66] text-white py-3 rounded-lg text-sm font-semibold hover:bg-[#0a2f52] transition-colors disabled:opacity-50 disabled:cursor-not-allowed flex items-center justify-center gap-2"
                    >
                      {resolving ? (
                        <>
                          <Loader2 className="h-4 w-4 animate-spin" />
                          {txStep === TxSteps.SIGNING_USEROP ? "Sign in wallet..." : "Processing..."}
                        </>
                      ) : (
                        <>
                          <CheckCircle className="h-4 w-4" />
                          Resolve Dispute ({workerPercentage}% to worker)
                        </>
                      )}
                    </button>
                  </div>
                </div>
              </div>
            )}
          </div>
        </div>
      </main>
    </div>
  );
};

export default MediatorResolution;
