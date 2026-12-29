import { useEffect, useId, useLayoutEffect, useRef, useState, type ComponentProps, type SubmitEvent, type InputHTMLAttributes, type KeyboardEvent, type ReactNode } from "react";
import { APIError, message } from "./api.ts";
import { whenHere } from "./route.ts";
import { actionRuns, around, focusLost, settle, trigger } from "./focus.ts";
import { dateAfter } from "./dates.ts";
import { isSubmitChord } from "./keyboard.ts";
import { compactCode, normaliseEmail, normaliseIssueKey, parseDate, parseNumber, tidyText } from "./ux/forgiving.ts";

/** Why an action failed: the text, the fields it is about (names, or the control itself) and the form it was run from. */
export type Failure = { text: string; fields: (string | HTMLElement)[]; code?: string | undefined; form?: string | undefined; /** Seconds to wait before trying again. */ retryAfter?: number | undefined };
export type Action = {
  /** Names the action, so that a form shows only the failures of its own. */
  id: string;
  busy: boolean;
  /** The failure's text, unless a `Form` the action was run from shows it. */
  error: string;
  failure: Failure | undefined;
  /** Shows an error without running anything (a check in the browser), at the named fields of the form in use. */
  fail: (text: string, ...fields: (string | HTMLElement)[]) => void;
  clear: () => void;
};

/** An error about certain fields of the form: shown at the first of them. */
export const fieldError = (text: string, ...fields: string[]) => Object.assign(new Error(text), { fields });

/** The failure a thrown error describes; the server names the refused fields in the problem's `fieldErrors`. */
export function failureOf(reason: unknown, form?: string): Failure {
  const own = reason instanceof Error && "fields" in reason && Array.isArray(reason.fields) ? reason.fields as string[] : undefined;
  const problem = [reason, reason instanceof Error ? reason.cause : undefined].find((item) => item instanceof APIError);
  return { text: message(reason), fields: own ?? problem?.problem?.fieldErrors?.map((item) => item.field) ?? [], code: problem?.code, form, retryAfter: problem?.retryAfter };
}

/** The `Form` a control is in, if it is one that shows the errors of this action. */
const formOf = (control: Element | undefined, action: string) => control?.closest<HTMLElement>(`form[data-action="${CSS.escape(action)}"]`)?.dataset.form;

/**
 * A running action: busy while it runs (callers disable their fieldset), and its error. A control disabled while busy
 * loses keyboard focus to the page body; when the action ends, focus goes back to it if it is still on the page and
 * enabled and nothing else took focus meanwhile (QA A15-17, A15-18, A15-19), else to the nearest heading (`focusAfter` in
 * the action names a better place). An action run from a `Form` shows its error there; any other error is `error`, and its
 * Alert is scrolled into view when it is out of sight (P21-001, P22-002).
 */
export function useAction() {
  const id = useId();
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<Failure>();
  const started = useRef<{ from: HTMLElement; path: Element[]; since: number } | undefined>(undefined);
  useEffect(() => {
    const origin = started.current;
    if (busy || !origin) return;
    started.current = undefined;
    if (!focusLost()) return;
    if (origin.from.isConnected && !origin.from.matches(":disabled")) origin.from.focus({ preventScroll: true });
    settle([], origin.from, origin.path, { since: origin.since, began: origin.since });
  }, [busy]);
  useEffect(() => {
    if (!failure || failure.form) return;
    const alert = [...document.querySelectorAll('[role="alert"]')].find((item) => item.textContent === failure.text);
    const box = alert?.getBoundingClientRect();
    if (box && (box.top < 0 || box.bottom > innerHeight)) alert?.scrollIntoView({ block: "center" });
  }, [failure]);
  async function run(action: () => Promise<void>, from = trigger()) {
    if (busy) return;
    const since = performance.now();
    started.current = from && { from, path: around(from), since };
    const ended = actionRuns(since);
    const form = formOf(from, id);
    setBusy(true);
    setFailure(undefined);
    try { await action(); } catch (reason) { setFailure(failureOf(reason, form)); }
    // A page that opens with this action's end is not there yet: the form it was sent from stays till then, and must not be sent twice (Y3-C2).
    finally { ended(); whenHere(() => { setBusy(false); }); }
  }
  return {
    id, busy, failure, error: failure && !failure.form ? failure.text : "", run,
    fail: (text: string, ...fields: (string | HTMLElement)[]) => { setFailure({ text, fields, form: formOf(trigger(), id) }); },
    clear: () => { setFailure(undefined); },
  };
}

