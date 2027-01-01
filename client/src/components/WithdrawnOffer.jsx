/** Shown on a job whose signed offer the employer took back: why, and whether to apply again. */
const WithdrawnOffer = ({ job, processing, onApply }) => (
  <div className="w-full space-y-3">
    <div className="bg-orange-50 border border-orange-200 rounded-lg p-4 text-sm text-orange-900 space-y-2 break-words">
      <p>
        <strong>The employer withdrew this offer after you signed it.</strong> No contract was funded, so there
        is no job to start.
      </p>
      {job.withdrawal_reason && <p><strong>Their reason:</strong> {job.withdrawal_reason}</p>}
      {job.status !== "active" && <p>This job is no longer open, so you can&apos;t apply again.</p>}
    </div>
    {job.status === "active" && (
      <button
        onClick={onApply}
        disabled={processing}
        className="w-full py-3 px-4 sm:px-6 rounded-lg font-semibold transition-all text-sm sm:text-base bg-[#EE964B] text-white hover:bg-[#d97b33] disabled:opacity-50"
      >
        {processing ? "Processing..." : "Apply again"}
      </button>
    )}
  </div>
);

export default WithdrawnOffer;
