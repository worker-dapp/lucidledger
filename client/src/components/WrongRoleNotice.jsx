import React from "react";
import { ROLE_LABEL } from "../utils/roles";

// Shown when someone picks a side their login does not belong to (#193).
const WrongRoleNotice = ({ role, wanted, onContinue, onLogout }) => (
  <div className="bg-white rounded-2xl shadow-xl max-w-md w-full p-8 text-center">
    <h2 className="text-2xl font-bold text-[#0D3B66] mb-3">
      This login is registered as {ROLE_LABEL[role]}
    </h2>
    <p className="text-gray-600 mb-6">
      Each login has one role. To use Lucid Ledger as {ROLE_LABEL[wanted]}, log out and use a
      different login, with its own email and phone.
    </p>
    <button
      type="button"
      onClick={onContinue}
      className="w-full px-4 py-3 bg-[#EE964B] text-white rounded-lg font-bold hover:bg-[#d97b33] transition-colors mb-3"
    >
      Continue as {ROLE_LABEL[role]}
    </button>
    <button
      type="button"
      onClick={onLogout}
      className="w-full px-4 py-2 text-[#0D3B66] border border-[#0D3B66] rounded-lg font-medium hover:bg-gray-50 transition-colors"
    >
      Log out
    </button>
  </div>
);

export default WrongRoleNotice;
