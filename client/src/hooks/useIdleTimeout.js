import { useCallback, useEffect, useRef, useState } from "react";

const ACTIVITY_EVENTS = ["mousemove", "mousedown", "keydown", "touchstart", "scroll"];
const CHECK_EVERY_MS = 1000;

// When this login was last used. Kept in localStorage so that all open tabs share it: working in
// one tab keeps the others logged in.
const LAST_ACTIVITY_KEY = "lastActivityAt";
const recordActivity = () => localStorage.setItem(LAST_ACTIVITY_KEY, String(Date.now()));
const idleFor = () => Date.now() - (Number(localStorage.getItem(LAST_ACTIVITY_KEY)) || Date.now());

/**
 * Warns, then calls onTimeout, when nobody has used the site for a while.
 *
 * It compares clock times instead of running one long timer, because timers stop while a computer
 * sleeps. Someone who comes back after the limit is logged out at once, even if the browser was
 * closed in between.
 *
 * @param {Object} options
 * @param {boolean} options.enabled - Only track when true (someone is logged in)
 * @param {boolean} options.loggedOut - Nobody is logged in, so the next login starts afresh
 * @param {number}  options.idleMs  - ms without activity before the warning (default 13 min)
 * @param {number}  options.warnMs  - ms from the warning to the logout (default 2 min)
 * @param {Function} options.onTimeout - Called once, when the time is up
 * @returns {{ showWarning: boolean, stayLoggedIn: () => void }}
 */
export const useIdleTimeout = ({
  enabled,
  loggedOut,
  idleMs = 13 * 60 * 1000,
  warnMs = 2 * 60 * 1000,
  onTimeout,
}) => {
  const [showWarning, setShowWarning] = useState(false);
  const onTimeoutRef = useRef(onTimeout);
  useEffect(() => { onTimeoutRef.current = onTimeout; });

  useEffect(() => {
    if (loggedOut) localStorage.removeItem(LAST_ACTIVITY_KEY);
  }, [loggedOut]);

  useEffect(() => {
    if (!enabled) {
      setShowWarning(false);
      return;
    }

    let timedOut = false;
    const check = () => {
      if (timedOut) return;
      const idle = idleFor();
      setShowWarning(idle >= idleMs);
      if (idle >= idleMs + warnMs) {
        timedOut = true;
        onTimeoutRef.current?.();
      }
    };

    // Once the warning is due, only "Stay Logged In" counts. That also stops the first mouse
    // movement after a long sleep from keeping the login alive.
    let lastRecorded = 0;
    const handleActivity = () => {
      if (Date.now() - lastRecorded < CHECK_EVERY_MS) return;
      if (idleFor() >= idleMs) return check();
      lastRecorded = Date.now();
      recordActivity();
    };

    // Opening a page is activity too, unless the time was already up.
    if (idleFor() < idleMs + warnMs) recordActivity();
    check();

    const options = { passive: true, capture: true }; // capture: scrolling inside a list counts
    ACTIVITY_EVENTS.forEach((name) => window.addEventListener(name, handleActivity, options));
    document.addEventListener("visibilitychange", check);
    const interval = setInterval(check, CHECK_EVERY_MS);

    return () => {
      ACTIVITY_EVENTS.forEach((name) => window.removeEventListener(name, handleActivity, options));
      document.removeEventListener("visibilitychange", check);
      clearInterval(interval);
    };
  }, [enabled, idleMs, warnMs]);

  const stayLoggedIn = useCallback(() => {
    recordActivity();
    setShowWarning(false);
  }, []);

  return { showWarning, stayLoggedIn };
};

export default useIdleTimeout;
