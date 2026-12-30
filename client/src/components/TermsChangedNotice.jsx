import { TERM_LABELS } from "../utils/terms";
import { verificationText } from "../utils/verification";

const show = (field, value) => {
  if (!value) return "Not specified";
  return field === "workVerification" ? verificationText(value) : value;
};

// What changed in a job's terms. With `onConfirm` (offers), it has a box to tick before signing;
// the server also refuses a signature without it.
const TermsChangedNotice = ({ title, beforeLabel, changes, confirmed, onConfirm }) => {
  if (!changes?.length) return null;

  return (
    <div className="bg-amber-50 border-2 border-amber-400 rounded-lg p-4 text-sm text-gray-700">
      <p className="font-semibold text-amber-900 text-base">
        {title}
      </p>
      <dl className="mt-3 space-y-3">
        {changes.map(({ field, before, after }) => (
          <div key={field} className="bg-white border border-amber-200 rounded-lg p-3">
            <dt className="font-semibold text-[#0D3B66]">{TERM_LABELS[field] || field}</dt>
            <dd className="mt-1 whitespace-pre-line break-words">
              <span className="text-gray-500">{beforeLabel}: </span>{show(field, before)}
            </dd>
            <dd className="mt-1 whitespace-pre-line break-words font-semibold">
              <span className="font-normal text-gray-500">Now: </span>{show(field, after)}
            </dd>
          </div>
        ))}
      </dl>
      {onConfirm && (
        <label className="mt-3 flex items-start gap-2 cursor-pointer">
          <input
            type="checkbox"
            checked={confirmed}
            onChange={(e) => onConfirm(e.target.checked)}
            className="mt-0.5"
          />
          <strong>I have read these changes and still want this job.</strong>
        </label>
      )}
    </div>
  );
};

export default TermsChangedNotice;
