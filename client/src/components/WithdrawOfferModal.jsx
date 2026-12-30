import { useState } from "react";
import apiService from "../services/api";

const MAX_REASON = 500; // the server's limit too

// An employer takes back an offer the worker has signed, before it is funded.
const WithdrawOfferModal = ({ application, onClose, onWithdrawn }) => {
  const [reason, setReason] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const worker = `${application.employee?.first_name || ""} ${application.employee?.last_name || ""}`.trim() || "this worker";

  const withdraw = async () => {
    setSaving(true);
    setError("");
    try {
      await apiService.withdrawOffer(application.id, reason.trim());
      onWithdrawn(`Offer to ${worker} withdrawn.`);
    } catch (err) {
      setError(err.message || "Couldn't withdraw the offer. Please try again.");
      setSaving(false);
    }
  };

  return (
    <div className="fixed inset-0 bg-black/40 z-50 flex items-center justify-center p-4">
      <div role="dialog" aria-modal="true" aria-labelledby="withdraw-title" className="bg-white rounded-xl shadow-lg max-w-md w-full p-6">
        <h3 id="withdraw-title" className="text-lg font-semibold text-[#0D3B66]">Withdraw this offer?</h3>
        <p className="mt-2 text-sm text-gray-600">
          {worker} has already signed the offer for <strong>{application.job?.title || "this job"}</strong>. If you
          withdraw it, it can&apos;t be funded. The worker will be told, and can apply again if the job is still open.
        </p>
        <label className="block mt-4 text-sm font-medium text-gray-700">
          Reason (the worker will see this)
          <textarea
            value={reason}
            onChange={(e) => setReason(e.target.value)}
            maxLength={MAX_REASON}
            rows={3}
            autoFocus
            className="mt-1 w-full rounded-lg border border-gray-200 p-3 text-sm focus:outline-none focus:ring-2 focus:ring-[#EE964B]"
          />
        </label>
        {error && <p className="mt-2 text-sm text-red-600">{error}</p>}
        <div className="mt-4 flex justify-end gap-3">
          <button onClick={onClose} disabled={saving} className="px-4 py-2 rounded-lg text-sm bg-gray-100 text-gray-700 hover:bg-gray-200 disabled:opacity-50">
            Keep offer
          </button>
          <button
            onClick={withdraw}
            disabled={saving || !reason.trim()}
            className="px-4 py-2 rounded-lg text-sm font-semibold bg-red-600 text-white hover:bg-red-700 disabled:opacity-50 disabled:cursor-not-allowed"
          >
            {saving ? "Withdrawing..." : "Withdraw offer"}
          </button>
        </div>
      </div>
    </div>
  );
};

export default WithdrawOfferModal;
