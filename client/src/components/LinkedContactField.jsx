import React from "react";
import { CheckCircle } from "lucide-react";

// An email or phone number taken from the Privy login, shown as verified, or a button
// to link one (Privy verifies it by one-time code). The value is never typed in here:
// the server copies contact details from the verified login, not from the form.
const LinkedContactField = ({ label, value, onLink, onChange, linkLabel }) => (
  <div>
    <label className="block text-sm font-medium text-gray-700 mb-1">{label}</label>
    {value ? (
      <div className="flex items-center justify-between px-3 py-2 bg-gray-50 border border-gray-200 rounded-lg">
        <div className="flex items-center gap-2">
          <span className="text-sm text-gray-800">{value}</span>
          <span className="inline-flex items-center gap-1 text-green-600 text-xs">
            <CheckCircle className="h-4 w-4" />
            Verified
          </span>
        </div>
        {onChange && (
          <button type="button" onClick={onChange} className="text-sm text-[#0d3b66] hover:text-[#EE964B] underline">
            Change
          </button>
        )}
      </div>
    ) : (
      <button
        type="button"
        onClick={onLink}
        className="px-4 py-2 border border-[#0d3b66] text-[#0d3b66] rounded-md hover:bg-[#0d3b66] hover:text-white transition-colors text-sm"
      >
        {linkLabel}
      </button>
    )}
  </div>
);

export default LinkedContactField;