/**
 * Seconds left of the wait a refused request asked for (Retry-After), 0 when there is none. It outlives the message, which goes on
 * the next edit: the button stays off until trying again can work (P01-024).
 */
export function useWait(action: Pick<Action, "failure">): number {
  const [left, setLeft] = useState(0);
  const timer = useRef(0);
  const { failure } = action;
  useEffect(() => {
    if (!failure?.retryAfter) return;
    const end = Date.now() + failure.retryAfter * 1000;
    const tick = () => {
      const seconds = Math.max(0, Math.ceil((end - Date.now()) / 1000));
      setLeft(seconds);
      if (seconds === 0) clearInterval(timer.current);
    };
    clearInterval(timer.current);
    timer.current = window.setInterval(tick, 250);
    queueMicrotask(tick);
  }, [failure]);
  useEffect(() => () => { clearInterval(timer.current); }, []);
  return left;
}

/** The field a problem code is about, where the server names the code but not the field and forms agree on the name. */
const codeFields: Record<string, string[]> = {
  invalid_name: ["name"], name_taken: ["name"], label_name_taken: ["name"], invalid_slug: ["slug"], slug_taken: ["slug"], invite_exists: ["email"], email_taken: ["email"],
  invalid_code: ["code"], invalid_credentials: ["password"], invalid_token: ["token"], invalid_setup_token: ["token"], git_credential_rejected: ["token", "privateKey"],
};

type TextControl = HTMLInputElement | HTMLTextAreaElement;
/**
 * How a field's text is made strict before it is sent (Postel's law): `data-normalise` on an input of a `Form`. An email field
 * (type=email) is always normalised. "text": trimmed, runs of spaces as one. "code": spaces, dashes and dots dropped (a
 * one-time code). "token": white space dropped (a pasted secret). "key": an issue key in its one form ("atl 12" → "ATL-12").
 * "number": separators understood ("1,234.5"). "date": a typed date in any common form or word ("tomorrow", "fri", "12/31")
 * as YYYY-MM-DD. What cannot be understood is left as typed and refused at its field with a sentence that says what is wanted.
 */
export type Normalise = "text" | "code" | "token" | "key" | "number" | "date";
const wanted: Partial<Record<Normalise, (label: string) => string>> = {
  key: (label) => `${label} needs an issue key, like ATL-12.`,
  number: (label) => `${label} needs a number, like 12 or 1,234.5.`,
  date: (label) => `${label} needs a date, like 2026-12-31, 12/31, tomorrow, fri or +3d.`,
};
/** The strict form of a field's text by its kind, undefined when it cannot be understood. */
const strictly: Record<Normalise | "email", (text: string) => string | undefined> = {
  email: normaliseEmail, text: tidyText, code: compactCode, token: (text) => text.replace(/\s/gu, ""), key: normaliseIssueKey,
  number: (text) => { const number = parseNumber(text); return number === undefined ? undefined : String(number); },
  date: (text) => parseDate(text, dateAfter(0)),
};
/** Makes each field's text strict; returns the first field it could not understand, with what it wants. */
function normalise(form: HTMLFormElement): { field: HTMLInputElement; text: string } | undefined {
  for (const field of form.querySelectorAll<HTMLInputElement>("input[type=email], input[data-normalise]")) {
    const how = field.type === "email" ? "email" : field.dataset.normalise ?? "";
    const value = field.value;
    if (!value.trim()) { if (value !== "") field.value = ""; continue; }
    const convert = (strictly as Partial<Record<string, (text: string) => string | undefined>>)[how];
    const strict = convert ? convert(value) : value;
    if (strict === undefined) {
      const said = wanted[how as Normalise];
      return { field, text: said ? said(labelOf(field)) : `${labelOf(field)} could not be understood.` };
    }
    if (strict !== value) field.value = strict;
  }
  return undefined;
}

/** A required text field holding only white space: the browser's own check accepts it, the server does not. */
const isBlank = (item: Element): item is TextControl =>
  (item instanceof HTMLTextAreaElement || (item instanceof HTMLInputElement && ["text", "search", "url", "email", "tel"].includes(item.type)))
  && item.required && item.value.trim() === "";
