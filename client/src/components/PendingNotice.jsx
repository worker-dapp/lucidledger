import { useState } from "react";
import { Clock } from "lucide-react";
import apiService from "../services/api";

const DISPUTE = {
  title: "Dispute waiting to be confirmed.",
  worker: "We couldn't confirm it on the blockchain yet. We'll show it as disputed once we can.",
  employer: "A dispute was reported on this contract, but we couldn't confirm it on the blockchain yet.",
};
const DECISION = {
  title: "Decision waiting to be confirmed.",
  worker: "The mediator reported a decision, but we couldn't confirm it on the blockchain yet.",
  employer: "The mediator reported a decision, but we couldn't confirm it on the blockchain yet.",
  mediator: "We couldn't confirm your decision on the blockchain yet. You don't need to submit it again.",
};
const PAYMENT = {
  title: "Payment waiting to be confirmed.",
  worker: "Your employer says they paid you, but we couldn't confirm it on the blockchain yet. This contract stays open, and you can still raise a dispute.",
  employer: "We couldn't confirm your payment on the blockchain yet. The contract stays open until we can. You don't need to pay again.",
};

const noun = { [PAYMENT.title]: "payment", [DISPUTE.title]: "dispute", [DECISION.title]: "decision" };

// Something reported on a contract that the server hasn't been able to confirm. Give it
// key={contract id}. `onChecked(message, { contract, payment })` runs once there is a definite answer.
const PendingNotice = ({ contract, viewer, onChecked }) => {
  const [checking, setChecking] = useState(false);
  const [message, setMessage] = useState("");

  const isDispute = !!contract.pending_dispute_tx;
  if (!isDispute && !contract.pending_payment_tx) return null;
  const text = !isDispute ? PAYMENT : contract.status === "disputed" ? DECISION : DISPUTE;

  const checkAgain = async () => {
    setChecking(true);
    setMessage("");
    try {
      const { data } = isDispute
        ? await apiService.checkPendingDispute(contract.id)
        : await apiService.checkPendingPayment(contract.id);
      if (data.result === "waiting") {
        setMessage("Still not confirmed. Please try again in a few minutes.");
      } else {
        // "none" means the other side checked first; the contract says how it ended.
        onChecked(`This ${noun[text.title]} has been checked. The contract is now ${data.contract.status}.`, data);
      }
    } catch (error) {
      if (error.code) {
        onChecked(`Error: ${error.message}`, { contract: { ...contract, pending_payment_tx: null, pending_dispute_tx: null } });
      } else {
        setMessage(error.message || "Couldn't check this. Please try again.");
      }
    } finally {
      setChecking(false);
    }
  };

  return (
    <div className="bg-amber-50 border border-amber-300 rounded-lg p-3 text-sm text-amber-900 flex items-start gap-2">
      <Clock className="h-4 w-4 mt-0.5 flex-shrink-0" />
      <div>
        <p><strong>{text.title}</strong> {text[viewer]}</p>
        {message && <p className="mt-1">{message}</p>}
        <button onClick={checkAgain} disabled={checking} className="mt-1 font-semibold underline disabled:opacity-50">
          {checking ? "Checking..." : "Check again"}
        </button>
      </div>
    </div>
  );
};

export default PendingNotice;
