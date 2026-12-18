import { useEffect, useId, useRef, useState, type SubmitEvent, type InputHTMLAttributes, type ReactNode } from "react";
import { message } from "./api.ts";

/**
 * A running action: busy while it runs (callers disable their fieldset), and its error. A control disabled while busy
 * loses keyboard focus to the page body; when the action ends, focus goes back to it if it is still on the page and
 * enabled and nothing else took focus meanwhile (QA A15-17, A15-18, A15-19). Every `Form` submits through `run`, so
 * this also returns focus to the field or button a form was submitted from.
 */
export function useAction() {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const focused = useRef<HTMLElement | null>(null);
  useEffect(() => {
    const element = focused.current;
    if (busy || !element) return;
    focused.current = null;
    if (element.isConnected && !element.matches(":disabled") && (!document.activeElement || document.activeElement === document.body)) {
      element.focus({ preventScroll: true });
    }
  }, [busy]);
  async function run(action: () => Promise<void>) {
    if (busy) return;
    focused.current = document.activeElement instanceof HTMLElement && document.activeElement !== document.body ? document.activeElement : null;
    setBusy(true);
    setError("");
    try { await action(); } catch (reason) { setError(message(reason)); }
    finally { setBusy(false); }
  }
  return { busy, error, run };
}

/** A form whose fieldset is disabled while `busy`; `submit` runs the action through `useAction().run`, which restores focus. */
export function Form({ children, busy, submit }: { children: ReactNode; busy: boolean; submit: (fields: FormData) => void }) {
  function onSubmit(event: SubmitEvent<HTMLFormElement>) {
    event.preventDefault();
    submit(new FormData(event.currentTarget));
  }
  return <form onSubmit={onSubmit}><fieldset disabled={busy}>{children}</fieldset></form>;
}

export function Field({ label, ...props }: InputHTMLAttributes<HTMLInputElement> & { label: string }) {
  const hintId = useId();
  // A new password's minimum is said up front, not learnt from the browser's refusal (A17-14 a).
  const hint = props.type === "password" && props.autoComplete === "new-password" && props.minLength ? `At least ${String(props.minLength)} characters.` : undefined;
  // With a hint, the name comes from the label text alone (aria-labelledby): a wrapping label would also take in the hint.
  return <label className="field"><span id={hint ? `${hintId}-label` : undefined}>{label}</span>
    <input required aria-labelledby={hint ? `${hintId}-label` : undefined} aria-describedby={hint ? hintId : undefined} {...props} />
    {hint && <span id={hintId} className="hint">{hint}</span>}</label>;
}

/**
 * A field that follows a suggestion (a slug or key from the name) until the person edits it; clearing it follows again.
 * Spread the result on the input.
 */
export function useSuggested(suggestion: string) {
  const [own, setOwn] = useState<string>();
  return { value: own ?? suggestion, onChange: (event: { target: { value: string } }) => { setOwn(event.target.value || undefined); } };
}

/** Copies `text` and says so beside the button; the clipboard API exists only on secure origins (https or localhost). */
export function CopyButton({ text, quiet = false, children }: { text: string; quiet?: boolean; children: ReactNode }) {
  const [status, setStatus] = useState("");
  return <>
    <button type="button" className={quiet ? "quiet" : "secondary"} onClick={() => {
      if (typeof navigator.clipboard === "undefined") { setStatus("Copying needs a secure (https) connection. Select the text and copy it."); return; }
      navigator.clipboard.writeText(text).then(() => { setStatus("Copied."); }, () => { setStatus("Could not copy. Select the text and copy it."); });
    }}>{children}</button>
    <span aria-live="polite" className="muted">{status}</span>
  </>;
}

/** An authenticator code as apps show it ("123 456") is the same code: drop white space (A02-1). */
export const totpCode = (code: string) => code.replace(/\s/gu, "");

export function val(fields: FormData, key: string) {
  const value = fields.get(key);
  return typeof value === "string" ? value : "";
}
/** Focuses the element with this id once React has rendered, e.g. after a panel closes. */
export function focusSoon(id: string) {
  requestAnimationFrame(() => { document.getElementById(id)?.focus(); });
}

export function Alert({ children, id }: { children: ReactNode; id?: string }) {
  return children ? <p className="notice error" role="alert" id={id}>{children}</p> : null;
}

/** Task items done out of all in the description (ADR 0060); nothing when it has none. */
export function Checklist({ checklist }: { checklist?: { total: number; done: number } | undefined }) {
  if (!checklist) return null;
  const { done, total } = checklist;
  return <span className="checklist">
    <progress max={total} value={done} aria-label={`Checklist: ${String(done)} of ${String(total)} done`} />
    <span aria-hidden="true">{done}/{total}</span>
  </span>;
}
