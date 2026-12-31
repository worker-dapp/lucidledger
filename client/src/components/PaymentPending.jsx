import { useState } from "react";
import { Clock } from "lucide-react";
import apiService from "../services/api";

const TEXT = {
  worker: "Your employer says they paid you, but we couldn't confirm it on the blockchain yet. This contract stays open, and you can still raise a dispute.",
  employer: "We couldn't confirm your payment on the blockchain yet. The contract stays open until we can. You don't need to pay again.",
};

// A payment the employer reported that the server hasn't been able to confirm. Give it
// key={contract id}. `onChecked(message, { contract, payment })` runs once there is a definite answer.
const PaymentPending = ({ contract, viewer, onChecked }) => {
  const [checking, setChecking] = useState(false);
  const [message, setMessage] = useState("");

  if (!contract.pending_payment_tx) return null;

  const checkAgain = async () => {
    setChecking(true);
    setMessage("");
    try {
      const { data } = await apiService.checkPendingPayment(contract.id);
      if (data.result === "waiting") {
        setMessage("Still not confirmed. Please try again in a few minutes.");
      } else if (data.result === "paid") {
        onChecked("Payment confirmed. This contract is now completed.", data);
      } else {
        onChecked(`Error: this payment could not be confirmed. The contract is ${data.contract.status}.`, data);
      }
    } catch (error) {
      if (error.code === "NOT_PAID") onChecked(`Error: ${error.message}`, { contract: { ...contract, pending_payment_tx: null } });
      else setMessage(error.message || "Couldn't check the payment. Please try again.");
    } finally {
      setChecking(false);
    }
  };

  return (
    <div className="bg-amber-50 border border-amber-300 rounded-lg p-3 text-sm text-amber-900 flex items-start gap-2">
      <Clock className="h-4 w-4 mt-0.5 flex-shrink-0" />
      <div>
        <p><strong>Payment waiting to be confirmed.</strong> {TEXT[viewer]}</p>
        {message && <p className="mt-1">{message}</p>}
        <button onClick={checkAgain} disabled={checking} className="mt-1 font-semibold underline disabled:opacity-50">
          {checking ? "Checking..." : "Check again"}
        </button>
      </div>
    </div>
  );
};

export default PaymentPending;
