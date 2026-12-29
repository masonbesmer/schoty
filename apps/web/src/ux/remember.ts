/**
 * Shorter tasks (Laws of UX: Parkinson's law, working memory, choice overload). The app fills in what it already knows so a task
 * takes less time than expected:
 *
 *   - `fill.email()`, `fill.newPassword()` …: the right `type`, `autoComplete`, `inputMode` and spell-check settings for a field,
 *     so the browser and password managers fill it. Spread them on the input: `<input name="email" {...fill.email()} />`.
 *   - `useLastUsed(key, fallback)`: a value the person picked last time (project, status, view, assignee) to prefill next time.
 *   - `useRecent(key)`: the last few ids picked from a long list, to list first ("Recent") in a picker or palette.
 *
 * Kept per device with prefs.ts (no secrets, no canonical data, and everything works when storage is blocked). Use a stable,
 * namespaced key, e.g. `last:new-issue:project` or `recent:labels:<project id>`.
 */
import { useCallback, useLayoutEffect, useRef, useState } from "react";
import { readPreference, usePreference, writePreference } from "../prefs.ts";

type FieldFill = { type?: string; autoComplete: string; inputMode?: "email" | "numeric" | "text" | "url" | "tel" | "search"; autoCapitalize?: string; spellCheck?: boolean; enterKeyHint?: "done" | "go" | "next" | "search" | "send" };

/** Field settings by purpose (WCAG 1.3.5 input purpose). Each returns a fresh object to spread on an `<input>`. */
export const fill = {
  email: (): FieldFill => ({ type: "email", autoComplete: "email", inputMode: "email", autoCapitalize: "none", spellCheck: false }),
  /** The sign-in identifier, which is an email address here. */
  username: (): FieldFill => ({ type: "email", autoComplete: "username", inputMode: "email", autoCapitalize: "none", spellCheck: false }),
  currentPassword: (): FieldFill => ({ type: "password", autoComplete: "current-password", autoCapitalize: "none", spellCheck: false }),
  newPassword: (): FieldFill => ({ type: "password", autoComplete: "new-password", autoCapitalize: "none", spellCheck: false }),
  /** A code from an authenticator or a message: digits only on a phone keyboard; the browser may offer it from an SMS. */
  oneTimeCode: (): FieldFill => ({ type: "text", autoComplete: "one-time-code", inputMode: "numeric", autoCapitalize: "none", spellCheck: false, enterKeyHint: "done" }),
  /** A person's own name. */
  name: (): FieldFill => ({ type: "text", autoComplete: "name", autoCapitalize: "words" }),
  /** A name for something in the app (a project, a label): nothing to fill from the browser. */
  thingName: (): FieldFill => ({ type: "text", autoComplete: "off" }),
  url: (): FieldFill => ({ type: "url", autoComplete: "url", inputMode: "url", autoCapitalize: "none", spellCheck: false }),
  /** A pasted secret or token: shown as typed, never corrected or remembered by the browser. */
  token: (): FieldFill => ({ type: "text", autoComplete: "off", autoCapitalize: "none", spellCheck: false }),
  search: (): FieldFill => ({ type: "search", autoComplete: "off", inputMode: "search", enterKeyHint: "search", spellCheck: false }),
};

/**
 * The value picked last time under `key` (this device), and a setter that remembers a new one. `fallback` is used when nothing
 * was remembered or storage is blocked. Call the setter when a choice is confirmed (an issue created), not on every change.
 */
export function useLastUsed(key: string, fallback: string): [string, (value: string) => void] {
  return usePreference(key, fallback);
}

/** Reads a remembered value outside React (an event handler that builds defaults). */
export const lastUsed = (key: string) => readPreference(key);
/** Remembers a value outside React. */
export const rememberLastUsed = (key: string, value: string | undefined) => { writePreference(key, value); };

/** The ids picked most recently under `key`, newest first, at most `max`. */
export function recentIds(key: string): string[] {
  try {
    const parsed: unknown = JSON.parse(readPreference(key) ?? "[]");
    return Array.isArray(parsed) ? parsed.filter((item): item is string => typeof item === "string") : [];
  } catch { return []; }
}

/** `ids` with `id` moved to the front, at most `max` long. */
export const withRecent = (ids: readonly string[], id: string, max = 5) => [id, ...ids.filter((item) => item !== id)].slice(0, max);

/**
 * The last few ids picked from a long list (labels, people, projects, emoji), newest first, and `add` to put one in front.
 * Pass the list to a `Picker` or `SelectPopup` as `recent`, which lists them first under "Recent". `clear` forgets them all
 * (a "Clear recent searches" row: what a device remembers, its owner can take back).
 */
export function useRecent(key: string, max = 5): [string[], (id: string) => void, () => void] {
  const [ids, setIds] = useState(() => recentIds(key));
  // Written at once, not in a state updater: the picker or palette that calls this usually closes in the same moment, and
  // React drops the updates of a component that is gone, so what was picked would never be remembered.
  // `add` keeps its identity (callers list it in effect dependencies: a changed `add` would run them again, and remember again
  // what was just cleared), so it reads the latest list from a ref.
  const latest = useRef(ids);
  useLayoutEffect(() => { latest.current = ids; });
  const add = useCallback((id: string) => {
    const next = withRecent(latest.current, id, max);
    latest.current = next;
    writePreference(key, JSON.stringify(next));
    setIds(next);
  }, [key, max]);
  const clear = useCallback(() => { latest.current = []; writePreference(key, undefined); setIds([]); }, [key]);
  return [ids, add, clear];
}
