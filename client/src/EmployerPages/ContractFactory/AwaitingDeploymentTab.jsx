import React, { useEffect, useMemo, useState } from "react";
import { ExternalLink, Rocket, AlertCircle, CheckCircle, Loader2, Zap } from "lucide-react";
import { parseUnits } from "viem";
import apiService from "../../services/api";
import {
  getUSDCBalance,
  deployBatchViaFactory,
  checkFactoryConfiguration,
} from "../../contracts/deployViaFactory";
import { TxSteps, checkAAConfiguration, parseAAError } from "../../contracts/aaClient";
import { useAuth } from "../../hooks/useAuth";
import ContractCheck from "../../components/ContractCheck";
import WithdrawOfferModal from "../../components/WithdrawOfferModal";
import { verificationText } from "../../utils/verification";

const USDC_DECIMALS = 6;

// Oracle types currently registered on-chain; the factory refuses any other. Expand this list
// as new oracles are deployed.
const REGISTERED_ORACLE_TYPES = ["manual", "qr", "nfc"];

// Contracts are funded from `signed_terms`, which the server reads from the offer the worker
// signed, never from the job or profile as they are now. Why this one can't be, or null.
const deploymentProblem = (terms) => {
  if (!terms) return "No signed offer on record";
  if (!(Number(terms.amount) > 0)) return "No pay in the signed offer";
  const unsupported = terms.verification.filter((type) => !REGISTERED_ORACLE_TYPES.includes(type));
  if (unsupported.length > 0) return `Can't be verified yet: ${verificationText(unsupported.join(","))}`;
  return null;
};

// Deployment step messages for UI
const stepMessages = {
  [TxSteps.IDLE]: "",
  [TxSteps.PREPARING_USEROP]: "Preparing transaction...",
  [TxSteps.SIGNING_USEROP]: "Sign in your wallet...",
  [TxSteps.SUBMITTING_USEROP]: "Submitting to network (gas-free)...",
  [TxSteps.CONFIRMING]: "Waiting for blockchain confirmation...",
  [TxSteps.SUCCESS]: "Deployment complete!",
  [TxSteps.ERROR]: "Deployment failed",
};

