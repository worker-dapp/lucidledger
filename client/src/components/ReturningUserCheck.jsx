import React, { useState } from "react";

// Asked before a worker creates a profile. Someone who signed up by email and later logs in
// with a phone they never linked is a new person as far as Privy knows, and would end up
// with two profiles and their work history on only one of them (#144). Nothing in the new
// login points to the old one, so the only way to find out is to ask.
const ReturningUserCheck = ({ loginLabel, onNew, onLogout }) => {
  const [returning, setReturning] = useState(false);

  return (
    <div className="space-y-6">
      {loginLabel && (
        <p className="text-gray-600">
          You are logged in with <span className="font-medium text-gray-800 break-all">{loginLabel}</span>.
          There is no account for this login yet.
        </p>
      )}
      {!returning ? (
        <>
          <h2 className="text-xl font-semibold text-[#0D3B66]">Have you used Lucid Ledger before?</h2>
          <div className="flex flex-col sm:flex-row gap-3">
            <button
              type="button"
              onClick={onNew}
              className="px-6 py-3 bg-[#EE964B] text-white rounded-lg font-semibold hover:bg-[#d97b33] transition-colors"
            >
              No, I&apos;m new
            </button>
            <button
              type="button"
              onClick={() => setReturning(true)}
              className="px-6 py-3 border border-[#0D3B66] text-[#0D3B66] rounded-lg font-semibold hover:bg-gray-50 transition-colors"
            >
              Yes, I already have an account
            </button>
          </div>
        </>
      ) : (
        <>
          <h2 className="text-xl font-semibold text-[#0D3B66]">Log in the way you did the first time</h2>
          <p className="text-gray-700">
            Your jobs and pay are on the account you made first, and this login is not connected to it.
            Log out, then log in with the email or phone number you used before.
          </p>
          <div className="flex flex-col sm:flex-row gap-3">
            <button
              type="button"
              onClick={onLogout}
              className="px-6 py-3 bg-[#0D3B66] text-white rounded-lg font-semibold hover:bg-[#0a2f52] transition-colors"
            >
              Log out and try again
            </button>
            <button
              type="button"
              onClick={() => setReturning(false)}
              className="px-6 py-3 border border-gray-300 text-gray-700 rounded-lg hover:bg-gray-50 transition-colors"
            >
              Back
            </button>
          </div>
          <p className="text-sm text-gray-600">
            Can&apos;t get into your old account? Don&apos;t make a new one yet. Write to{" "}
            <a href="mailto:admin@lucidledger.co" className="text-[#0D3B66] underline">admin@lucidledger.co</a>{" "}
            and we will help.
          </p>
        </>
      )}
    </div>
  );
};

export default ReturningUserCheck;