const labelOf = (item: TextControl) => (item.getAttribute("aria-label") ?? (item.labels?.[0]?.querySelector("span") ?? item.labels?.[0])?.textContent ?? "This field").replace(/\s*\(.*$/u, "").trim();

/** The length of a new password as the server counts it (ADR 0127): characters, not the UTF-16 units `minlength` counts. */
const PASSWORD_MIN = 12, PASSWORD_MAX = 256;
/** What is wrong with a new password's length, or "". Nothing is cut off: a longer one must not become another password (P01-002). */
export function passwordProblem(value: string): string {
  const length = Array.from(value).length;
  if (length < PASSWORD_MIN) return `Use at least ${String(PASSWORD_MIN)} characters. This has ${String(length)}.`;
  if (length > PASSWORD_MAX) return `Use at most ${String(PASSWORD_MAX)} characters. This has ${String(length)}.`;
  return "";
}

/** The control of a refused field: `name` as the form has it, or a `data-field` for one without (a picker, an editor). */
function controlOf(form: HTMLFormElement, field: string | HTMLElement): HTMLElement | undefined {
  if (typeof field !== "string") return field;
  // The account forms ask for a "name" that the server calls the display name.
  const names = field === "displayName" ? [field, "name"] : [field];
  const named = [...form.elements].find((item) => "name" in item && names.includes(String(item.name)) && !item.matches("[type=hidden]"));
  const found = named ?? form.querySelector(`[data-field="${CSS.escape(field)}"]`);
  return found instanceof HTMLElement ? found : undefined;
}

/**
 * Shows a failure in its form: at the first refused field that the form has, which is marked invalid, described by the
 * message and focused; else where the form put its `FormError`, and the message itself takes focus. The marks and the
 * message are plain DOM, so a form's fields need nothing of their own for this. Returns how to take it back.
 */
function showFailure(form: HTMLFormElement, failure: Failure, refuses: Record<string, string[]>) {
  const names = failure.fields.length > 0 ? failure.fields : refuses[failure.code ?? ""] ?? codeFields[failure.code ?? ""] ?? [];
  const controls = names.flatMap((name) => controlOf(form, name) ?? []);
  const place = controls[0] ? controls[0].closest(".field, .check, .picker, fieldset.checks") ?? controls[0] : form.querySelector("[data-form-error]");
  const alert = document.createElement("p");
  alert.id = `${form.dataset.form ?? ""}-error`;
  alert.className = controls[0] ? "notice error at-field" : "notice error";
  alert.role = "alert";
  alert.tabIndex = -1;
  alert.textContent = failure.text;
  if (place) place.after(alert); else form.append(alert);
  const undo = controls.map((control) => {
    const [invalid, described] = [control.getAttribute("aria-invalid"), control.getAttribute("aria-describedby")];
    control.setAttribute("aria-invalid", "true");
    control.setAttribute("aria-describedby", [described, alert.id].filter(Boolean).join(" "));
    return () => {
      if (invalid === null) control.removeAttribute("aria-invalid"); else control.setAttribute("aria-invalid", invalid);
      if (described === null) control.removeAttribute("aria-describedby"); else control.setAttribute("aria-describedby", described);
    };
  });
  const inner = controls[0]?.querySelector<HTMLElement>("input, select, textarea, [contenteditable=true], button");
  (controls[0] && (inner ?? controls[0]) || alert).focus();
  alert.scrollIntoView({ block: "nearest" });
  return () => { alert.remove(); undo.forEach((restore) => { restore(); }); };
}

/** Where a form shows an error that no field of its own answers for: next to its submit button. Every `Form` has one. */
export const FormError = () => <span data-form-error="" hidden />;

/**
 * Forms (Laws of UX: Postel's law, Flow, Jakob's law, proximity). Validation is inline and specific: a message at the first
 * field it is about that says what to do, the field marked invalid and focused, nothing that was typed cleared. Enter in a
 * one-line field submits and Ctrl/Cmd Enter submits from a multi-line one. Values are made strict before they are sent
 * (`data-normalise`, email fields). Lay fields out with `FieldGroup` (ux/FieldGroup.tsx) so that a label sits closer to its
 * control than fields to each other, and fields closer than groups.
 *
 * A form whose fieldset is disabled while its action runs. `submit` gets the fields and runs the action, which restores
 * focus. A required text field with only white space, and a new password of a wrong length, are refused before that. An error appears in the form (see
 * `showFailure`) and goes away on the next edit; `refuses` names the fields a problem code is about, for a refusal that does
 * not name them itself (`codeFields` has the common ones). `fieldset={false}` leaves the fields as direct children, for a one-line form laid out by itself.
 */
export function Form({ children, action, submit, refuses = {}, fieldset = true, ...rest }: {
  action: Action; submit: (fields: FormData, form: HTMLFormElement) => void; refuses?: Record<string, string[]>; fieldset?: boolean;
} & Omit<ComponentProps<"form">, "action" | "ref" | "onSubmit" | "onInput">) {
  const key = useId();
  const ref = useRef<HTMLFormElement>(null);
  const failure = action.failure?.form === key ? action.failure : undefined;
  const codes = useRef(refuses);
  useLayoutEffect(() => { codes.current = refuses; });
  useLayoutEffect(() => failure && ref.current ? showFailure(ref.current, failure, codes.current) : undefined, [failure]);
  function onSubmit(event: SubmitEvent<HTMLFormElement>) {
    // A form in a dialog rendered inside this one reports its submit here too.
    if (event.target !== event.currentTarget) return;
    event.preventDefault();
    const form = event.currentTarget;
    const blank = [...form.elements].find(isBlank);
    if (blank) { action.fail(`${labelOf(blank)} can’t be blank. Fill it in to continue.`, blank); return; }
    const unclear = normalise(form);
    if (unclear) { action.fail(unclear.text, unclear.field); return; }
    for (const item of form.querySelectorAll<HTMLInputElement>("input[autocomplete=new-password]")) {
      const problem = passwordProblem(item.value);
      if (problem) { action.fail(problem, item); return; }
    }
    submit(new FormData(form), form);
  }
  return <form {...rest} ref={ref} data-form={key} data-action={action.id} onSubmit={onSubmit}
    onKeyDown={(event) => {
      rest.onKeyDown?.(event);
      // Ctrl/Cmd Enter sends the form from a multi-line field too (Enter there starts a new line).
      if (event.defaultPrevented || !isSubmitChord(event) || !(event.target instanceof HTMLTextAreaElement)) return;
      event.preventDefault();
      event.currentTarget.requestSubmit();
    }}
    onInput={(event) => { if (failure && event.currentTarget.contains(event.target as Node)) action.clear(); }}>
    {fieldset ? <fieldset disabled={action.busy}>{children}</fieldset> : children}
  </form>;
}

/**
 * A labelled input: the label above, the hint right under the control (helper text hugs its field), both in one box so they
 * read as one thing. `data-normalise` makes its value strict on submit (see `Normalise`).
 */
export function Field({ label, hint: said, ...props }: InputHTMLAttributes<HTMLInputElement> & { label: string; hint?: ReactNode; "data-normalise"?: Normalise }) {
  const id = useId();
  const password = props.type === "password";
  // A new password's minimum is said up front, not learnt from a refusal (A17-14 a).
  const hint = said ?? (password && props.autoComplete === "new-password" ? `At least ${String(PASSWORD_MIN)} characters.` : undefined);
  // With more than the text in the label, the name comes from the text alone (aria-labelledby).
  const named = { "aria-labelledby": hint || password ? `${id}-label` : undefined, "aria-describedby": hint ? id : undefined };
  return <label className="field"><span id={`${id}-label`}>{label}</span>
    {password ? <PasswordInput required {...named} {...props} /> : <input required {...named} {...props} />}
    {hint && <span id={id} className="hint">{hint}</span>}</label>;
}

/** A one-time token typed or pasted from a message: shown, so that it can be checked, and left alone by the browser's helpers (P01-007). White space pasted with it is dropped. */
export const TokenField = (props: ComponentProps<typeof Field>) =>
  <Field type="text" autoComplete="off" autoCapitalize="none" spellCheck={false} className="token-input" data-normalise="token" {...props} />;

/** A password with a button that shows it (a typo is otherwise found out at the next sign-in) and a word when Caps Lock is on. */
function PasswordInput(props: InputHTMLAttributes<HTMLInputElement>) {
  const [shown, setShown] = useState(false);
  const [caps, setCaps] = useState(false);
  const typing = (event: KeyboardEvent<HTMLInputElement>) => { setCaps(event.getModifierState("CapsLock")); };
  return <span className="password-input">
    <input {...props} type={shown ? "text" : "password"} autoCapitalize="none" spellCheck={false} onKeyDown={typing} onKeyUp={typing} onBlur={() => { setCaps(false); }} />
    <button type="button" className="quiet" onClick={() => { setShown(!shown); }}>{shown ? "Hide" : "Show"}<span className="visually-hidden"> password</span></button>
    <span aria-live="polite">{caps && "Caps Lock is on."}</span>
  </span>;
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
  // "Copied." is about the press just made; a problem stays until the next one (P21-015).
  useEffect(() => {
    if (status !== "Copied.") return;
    const timer = setTimeout(() => { setStatus(""); }, 4000);
    return () => { clearTimeout(timer); };
  }, [status]);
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
