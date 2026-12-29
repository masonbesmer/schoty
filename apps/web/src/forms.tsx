import { useEffect, useId, useLayoutEffect, useRef, useState, type ComponentProps, type SubmitEvent, type InputHTMLAttributes, type KeyboardEvent, type ReactNode, type TextareaHTMLAttributes } from "react";
import { APIError, message } from "./api.ts";
import { whenHere } from "./route.ts";
import { actionRuns, around, focusLost, settle, trigger } from "./focus.ts";
import { dateAfter } from "./dates.ts";
import { enterKeys, isSubmitChord } from "./keyboard.ts";
import { Bar } from "./ux/Progress.tsx";
import { compactCode, normaliseEmail, normaliseIssueKey, parseDate, parseNumber, parseTime, tidyText } from "./ux/forgiving.ts";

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
 * as YYYY-MM-DD. "time": a time of day as people write it ("9", "9am", "0900", "21.30") as HH:MM. What cannot be understood is left as typed and refused at its field with a sentence that says what is wanted.
 */
export type Normalise = "text" | "code" | "token" | "key" | "number" | "date" | "time";
const wanted: Partial<Record<Normalise | "email", (label: string) => string>> = {
  email: (label) => `${label} needs an email address, like ann@example.com.`,
  key: (label) => `${label} needs an issue key, like ATL-12.`,
  number: (label) => `${label} needs a number, like 12 or 1,234.5.`,
  date: (label) => `${label} needs a date, like 2026-12-31, 12/31, tomorrow, fri or +3d.`,
  time: (label) => `${label} needs a time of day, like 9:00, 9am or 21:30.`,
};
/** The strict form of a field's text by its kind, undefined when it cannot be understood. */
const strictly: Record<Normalise | "email", (text: string) => string | undefined> = {
  email: normaliseEmail, text: tidyText, code: compactCode, token: (text) => text.replace(/\s/gu, ""), key: normaliseIssueKey,
  number: (text) => { const number = parseNumber(text); return number === undefined ? undefined : String(number); },
  date: (text) => parseDate(text, dateAfter(0)),
  time: parseTime,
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
      const said = wanted[how as Normalise | "email"];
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

/**
 * The first form of `value` that matches `pattern` (the whole value, as the browser reads a `pattern` attribute), trying the
 * forgiving ones in turn: as typed, trimmed, lower case, upper case, without spaces, without spaces, dashes and dots, digits
 * only. Undefined when none matches (Postel's law: "ABC", " abc " and "a b c" are the same key to a lower-case pattern).
 */
export function forgivePattern(value: string, pattern: string): string | undefined {
  let test: RegExp;
  try { test = new RegExp(`^(?:${pattern})$`, "v"); } catch { return undefined; }
  const trimmed = value.trim();
  const tight = trimmed.replace(/\s+/gu, "");
  const candidates = [value, trimmed, trimmed.toLowerCase(), trimmed.toUpperCase(), tight, tight.toLowerCase(), tight.toUpperCase(), trimmed.replace(/[\s\-.]+/gu, ""),
    trimmed.replace(/\D+/gu, "")];
  return candidates.find((candidate) => candidate !== "" && test.test(candidate));
}

/** What the browser's constraint check knows about a control: the `ValidityState` flags read here. */
export type Validity = Pick<ValidityState, "valueMissing" | "typeMismatch" | "patternMismatch" | "tooShort" | "tooLong" | "rangeUnderflow" | "rangeOverflow" | "stepMismatch" | "badInput" | "customError">;

/**
 * The sentence for a control the browser's own check would refuse, saying what to do (Postel's law), or undefined. The form
 * shows it at the field instead of the browser's bubble, which vanishes and cannot be styled or read again.
 */
export function validityProblem(control: { kind: string; label: string; value: string; validity: Validity; min?: string | null; max?: string | null;
  minLength?: number | undefined; maxLength?: number | undefined; step?: string | null; title?: string | null; hint?: string | null; message?: string }): string | undefined {
  const { kind, label, value, validity: v } = control;
  const length = Array.from(value).length;
  if (v.valueMissing) {
    if (kind === "checkbox") return `Tick “${label}” to continue.`;
    if (kind === "radio") return `Choose one of the options for ${label} to continue.`;
    if (kind === "select" || kind === "select-one" || kind === "select-multiple" || kind === "file") return `Choose ${label} to continue.`;
    return `${label} can’t be blank. Fill it in to continue.`;
  }
  if (v.badInput) return kind === "number" ? `${label} needs a number, like 12.` : kind === "date" ? `${label} needs a date, like 2026-12-31.` : `${label} could not be understood.`;
  if (v.typeMismatch) return kind === "email" ? `${label} needs an email address, like ann@example.com.` : kind === "url" ? `${label} needs a web address, like https://example.com.` : `${label} could not be understood.`;
  if (v.tooShort) return `${label} needs at least ${String(control.minLength ?? 0)} characters. This has ${String(length)}.`;
  if (v.tooLong) return `${label} takes at most ${String(control.maxLength ?? 0)} characters. This has ${String(length)}.`;
  if (v.rangeUnderflow) return `${label} needs to be ${String(control.min)} or more.`;
  if (v.rangeOverflow) return `${label} needs to be ${String(control.max)} or less.`;
  if (v.stepMismatch) return !control.step || control.step === "1" ? `${label} needs a whole number, like ${String(Math.max(1, Math.round(Number(value))))}.` : `${label} goes in steps of ${control.step}.`;
  if (v.patternMismatch) return control.title ? `${label}: ${control.title}` : control.hint ? `${label} is not in the form it needs. ${control.hint}` : `${label} is not in the form it needs. Check it and try again.`;
  if (v.customError) return control.message || `${label} could not be understood.`;
  return undefined;
}

type Checked = HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement;
/** The text of what describes a control (its hint, not a message shown at it), for a message that says what form a value takes. */
const hintOf = (control: Element) => (control.getAttribute("aria-describedby") ?? "").split(/\s+/u).filter(Boolean)
  .flatMap((id) => document.getElementById(id) ?? []).filter((item) => !item.matches('[role="alert"]')).map((item) => item.textContent.trim()).join(" ") || null;
/** The name a control's message uses: its label, or a radio group's legend. */
const nameOf = (control: Checked) => {
  const legend = control instanceof HTMLInputElement && control.type === "radio" ? control.closest("fieldset")?.querySelector("legend")?.textContent.trim() : undefined;
  return legend || labelOf(control as TextControl);
};

/**
 * The form's own constraint check (it sets noValidate): the first control in document order that the browser would refuse,
 * with the sentence to show at it. A field with a `pattern` is made to fit first where a forgiving form of its text does
 * (case, spaces, dashes); a text field marked `data-normalise="number"` is held to its `min` and `max`; the hidden value of a
 * picker marked `data-required` (what to choose) is refused at the picker's own button, which `data-control` names.
 */
function constraintProblem(form: HTMLFormElement): { field: HTMLElement; text: string } | undefined {
  for (const item of form.elements) {
    if (item instanceof HTMLInputElement && item.type === "hidden") {
      const control = item.dataset.control ? document.getElementById(item.dataset.control) : null;
      if (item.dataset.required !== undefined && item.value === "" && control && !control.matches(":disabled")) {
        // Named by its own words, else by what its aria-labelledby points at (a settings row's label), without "(optional)".
        const named = item.dataset.required || (control.getAttribute("aria-labelledby") ?? "").split(/\s+/u).map((id) => document.getElementById(id)?.textContent ?? "")
          .join(" ").replace(/\s*\(.*$/u, "").trim().toLowerCase();
        return { field: control, text: `Choose ${named || "an option"} to continue.` };
      }
      continue;
    }
    if (!(item instanceof HTMLInputElement || item instanceof HTMLSelectElement || item instanceof HTMLTextAreaElement) || !item.willValidate) continue;
    const control: Checked = item;
    if (control instanceof HTMLInputElement && control.pattern && control.value !== "" && control.validity.patternMismatch) {
      const fitted = forgivePattern(control.value, control.pattern);
      if (fitted !== undefined) control.value = fitted;
    }
    const label = nameOf(control);
    if (control instanceof HTMLInputElement && control.dataset.normalise === "number" && control.value !== "") {
      const number = Number(control.value), min = control.getAttribute("min"), max = control.getAttribute("max");
      if (min !== null && number < Number(min)) return { field: control, text: `${label} needs to be ${min} or more.` };
      if (max !== null && number > Number(max)) return { field: control, text: `${label} needs to be ${max} or less.` };
    }
    const text = validityProblem({ kind: control.type, label, value: control.value, validity: control.validity, min: control.getAttribute("min"), max: control.getAttribute("max"),
      step: control.getAttribute("step"), title: control.getAttribute("title"), minLength: "minLength" in control ? control.minLength : undefined,
      maxLength: "maxLength" in control ? control.maxLength : undefined, hint: hintOf(control), message: control.validationMessage });
    if (text) return { field: control, text };
  }
  return undefined;
}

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
 * The browser's own check is off (`noValidate`): the form checks `required`, `type` (email, url, number), `pattern`, `min`/`max`,
 * `minlength`/`maxlength` and `step` itself, after making the text strict (a `pattern` field is fitted by case and spaces
 * first), and shows the first problem at its field. Its submit button says busy while the action runs.
 *
 * A form whose fieldset is disabled while its action runs. `submit` gets the fields and runs the action, which restores
 * focus. A required text field with only white space, and a new password of a wrong length, are refused before that. An error appears in the form (see
 * `showFailure`) and goes away on the next edit; `refuses` names the fields a problem code is about, for a refusal that does
 * not name them itself (`codeFields` has the common ones). `fieldset={false}` leaves the fields as direct children, for a one-line form laid out by itself.
 */
export function Form({ children, action, submit, refuses = {}, fieldset = true, ...rest }: {
  action: Action; submit: (fields: FormData, form: HTMLFormElement) => void; refuses?: Record<string, string[]>; fieldset?: boolean;
} & Omit<ComponentProps<"form">, "action" | "ref" | "onSubmit" | "onInput" | "noValidate">) {
  const key = useId();
  const ref = useRef<HTMLFormElement>(null);
  const failure = action.failure?.form === key ? action.failure : undefined;
  const codes = useRef(refuses);
  useLayoutEffect(() => { codes.current = refuses; });
  useLayoutEffect(() => failure && ref.current ? showFailure(ref.current, failure, codes.current) : undefined, [failure]);
  // The button that sent the form says busy while its action runs (Doherty threshold): a spinner before its words at once
  // (ux.css), not only the greyed-out look of the disabled fieldset.
  const sender = useRef<HTMLElement | null>(null);
  useLayoutEffect(() => {
    const button = sender.current;
    if (!action.busy || !button) return;
    button.setAttribute("aria-busy", "true");
    return () => { button.removeAttribute("aria-busy"); };
  }, [action.busy]);
  function onSubmit(event: SubmitEvent<HTMLFormElement>) {
    // A form in a dialog rendered inside this one reports its submit here too.
    if (event.target !== event.currentTarget) return;
    event.preventDefault();
    const form = event.currentTarget;
    // Forgiving first, then strict (Postel's law): what can be understood is made strict, and only then is anything refused,
    // at its field, in words that say what to do. The browser's own bubbles are off (noValidate).
    const blank = [...form.elements].find(isBlank);
    if (blank) { action.fail(`${labelOf(blank)} can’t be blank. Fill it in to continue.`, blank); return; }
    const unclear = normalise(form);
    if (unclear) { action.fail(unclear.text, unclear.field); return; }
    const refused = constraintProblem(form);
    if (refused) { action.fail(refused.text, refused.field); return; }
    for (const item of form.querySelectorAll<HTMLInputElement>("input[autocomplete=new-password]")) {
      const problem = passwordProblem(item.value);
      if (problem) { action.fail(problem, item); return; }
    }
    const { submitter } = event.nativeEvent;
    sender.current = submitter instanceof HTMLElement && form.contains(submitter) ? submitter : form.querySelector<HTMLElement>("button[type=submit], button:not([type])");
    submit(new FormData(form), form);
  }
  return <form {...rest} ref={ref} noValidate data-form={key} data-action={action.id} onSubmit={onSubmit}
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

/**
 * A field of several lines with the keys said under it (Jakob's law): "Enter starts a new line. Ctrl Enter saves the
 * milestone." `submit` is what Ctrl/⌘ Enter does in its form or dialog (`Form` and `Dialog` send it from a textarea); `hint` is
 * any other help, said first. The name comes from `label` alone; the hint describes it.
 */
export function TextAreaField({ label, submit, otherwise, hint, ...props }: TextareaHTMLAttributes<HTMLTextAreaElement> & {
  label: ReactNode; submit: string | undefined; hint?: ReactNode;
  /** Without `submit` (no form sends it): how the text is kept ("Save draft keeps it."); by default it saves by itself. */
  otherwise?: string | undefined;
}) {
  const id = useId();
  return <label className="field"><span id={`${id}-label`}>{label}</span>
    <textarea aria-labelledby={`${id}-label`} aria-describedby={`${id}-hint`} {...props} />
    <span id={`${id}-hint`} className="hint">{hint}{hint ? " " : ""}<span className="keys-hint">{enterKeys({ submit, ...(otherwise !== undefined && { otherwise }) })}</span></span></label>;
}

/**
 * A time of day typed as people write it: "9", "9:00", "9am", "0900", "21.30", "noon" (Postel's law), sent as HH:MM like the
 * browser's time input did. While it is typed the time it was read as is said under it; `onTime` gets each time it
 * understands, and leaving the field shows that time in its strict form. In a `Form` (`data-normalise="time"`) the text is
 * made strict on submit too, and refused at the field when it cannot be read. Controlled with `value`, or not with `defaultValue`.
 */
export function TimeField({ label, value, defaultValue, onTime, ...props }: Omit<InputHTMLAttributes<HTMLInputElement>, "value" | "defaultValue" | "onChange" | "type"> & {
  label: string; value?: string; defaultValue?: string; onTime?: (time: string) => void;
}) {
  const id = useId();
  const [typed, setTyped] = useState<string>();
  const [own, setOwn] = useState(defaultValue ?? "");
  const text = typed ?? value ?? own;
  const read = parseTime(text);
  const unread = typed !== undefined && typed.trim() !== "" && !read;
  return <label className="field"><span id={`${id}-label`}>{label}</span>
    <input {...props} type="text" autoComplete="off" spellCheck={false} data-normalise="time" placeholder="e.g. 9:00, 9am or 21:30" value={text}
      aria-labelledby={`${id}-label`} aria-describedby={typed !== undefined ? id : undefined} aria-invalid={unread ? true : undefined}
      onChange={(event) => { setTyped(event.target.value); const next = parseTime(event.target.value); if (next) { setOwn(next); onTime?.(next); } }}
      onBlur={() => { if (read) setTyped(undefined); }} />
    {typed !== undefined && <span id={id} className="hint">{read ? `Read as ${read}.` : "Type a time like 9:00, 9am or 21:30."}</span>}</label>;
}

/**
 * A whole number typed as people write it ("1,234", " 12 "; Postel's law) for a field held in state: `onCount` gets each number
 * it understands, cut to a whole number and held to `min`..`max`; leaving the field shows the number that was taken. Text
 * it cannot read is kept as typed and marked invalid (and refused at the field by a `Form`, `data-normalise="number"`). With
 * `onClear`, emptying the field is an answer too ("none", e.g. no limit).
 */
export function CountInput({ value, onCount, onClear, min, max, ...props }: Omit<InputHTMLAttributes<HTMLInputElement>, "value" | "defaultValue" | "onChange" | "type" | "min" | "max"> & {
  value: number | undefined; onCount: (count: number) => void; onClear?: (() => void) | undefined; min: number; max: number;
}) {
  const [typed, setTyped] = useState<string>();
  const read = (text: string) => { const number = parseNumber(text); return number === undefined ? undefined : Math.min(max, Math.max(min, Math.trunc(number))); };
  return <input {...props} type="text" inputMode="numeric" data-normalise="number" autoComplete="off" min={min} max={max}
    value={typed ?? (value === undefined ? "" : String(value))} aria-invalid={typed?.trim() && read(typed) === undefined ? true : undefined}
    onChange={(event) => {
      setTyped(event.target.value);
      if (!event.target.value.trim()) { onClear?.(); return; }
      const count = read(event.target.value);
      if (count !== undefined) onCount(count);
    }}
    onBlur={() => { if (typed === undefined || !typed.trim() || read(typed) !== undefined) setTyped(undefined); }} />;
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
/**
 * The next step after a refusal that people can take themselves, by the problem's code (peak-end rule: a failure says how to
 * go on), or undefined where the server's own words already say it.
 */
export function wayOn(code: string | undefined): string | undefined {
  switch (code) {
    case "forbidden": case "not_allowed": case "insufficient_role": return "Ask a workspace administrator if you need to do this.";
    case "rate_limited": case "too_many_requests": return "Wait a moment, then try again.";
    case "version_conflict": case "stale_version": return "Nothing you typed is lost: copy it, open the item again, then paste it back.";
    case "unavailable": case "service_unavailable": return "Try again in a moment.";
    default: return undefined;
  }
}

/**
 * An action's failure, in words, where the action was started (no field answers for it). Optional: `kept` (what was kept:
 * "Your changes are still here."), `code` (the problem's code, for a next step people can take: `wayOn`), and `onRetry` with
 * `retryLabel` and `busy` for a failure that trying again can fix. Without them it is the plain error notice it always was.
 */
export function Alert({ children, id, kept, code, onRetry, retryLabel = "Try again", busy = false }: {
  children: ReactNode; id?: string; kept?: ReactNode; code?: string | undefined; onRetry?: (() => void) | undefined; retryLabel?: string; busy?: boolean;
}) {
  if (!children) return null;
  const next = wayOn(code);
  if (!kept && !next && !onRetry) return <p className="notice error" role="alert" id={id}>{children}</p>;
  return <div className="notice error alert-more" role="alert" id={id}>
    <p>{children}{next && <> {next}</>}</p>
    {kept && <p className="alert-kept">{kept}</p>}
    {onRetry && <p><button type="button" className="secondary" aria-busy={busy || undefined} onClick={() => { if (!busy) onRetry(); }}>{retryLabel}</button></p>}
  </div>;
}

/**
 * Task items done out of all in the description (ADR 0060); nothing when it has none. The bar is the shared one (`Bar`,
 * ux/Progress.tsx), so every count of done things looks the same (similarity); complete, it turns the success colour.
 */
export function Checklist({ checklist }: { checklist?: { total: number; done: number } | undefined }) {
  if (!checklist) return null;
  const { done, total } = checklist;
  const words = `${String(done)} of ${String(total)} done`;
  return <span className={total > 0 && done >= total ? "checklist ux-progress complete" : "checklist ux-progress"}>
    <Bar label={`Checklist: ${words}`} max={total} now={Math.min(done, total)} valueText={words} parts={[{ share: total > 0 ? (Math.min(done, total) / total) * 100 : 0 }]} />
    <span aria-hidden="true">{done}/{total}</span>
  </span>;
}
