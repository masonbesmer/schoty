import { useEffect } from "react";
import { takeCarried } from "./carried.ts";
import { chord } from "./keyboard.ts";

/**
 * Feedback for every action (Laws of UX: Flow, Doherty threshold, Tesler's law, Peak-end rule, Selective attention).
 *
 *   announce("Copied ATL-12.")                                         a confirmation that leaves by itself
 *   announce("Could not save: ...", { failure: true })                 a failure that stays until dismissed
 *   announce("Moved ATL-12 to the trash.", { undo: () => restore() })  a reversible action: no confirmation dialog, an Undo
 *   announce("Created ATL-12.", { action: { label: "Open", run } })    the result and the next step (a completion)
 *
 * Prefer `undo` to `ask()` for anything that can be taken back: the action happens at once and the toast offers Undo for
 * ten seconds (also by Ctrl/Cmd Z while focus is not in a text field). Keep `ask()` (confirm.tsx) for what cannot be undone.
 *
 * Says something to screen readers and shows it as a toast (V12-5): the workspace renders one `Announcer`.
 * The text is cleared first so the same message is announced again. The part that is read out never moves; the part that
 * is seen is a manual popover, shown anew each time so that it sits above a dialog open over the page (P14-010).
 *
 * A confirmation ("Copied ATL-12.") goes away by itself: after 5 seconds, or longer for a longer text, and not while the
 * pointer or the focus is on it. A failure (`{ failure: true }`) stays until its close button is pressed or the next
 * announcement replaces it, so it can be read and reread (ADR 0176 §7's rule for every caller).
 */
let timer: ReturnType<typeof setTimeout> | undefined;
/** How long a confirmation stays: 5 seconds, or 60ms a character where that is longer. */
export const toastTime = (text: string) => Math.max(5000, text.length * 60);
/** A toast with a button (Undo, Open) stays at least 10 seconds: time to read it and reach the button. */
export const actionTime = (text: string) => Math.max(10_000, toastTime(text));

/** The button of the toast on screen, if it has one. */
let pending: { run: () => void; undo: boolean } | undefined;

const parts = () => {
  const region = document.getElementById("announcer");
  const toast = document.getElementById("toast");
  const words = document.getElementById("toast-text");
  const button = document.getElementById("toast-action");
  return region && toast && words && button ? { region, toast, words, button } : undefined;
};
const dismiss = () => {
  clearTimeout(timer);
  pending = undefined;
  const now = parts();
  if (!now) return;
  now.region.textContent = "";
  if (now.toast.matches(":popover-open")) now.toast.hidePopover();
};
/** Runs the toast's button (Undo, Open) once, and the toast goes. */
const act = () => {
  const now = pending;
  dismiss();
  now?.run();
};
/** Starts (or starts again) the time a confirmation has left; a failure has none. */
const wait = () => {
  clearTimeout(timer);
  const now = parts();
  if (!now || now.toast.dataset.failure !== undefined) return;
  timer = setTimeout(dismiss, (pending ? actionTime : toastTime)(now.words.textContent));
};
const hold = () => { clearTimeout(timer); };

/**
 * `failure`: it went wrong; the toast stays until closed. `undo`: the action can be taken back; the toast has an Undo button
 * (and Ctrl/Cmd Z works while it shows). `action`: one next step after a result ("Open", "View run"). Only one of `undo` and
 * `action` is shown; `undo` wins.
 */
export function announce(text: string, { failure = false, undo, action, seen = false }: { failure?: boolean; undo?: (() => void) | undefined; action?: { label: string; run: () => void } | undefined;
  /** Only shown: the caller's own live region says it already (a board's move status), so it is not said twice. */ seen?: boolean } = {}) {
  const now = parts();
  if (!now) return;
  now.region.textContent = "";
  clearTimeout(timer);
  pending = undo ? { run: undo, undo: true } : action ? { run: action.run, undo: false } : undefined;
  const label = undo ? "Undo" : action?.label ?? "";
  requestAnimationFrame(() => {
    const { region, toast, words, button } = now;
    if (!region.isConnected || !toast.isConnected) return;
    words.textContent = text;
    // The button's words are there only while it shows, so the toast's text is the message alone otherwise.
    button.textContent = label;
    button.hidden = !label;
    region.textContent = seen ? "" : undo ? `${text} To undo, press ${chord("Ctrl Z")} or the Undo button.` : text;
    // A failure's toast, or one with a button, has something to press, so it is not hidden from assistive technology; a
    // confirmation's is only the seen copy of what the status region says.
    if (failure) toast.dataset.failure = ""; else delete toast.dataset.failure;
    if (failure || label) toast.removeAttribute("aria-hidden"); else toast.setAttribute("aria-hidden", "true");
    if (toast.matches(":popover-open")) toast.hidePopover();
    toast.showPopover();
    wait();
  });
}

let naming: ReturnType<typeof setTimeout> | undefined;
/**
 * Says the name of the page a person went to, to screen readers only: focus stays on the link they followed, so nothing else
 * says that the page changed (R09b-7). It has a place of its own, so it never takes the place of a message ("Copied ATL-12.").
 * A name that is replaced at once (a key, then the issue's title) is said once, when it is known.
 */
export function say(text: string) {
  clearTimeout(naming);
  naming = setTimeout(() => {
    const region = document.getElementById("page-name");
    if (!region) return;
    region.textContent = text;
    // Said once it is in the page; it does not stay there as a second copy of the heading.
    naming = setTimeout(() => { region.textContent = ""; }, 1000);
  }, 300);
}

/** Ctrl/Cmd Z takes back the action of an Undo toast on screen, unless focus is in something with an undo of its own (a field, the editor). */
function useUndoKey() {
  useEffect(() => {
    const keys = (event: KeyboardEvent) => {
      if (!pending?.undo || event.key.toLowerCase() !== "z" || !(event.ctrlKey || event.metaKey) || event.shiftKey || event.altKey || event.defaultPrevented) return;
      if (event.target instanceof Element && event.target.closest("input, textarea, select, [contenteditable]:not([contenteditable='false'])")) return;
      event.preventDefault();
      act();
    };
    addEventListener("keydown", keys);
    return () => { removeEventListener("keydown", keys); };
  }, []);
}

/**
 * The workspace shell renders it inside its main; every other page (/account, /admin, /login …) renders it `quiet`: the same
 * live region and toast, but the region without `role="status"`, so those pages keep exactly the status and alert elements of
 * their own (a bare `getByRole("status")` there means the page's own message).
 */
export function Announcer({ quiet = false }: { quiet?: boolean }) {
  useUndoKey();
  // A flow that ended by loading this page left its last words in the address (carried.ts, peak-end rule): said here, once.
  useEffect(() => { const text = takeCarried(); if (text) announce(text); }, []);
  return <>
    <p id="announcer" role={quiet ? undefined : "status"} aria-live="polite" aria-atomic={quiet || undefined} className="visually-hidden" />
    <p id="page-name" aria-live="polite" className="visually-hidden" />
    <div id="toast" className="toast" popover="manual" aria-hidden="true" onPointerEnter={hold} onPointerLeave={wait} onFocus={hold} onBlur={wait}>
      <span id="toast-text" />
      <button id="toast-action" type="button" className="secondary toast-action" hidden onClick={act} />
      <button type="button" className="quiet toast-close" aria-label="Dismiss" onClick={dismiss} />
    </div>
  </>;
}
