import { useSyncExternalStore } from "react";

/**
 * Whether this tab's session has ended (signed out elsewhere, revoked, expired or ended by a password change). A data
 * request answered 401 `unauthenticated` ends it (A01-1); the shell then shows the "session ended" screen with a sign-in
 * link that comes back to the same address, instead of an alert on every panel. Sign-in requests (/auth/…) refuse with
 * 401 for wrong credentials, which does not end anything.
 */
let ended = false;
let leaving = false;
const listeners = new Set<() => void>();

export const endsSession = (path: string, status: number, code: string | undefined) =>
  status === 401 && code === "unauthenticated" && !path.startsWith("/api/v2/auth/");

export function endSession() {
  if (ended || leaving) return;
  ended = true;
  listeners.forEach((listener) => { listener(); });
}

/**
 * This tab is signing out: until the sign-in page loads, its last requests and its event stream being refused does not
 * mean that someone else ended the session, and leaving the page asks nothing more. Returns how to take it back.
 */
export function leaveSession(): () => void {
  leaving = true;
  return () => { leaving = false; };
}
export const leavingSession = () => leaving;

export const useSessionEnded = () => useSyncExternalStore((listener) => { listeners.add(listener); return () => { listeners.delete(listener); }; }, () => ended);