const AwaitingDeploymentTab = ({ employerId }) => {
  const { smartWalletClient, smartWalletAddress } = useAuth();
  const [applications, setApplications] = useState([]);
  const [loading, setLoading] = useState(true);
  const [selectedIds, setSelectedIds] = useState(new Set());
  const [message, setMessage] = useState("");
  const [withdrawing, setWithdrawing] = useState(null); // the application whose offer is being withdrawn
  const [deploymentStep, setDeploymentStep] = useState(TxSteps.IDLE);
  const [deploymentMessage, setDeploymentMessage] = useState("");
  const [deploymentError, setDeploymentError] = useState("");
  const [currentDeployingId, setCurrentDeployingId] = useState(null);
  const [deployedContracts, setDeployedContracts] = useState([]);
  // Set once the contracts are funded: from then on, trying again would pay twice.
  const [fundsMoved, setFundsMoved] = useState(false);
  const [configValid, setConfigValid] = useState(true);
  const [configMissing, setConfigMissing] = useState([]);
  const [aaConfigValid, setAaConfigValid] = useState(true);

  // Check configuration on mount
  useEffect(() => {
    const config = checkFactoryConfiguration();
    setConfigValid(config.valid);
    setConfigMissing(config.missing);

    const aaConfig = checkAAConfiguration({ smartWalletClient });
    setAaConfigValid(aaConfig.valid);
    if (!aaConfig.valid) {
      setConfigMissing((prev) => [...prev, ...aaConfig.missing]);
    }
  }, [smartWalletClient]);

  const fetchSignedApplications = async () => {
    if (!employerId) {
      setLoading(false);
      return;
    }

    setLoading(true);
    setMessage("");
    try {
      const response = await apiService.getApplicationsByEmployer("signed");
      setApplications(response?.data || []);
    } catch (error) {
      setMessage(error.message || "Failed to load signed applications.");
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    fetchSignedApplications();
    // eslint-disable-next-line react-hooks/exhaustive-deps -- loads on employer change by design; fetch fn identity is stable
  }, [employerId]);

  const toggleSelect = (id) => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) {
        next.delete(id);
      } else {
        next.add(id);
      }
      return next;
    });
  };

  const handleWithdrawn = async (text) => {
    setSelectedIds((prev) => new Set([...prev].filter((id) => id !== withdrawing.id)));
    setWithdrawing(null);
    await fetchSignedApplications();
    setMessage(text);
  };

  const deployable = applications.filter((app) => !deploymentProblem(app.signed_terms));

  const handleSelectAll = () => {
    if (selectedIds.size === deployable.length) {
      setSelectedIds(new Set());
      return;
    }
    setSelectedIds(new Set(deployable.map((app) => app.id)));
  };

  const handleStatusChange = ({ step, message }) => {
    setDeploymentStep(step);
    setDeploymentMessage(message);
  };

  /**
   * Validate applications and build deployment configurations.
   * Returns array of valid deployments for batch deployment.
   */
  const validateAndBuildDeployments = (selectedApps) => {
    const deployments = [];

    for (let i = 0; i < selectedApps.length; i++) {
      const app = selectedApps[i];
      const job = app.job;
      const employee = app.employee;
      const terms = app.signed_terms;

      if (!job || !employee) {
        throw new Error(`Application ${app.id}: Missing job or employee data`);
      }

      const problem = deploymentProblem(terms);
      if (problem) {
        throw new Error(`${employee.first_name} ${employee.last_name}, ${job.title}: ${problem}. Nothing was deployed.`);
      }

      deployments.push({
        applicationId: app.id,
        workerAddress: terms.worker,
        paymentAmountUSD: terms.amount,
        jobId: terms.jobId,
        oracleTypes: terms.verification,
        job,
        employee,
      });
    }

    return deployments;
  };

  const deploySelected = async () => {
    if (selectedIds.size === 0) {
      setMessage("Select at least one contract to deploy.");
      return;
    }

    if (!configValid || !aaConfigValid) {
      setMessage("Configuration incomplete. Check environment variables.");
      return;
    }

    if (!smartWalletClient || !smartWalletAddress) {
      setMessage("Please connect your wallet first.");
      return;
    }

    setMessage("");
    setDeploymentError("");
    setDeployedContracts([]);
    setFundsMoved(false);
    setDeploymentStep(TxSteps.PREPARING_USEROP);
    setDeploymentMessage("Preparing deployment...");

    try {
      // Load them again just before money moves: another tab may have deployed one of these,
      // and the server would refuse to record a second contract after it was funded.
      setDeploymentMessage("Validating applications...");
      const current = await apiService.getApplicationsByEmployer("signed");
      const selectedApps = (current?.data || []).filter((app) => selectedIds.has(app.id));
      if (selectedApps.length !== selectedIds.size) {
        throw new Error("One or more of these offers has already been deployed or has changed. Nothing was deployed.");
      }
      const deployments = validateAndBuildDeployments(selectedApps);

      // Calculate total USDC needed
      const totalUSDC = deployments.reduce((sum, d) => sum + Number(d.paymentAmountUSD), 0);

      // Check USDC balance
      setDeploymentMessage("Checking USDC balance...");
      const balance = await getUSDCBalance(smartWalletAddress);
      const requiredAmount = parseUnits(totalUSDC.toString(), USDC_DECIMALS);

      if (balance.raw < requiredAmount) {
        throw new Error(
          `Insufficient USDC. Have: ${balance.formatted} USDC, Need: ${totalUSDC} USDC. ` +
            `Get testnet USDC at https://faucet.circle.com/`
        );
      }

      // Mark all as deploying
      setCurrentDeployingId("batch");
      setDeploymentMessage(`Deploying ${deployments.length} contract(s)...`);

      // Single batch deployment (one wallet signature for all contracts)
      const result = await deployBatchViaFactory({
        smartWalletClient,
        deployments,
        onStatusChange: handleStatusChange,
      });

      setFundsMoved(true);

      // Save all contracts to database
      const deployedResults = [];
      const notSaved = [];
      for (let i = 0; i < deployments.length; i++) {
        const deployment = deployments[i];
        const contractAddress = result.contractAddresses[i];

        let recorded;
        try {
          recorded = await apiService.createDeployedContract({
            job_posting_id: deployment.jobId,
            employee_id: deployment.employee.id,
            employer_id: deployment.job.employer_id,
            contract_address: contractAddress,
            payment_amount: deployment.paymentAmountUSD,
            payment_currency: "USDC",
            status: "active",
            contract_version: 2,
            verification_status: "pending",
            deployment_tx_hash: result.txHash,
          });
        } catch (error) {
          // The contract is already funded on-chain, so keep going and show its address.
          console.error("Contract deployed but not saved:", contractAddress, error);
          notSaved.push(`${contractAddress} (${error.message})`);
          continue;
        }

        deployedResults.push({
          applicationId: deployment.applicationId,
          workerName: `${deployment.employee?.first_name || ""} ${deployment.employee?.last_name || ""}`.trim(),
          contractAddress,
          contract: recorded.data,
          txHash: result.txHash,
          basescanUrl: `${import.meta.env.VITE_BASESCAN_URL || 'https://base-sepolia.blockscout.com'}/address/${contractAddress}`,
        });
      }

      setDeployedContracts(deployedResults);
      if (notSaved.length > 0) {
        throw new Error(
          `${notSaved.length} contract(s) were deployed and funded but could not be saved. ` +
            `Please keep this message and contact support: ${notSaved.join("; ")}. Transaction: ${result.txHash}`
        );
      }
      setDeploymentStep(TxSteps.SUCCESS);
      setDeploymentMessage(
        `Successfully deployed ${deployments.length} contract(s) with a single signature!`
      );
    } catch (error) {
      console.error("Deployment error:", error);
      setDeploymentStep(TxSteps.ERROR);
      setDeploymentError(parseAAError(error));
    } finally {
      setCurrentDeployingId(null);
      setSelectedIds(new Set());
      await fetchSignedApplications();
    }
  };

  const resetDeploymentState = () => {
    setDeploymentStep(TxSteps.IDLE);
    setDeploymentMessage("");
    setDeploymentError("");
    setDeployedContracts([]);
  };

  const signedCount = useMemo(() => applications.length, [applications.length]);

  if (loading) {
    return (
      <div className="flex items-center justify-center py-12 text-gray-600">
        Loading signed contracts...
      </div>
    );
  }

  // Configuration warning
  if (!configValid || !aaConfigValid) {
    return (
      <div className="bg-amber-50 border border-amber-200 rounded-xl p-6">
        <div className="flex items-start gap-3">
          <AlertCircle className="h-6 w-6 text-amber-600 flex-shrink-0 mt-0.5" />
          <div>
            <h3 className="font-semibold text-amber-800">Blockchain Configuration Required</h3>
            <p className="text-sm text-amber-700 mt-1">
              The following environment variables must be set to enable contract deployment:
            </p>
            <ul className="list-disc list-inside text-sm text-amber-700 mt-2">
              {configMissing.map((key) => (
                <li key={key}>{key}</li>
              ))}
            </ul>
            <p className="text-sm text-amber-700 mt-3">
              See the setup documentation for Base Sepolia testnet configuration.
            </p>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div>
      <div className="flex flex-col lg:flex-row lg:items-center lg:justify-between gap-4 mb-6">
        <div>
          <h2 className="text-2xl font-semibold text-[#0D3B66]">Awaiting Deployment</h2>
          <p className="text-sm text-gray-500">
            Signed offers ready for blockchain deployment on Base Sepolia. Each contract is funded
            on the terms the worker signed.
          </p>
        </div>
        <div className="flex items-center gap-2 text-sm text-gray-600">
          <Rocket className="h-4 w-4 text-purple-600" />
          {signedCount} signed contracts
        </div>
      </div>

      {/* Gas Sponsorship Banner */}
      <div className="mb-6 bg-green-50 border border-green-200 rounded-xl p-3 flex items-center gap-3">
        <Zap className="h-5 w-5 text-green-600" />
        <div className="text-sm">
          <span className="font-medium text-green-800">Gas fees sponsored</span>
          <span className="text-green-700"> — No ETH required for contract deployment!</span>
        </div>
      </div>

      {/* Deployment Progress */}
      {deploymentStep !== TxSteps.IDLE && deploymentStep !== TxSteps.SUCCESS && (
        <div className="mb-6 bg-blue-50 border border-blue-200 rounded-xl p-4">
          <div className="flex items-center gap-3">
            {deploymentStep === TxSteps.ERROR ? (
              <AlertCircle className="h-5 w-5 text-red-600" />
            ) : (
              <Loader2 className="h-5 w-5 text-blue-600 animate-spin" />
            )}
            <div className="flex-1">
              <p className="font-medium text-blue-800">
                {deploymentStep === TxSteps.ERROR
                  ? fundsMoved ? "Deployed, but something went wrong afterwards" : "Something went wrong"
                  : deploymentMessage || stepMessages[deploymentStep]}
              </p>
              {deploymentStep === TxSteps.SIGNING_USEROP && (
                <p className="text-sm text-blue-600 mt-1">
                  Check your wallet for a signature request
                </p>
              )}
              {deploymentError && (
                <p className="text-sm text-red-600 mt-1">{deploymentError}</p>
              )}
            </div>
          </div>
          {deploymentStep === TxSteps.ERROR && (
            <button
              onClick={resetDeploymentState}
              className="mt-3 text-sm text-blue-600 hover:text-blue-800"
            >
              {fundsMoved ? "Dismiss" : "Dismiss and try again"}
            </button>
          )}
        </div>
      )}

      {/* Deployment Success */}
      {deploymentStep === TxSteps.SUCCESS && deployedContracts.length > 0 && (
        <div className="mb-6 bg-green-50 border border-green-200 rounded-xl p-4">
          <div className="flex items-start gap-3">
            <CheckCircle className="h-5 w-5 text-green-600 mt-0.5" />
            <div className="flex-1">
              <p className="font-medium text-green-800">
                {deployedContracts.length} contract(s) deployed successfully!
              </p>
              <p className="text-sm text-green-600 mt-1">
                Gas fees were sponsored — no ETH was spent.
              </p>
              <div className="mt-3 space-y-2">
                {deployedContracts.map((contract) => (
                  <div key={contract.applicationId} className="bg-white rounded-lg p-3 border border-green-100 space-y-2">
                    <div className="flex items-center justify-between text-sm">
                      <span className="text-gray-700">{contract.workerName}</span>
                      <a
                        href={contract.basescanUrl}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="flex items-center gap-1 text-blue-600 hover:text-blue-800"
                      >
                        View on-chain
                        <ExternalLink className="h-3 w-3" />
                      </a>
                    </div>
                    <ContractCheck contract={contract.contract} viewer="employer" />
                  </div>
                ))}
              </div>
              <button
                onClick={resetDeploymentState}
                className="mt-3 text-sm text-green-600 hover:text-green-800"
              >
                Dismiss
              </button>
            </div>
          </div>
        </div>
      )}

      <div className="bg-white rounded-xl border border-gray-200 overflow-hidden">
        <div className="p-4 border-b border-gray-200 flex items-center justify-between text-sm text-gray-600">
          <label className="flex items-center gap-2">
            <input
              type="checkbox"
              checked={selectedIds.size === deployable.length && deployable.length > 0}
              onChange={handleSelectAll}
              className="rounded border-gray-300 text-purple-600 focus:ring-purple-500"
            />
            Select all
          </label>
          <span>{selectedIds.size} selected</span>
        </div>

        <div className="overflow-x-auto">
          <table className="min-w-full text-sm">
            <thead className="bg-gray-50 text-gray-500">
              <tr>
                <th className="text-left font-medium px-6 py-3">Worker</th>
                <th className="text-left font-medium px-6 py-3">Role</th>
                <th className="text-left font-medium px-6 py-3">Signed</th>
                <th className="text-left font-medium px-6 py-3">Signed Pay</th>
                <th className="text-left font-medium px-6 py-3">Wallet</th>
                <th className="px-6 py-3"><span className="sr-only">Actions</span></th>
              </tr>
            </thead>
            <tbody>
              {applications.map((application) => {
                const employee = application.employee;
                const job = application.job;
                const isDeploying = currentDeployingId === application.id;
                const terms = application.signed_terms;
                const problem = deploymentProblem(terms);

                return (
                  <tr
                    key={application.id}
                    className={`border-t border-gray-100 ${isDeploying ? "bg-blue-50" : ""}`}
                  >
                    <td className="px-6 py-4">
                      <label className="flex items-center gap-3">
                        <input
                          type="checkbox"
                          checked={selectedIds.has(application.id)}
                          onChange={() => toggleSelect(application.id)}
                          disabled={Boolean(problem) || isDeploying}
                          className="rounded border-gray-300 text-purple-600 focus:ring-purple-500 disabled:opacity-50"
                        />
                        <div>
                          <div className="font-medium text-[#0D3B66]">
                            {employee?.first_name || "Unknown"} {employee?.last_name || ""}
                            {isDeploying && (
                              <Loader2 className="inline-block ml-2 h-4 w-4 animate-spin text-blue-600" />
                            )}
                          </div>
                          <div className="text-xs text-gray-400">{employee?.email || ""}</div>
                        </div>
                      </label>
                    </td>
                    <td className="px-6 py-4 text-gray-700">{job?.title || "--"}</td>
                    <td className="px-6 py-4 text-gray-700">
                      {application.offer_accepted_at
                        ? new Date(application.offer_accepted_at).toLocaleDateString()
                        : "--"}
                    </td>
                    <td className="px-6 py-4 text-gray-700">
                      {terms?.pay || "--"}
                    </td>
                    <td className="px-6 py-4">
                      {problem ? (
                        <span className="text-xs text-amber-700">{problem}</span>
                      ) : (
                        <span className="text-xs text-gray-500 font-mono">
                          {terms.worker.slice(0, 6)}...{terms.worker.slice(-4)}
                        </span>
                      )}
                    </td>
                    <td className="px-6 py-4 text-right">
                      <button
                        onClick={() => setWithdrawing(application)}
                        disabled={currentDeployingId !== null}
                        className="text-xs font-semibold text-red-600 hover:underline whitespace-nowrap disabled:opacity-50 disabled:cursor-not-allowed"
                      >
                        Withdraw offer
                      </button>
                    </td>
                  </tr>
                );
              })}
              {applications.length === 0 && (
                <tr>
                  <td colSpan={6} className="px-6 py-6 text-center text-gray-500">
                    No signed contracts awaiting deployment.
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>

        <div className="p-4 border-t border-gray-200 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
          <div className="text-xs text-gray-500">
            <p>Contracts deploy to Base Sepolia with USDC escrow.</p>
            <p className="mt-1">
              Need testnet USDC?{" "}
              <a
                href="https://faucet.circle.com/"
                target="_blank"
                rel="noopener noreferrer"
                className="text-blue-600 hover:underline"
              >
                Circle Faucet
              </a>
            </p>
          </div>
          <button
            onClick={deploySelected}
            disabled={selectedIds.size === 0 || deploymentStep !== TxSteps.IDLE || !smartWalletClient || !smartWalletAddress}
            className="bg-purple-600 text-white px-4 py-2 rounded-lg text-sm font-semibold hover:bg-purple-700 transition-colors disabled:opacity-50 disabled:cursor-not-allowed flex items-center gap-2"
          >
            <Rocket className="h-4 w-4" />
            Deploy to Blockchain
          </button>
        </div>
      </div>

      {message && <p className="mt-4 text-sm text-amber-700">{message}</p>}

      {withdrawing && (
        <WithdrawOfferModal
          application={withdrawing}
          onClose={() => setWithdrawing(null)}
          onWithdrawn={handleWithdrawn}
        />
      )}
    </div>
  );
};

export default AwaitingDeploymentTab;
