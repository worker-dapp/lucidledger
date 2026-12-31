import { useState } from "react";
import { AlertTriangle, CheckCircle, HelpCircle } from "lucide-react";
import apiService from "../services/api";
import { verificationText } from "../utils/verification";
import { notGenuine } from "../utils/terms";

const LABELS = {
  pay: "Pay (USDC)",
  worker: "Worker's wallet",
  employer: "Employer's wallet",
  job: "Job number",
  verification: "How work is verified",
};

const ADVICE = {
  worker: "Ask your employer about this before you start work. You can also raise a dispute.",
  employer: "The worker sees this warning too. Please contact them and support to put it right.",
  mediator: "Take this into account when deciding the dispute.",
};

const NOT_GENUINE_ADVICE = {
  worker: "Please contact us before you do any more work, and keep your messages and records. The button to report this contract is with its details.",
  employer: "The worker sees a warning about this too. If you think this is a mistake, please contact support.",
  mediator: "Don't rely on what this contract shows on the blockchain.",
};

const show = (field, value) => {
  if (!value) return "None";
  return field === "verification" ? verificationText(value) : value;
};

const WithdrawnNotice = ({ date, viewer }) => (
  <div className="mb-2 bg-amber-50 border border-amber-300 rounded-lg p-3 text-sm text-amber-900">
    <strong>This offer was withdrawn on {new Date(date).toLocaleDateString()}, but the contract was still funded.</strong>{" "}
    {viewer === "worker"
      ? "The money is locked in this contract. Check with your employer before you start work."
      : "The money is locked in this contract, so it stays on record."}
  </div>
);

const ContractCheck = ({ contract, viewer }) => (
  <>
    {contract.offer_withdrawn_at && <WithdrawnNotice date={contract.offer_withdrawn_at} viewer={viewer} />}
    <TermsCheck contract={contract} viewer={viewer} />
  </>
);

// Whether the contract on the blockchain matches the offer the worker signed, as checked by the
// server. "Couldn't check" must never look like a match. Give it key={contract id}.
const TermsCheck = ({ contract, viewer }) => {
  const [updated, setUpdated] = useState(null);
  const [checking, setChecking] = useState(false);
  const { terms_check: result, terms_check_details: details } = updated || contract;

  // Contracts from before signed offers were kept have nothing to compare with.
  if (!result && !contract.signed_offer_id) return null;

  const checkNow = async () => {
    setChecking(true);
    try {
      const response = await apiService.checkContractTerms(contract.id);
      setUpdated(response.data);
    } catch (error) {
      alert(error.message || "Couldn't check the contract. Please try again.");
    } finally {
      setChecking(false);
    }
  };

  if (result === "matches") {
    return (
      <div className="bg-green-50 border border-green-200 rounded-lg p-3 text-sm text-green-800 flex items-start gap-2">
        <CheckCircle className="h-4 w-4 mt-0.5 flex-shrink-0" />
        <span>
          <strong>Matches the signed offer.</strong> We checked the pay, wallets, job and work verification on the blockchain.
        </span>
      </div>
    );
  }

  if (notGenuine({ terms_check: result, terms_check_details: details })) {
    return (
      <div className="bg-red-50 border-2 border-red-400 rounded-lg p-4 text-sm text-gray-700">
        <p className="font-semibold text-red-800 text-base flex items-center gap-2">
          <AlertTriangle className="h-5 w-5 flex-shrink-0" />
          Warning: this contract may not be genuine
        </p>
        <p className="mt-2">
          It does not appear to have been created through Lucid Ledger, so we can't confirm that{" "}
          {viewer === "worker" ? "your pay is protected" : "the worker's pay is protected"}.
        </p>
        <p className="mt-2">{NOT_GENUINE_ADVICE[viewer]}</p>
      </div>
    );
  }

  if (result === "differs") {
    const terms = details?.differences || [];
    return (
      <div className="bg-red-50 border-2 border-red-400 rounded-lg p-4 text-sm text-gray-700">
        <p className="font-semibold text-red-800 text-base flex items-center gap-2">
          <AlertTriangle className="h-5 w-5 flex-shrink-0" />
          This contract does not match the signed offer
        </p>
        <dl className="mt-3 space-y-2">
          {terms.map(({ field, signed, actual }) => (
            <div key={field} className="bg-white border border-red-200 rounded-lg p-3">
              <dt className="font-semibold text-[#0D3B66]">{LABELS[field] || field}</dt>
              <dd className="mt-1 break-all"><span className="text-gray-500">Signed: </span>{show(field, signed)}</dd>
              <dd className="mt-1 break-all font-semibold">
                <span className="font-normal text-gray-500">In the contract: </span>{show(field, actual)}
              </dd>
            </div>
          ))}
        </dl>
        <p className="mt-3">{ADVICE[viewer]}</p>
      </div>
    );
  }

  const nothingSigned = details?.reason === "no_signed_offer";
  return (
    <div className="bg-amber-50 border border-amber-300 rounded-lg p-3 text-sm text-amber-900 flex items-start gap-2">
      <HelpCircle className="h-4 w-4 mt-0.5 flex-shrink-0" />
      <div>
        <p>
          <strong>Not confirmed.</strong>{" "}
          {nothingSigned
            ? "There is no signed offer on record to compare this contract with."
            : "We haven't been able to check that this contract matches the signed offer."}
        </p>
        {!nothingSigned && (
          <button onClick={checkNow} disabled={checking} className="mt-1 font-semibold underline disabled:opacity-50">
            {checking ? "Checking..." : "Check now"}
          </button>
        )}
      </div>
    </div>
  );
};

export default ContractCheck;
