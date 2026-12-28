import React, { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { CheckCircle, LogIn, Scale, XCircle } from "lucide-react";
import { useAuth } from "../hooks/useAuth";
import apiService from "../services/api";
import logo from "../assets/Android.png";
import LogoutButton from "../components/LogoutButton";
import LinkedContactField from "../components/LinkedContactField";

// Where a mediator invitation link lands. Accepting binds the role to whichever login is
// open, so the page always says which login that is. The token is in the URL fragment,
// which the browser never sends to a server by itself.
const readToken = () => new URLSearchParams(window.location.hash.slice(1)).get("token") || "";

const MediatorInvitation = () => {
  const [linkMessage, setLinkMessage] = useState("");
  const { user, isAuthenticated, isLoading, login, smartWalletAddress, linkEmail, linkPhone } = useAuth({
    onSuccess: () => setLinkMessage(""),
    onError: (error) => {
      console.error("Link account error:", error);
      setLinkMessage("That could not be linked. If it already belongs to another login, use a different one, or log out and log in with that login instead.");
    },
  });
  const [token] = useState(readToken);
  const [state, setState] = useState("loading"); // loading | open | invalid | accepted | active
  const [form, setForm] = useState({ first_name: "", last_name: "" });
  const [error, setError] = useState("");
  const [submitting, setSubmitting] = useState(false);

  const email = user?.email?.address || "";
  const phone = user?.phone?.number || "";
  const ready = !!email && !!phone && !!smartWalletAddress;
  const userId = user?.id;

  useEffect(() => {
    if (!isAuthenticated || !userId) return;
    let cancelled = false;
    const load = async () => {
      setState("loading");
      setError("");
      try {
        const { data } = await apiService.getMediatorInvitation(token);
        if (cancelled) return;
        setForm({ first_name: data.first_name || "", last_name: data.last_name || "" });
        setState("open");
      } catch (err) {
        if (cancelled) return;
        // The link is no good, but this login may already be a mediator or waiting to be one.
        const me = await apiService.checkMediator().catch(() => null);
        if (cancelled) return;
        if (me?.isMediator) {
          setState("active");
        } else if (me?.pending) {
          setState("accepted");
        } else {
          setError(err.message);
          setState("invalid");
        }
      }
    };
    load();
    return () => { cancelled = true; };
  }, [isAuthenticated, userId, token]);

  const handleAccept = async (e) => {
    e.preventDefault();
    setSubmitting(true);
    setError("");
    try {
      await apiService.acceptMediatorInvitation({ token, ...form });
      setState("accepted");
    } catch (err) {
      setError(err.message || "The invitation could not be accepted. Please try again.");
    } finally {
      setSubmitting(false);
    }
  };

  const nameInput = (name, label) => (
    <div>
      <label htmlFor={name} className="block text-sm font-medium text-gray-700 mb-1">{label}</label>
      <input
        id={name}
        required
        maxLength={100}
        value={form[name]}
        onChange={(e) => setForm((prev) => ({ ...prev, [name]: e.target.value }))}
        className="w-full px-3 py-2 border border-gray-300 rounded-lg focus:ring-2 focus:ring-[#0D3B66] focus:border-transparent"
      />
    </div>
  );

  let content;
  if (isLoading || (isAuthenticated && state === "loading")) {
    content = <div className="animate-spin rounded-full h-10 w-10 border-b-2 border-[#0D3B66] mx-auto" />;
  } else if (!isAuthenticated) {
    content = (
      <div className="text-center space-y-6">
        <Scale className="h-12 w-12 text-[#0D3B66] mx-auto" />
        <h1 className="text-2xl font-bold text-[#0D3B66]">You&apos;re invited to be a mediator</h1>
        <p className="text-gray-600">
          Mediators help resolve disputes between workers and employers. Log in to accept, using the
          login you want to use as a mediator.
        </p>
        <button
          onClick={() => login()}
          className="w-full flex items-center justify-center gap-2 bg-[#EE964B] text-white px-6 py-3 rounded-xl font-bold hover:bg-[#d97b33] transition-colors"
        >
          <LogIn className="h-5 w-5" />
          Log In to Continue
        </button>
      </div>
    );
  } else if (state === "invalid") {
    content = (
      <div className="text-center space-y-4">
        <XCircle className="h-12 w-12 text-red-500 mx-auto" />
        <h1 className="text-xl font-semibold text-gray-800">This link can&apos;t be used</h1>
        <p className="text-gray-600">{error}</p>
        <p className="text-sm text-gray-500">Ask the person who invited you for a new link.</p>
      </div>
    );
  } else if (state === "active") {
    content = (
      <div className="text-center space-y-4">
        <CheckCircle className="h-12 w-12 text-green-500 mx-auto" />
        <h1 className="text-xl font-semibold text-gray-800">You&apos;re already a mediator</h1>
        <p className="text-gray-600">
          This invitation link is not valid or has already been used, but you don&apos;t need one:
          this login is already confirmed.
        </p>
        <Link to="/resolve-disputes" className="inline-block text-[#0D3B66] underline">
          Go to the Dispute Resolution Center
        </Link>
      </div>
    );
  } else if (state === "accepted") {
    content = (
      <div className="text-center space-y-4">
        <CheckCircle className="h-12 w-12 text-green-500 mx-auto" />
        <h1 className="text-xl font-semibold text-gray-800">Invitation accepted</h1>
        <p className="text-gray-600">
          An administrator will confirm your account before you can be assigned disputes. After that,
          log in with this same login.
        </p>
        <Link to="/resolve-disputes" className="inline-block text-[#0D3B66] underline">
          Go to the Dispute Resolution Center
        </Link>
      </div>
    );
  } else {
    content = (
      <>
        <h1 className="text-2xl font-bold text-[#0D3B66] mb-2">Accept your mediator invitation</h1>
        <p className="text-gray-500 text-sm mb-6">
          The mediator role will belong to the login shown here. If this is not the login you want to
          use, log out first.
        </p>
        <form onSubmit={handleAccept} className="space-y-4">
          <div className="grid sm:grid-cols-2 gap-4">
            {nameInput("first_name", "First name")}
            {nameInput("last_name", "Last name")}
          </div>
          <LinkedContactField label="Email" value={email} onLink={linkEmail} linkLabel="+ Link email" />
          <LinkedContactField label="Phone number" value={phone} onLink={linkPhone} linkLabel="+ Link phone number" />
          {linkMessage && <p className="text-sm text-red-600">{linkMessage}</p>}
          {error && <p className="text-sm text-red-600">{error}</p>}
          {!smartWalletAddress && <p className="text-sm text-gray-500">Setting up your wallet…</p>}
          <button
            type="submit"
            disabled={!ready || submitting}
            className="w-full bg-[#EE964B] text-white px-6 py-3 rounded-xl font-bold hover:bg-[#d97b33] transition-colors disabled:opacity-50"
          >
            {submitting ? "Accepting…" : "Accept Invitation"}
          </button>
        </form>
      </>
    );
  }

  return (
    <div className="min-h-screen bg-gray-50">
      <header className="bg-[#0D3B66] shadow-md">
        <div className="max-w-7xl mx-auto flex items-center justify-between px-4 sm:px-8 py-3">
          <a href="/" className="flex items-center gap-2 text-2xl font-bold tracking-wide">
            <img src={logo} alt="Lucid Ledger Logo" className="w-12 h-12 object-contain" />
            <span className="text-white">LUCID LEDGER</span>
          </a>
          {isAuthenticated && (
            <LogoutButton className="bg-red-500 text-white px-3 py-2 rounded hover:bg-red-600 transition-all text-sm" />
          )}
        </div>
      </header>
      <main className="max-w-lg mx-auto px-4 py-16">
        <div className="bg-white rounded-xl border border-gray-200 p-8 shadow-sm">{content}</div>
      </main>
    </div>
  );
};

export default MediatorInvitation;
