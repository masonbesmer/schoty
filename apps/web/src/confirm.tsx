import { useId, useState, useSyncExternalStore } from "react";
import { flushSync } from "react-dom";
import { Dialog, DialogActions } from "./Dialog.tsx";

/**
 * Confirmation of what cannot be undone (Laws of UX: cognitive bias, Tesler's law, Flow, Jakob's law). For anything that can
 * be taken back, do not ask: do it and offer Undo (`announce(text, { undo })` in announce.tsx).
 *
 *   ask({ title: "Delete project?", object: "Atlas (ATL)", detail: "Its 120 issues and their history are deleted for everyone.",
 *         action: "Delete project", typed: "Atlas" }, () => remove());
 *
 * - `title` asks the question with its verb ("Delete project?"); `object` names exactly what is affected (the issue key and
 *   title, the project's name), so the person does not have to remember it from the screen behind; `detail` says the
 *   consequence: what goes, for whom, and that it cannot be undone.
 * - `action` is the verb of the button ("Delete project", "Revoke token"), never "OK" or "Yes": a vague label is replaced by
 *   "Continue" and the title then carries the verb.
 * - The safe button (Cancel) has focus when it opens, so a stray Enter does nothing (default bias); the action is the red
 *   filled button at the far right (`tone: "danger"`, the default).
 * - `typed`: the action stays disabled until this text (a name) is typed, letter case included, for the gravest cases (A03-13).
 * - `dismiss` renames Cancel, for an action that is itself a cancel.
 * - `tone: "primary"` draws the normal primary button, for a question that destroys nothing (release, publish, leave a page).
 */
export type Question = { title: string; object?: string | undefined; detail?: string | undefined; action: string; typed?: string | undefined; dismiss?: string | undefined; tone?: "danger" | "primary" | undefined };
let open: (Question & { onConfirm: () => void; id: number }) | undefined;
let asked = 0;
const listeners = new Set<() => void>();
const show = (next: typeof open) => { open = next; listeners.forEach((listener) => { listener(); }); };
const subscribe = (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener); }; };

/** A button label that says nothing about what happens is not used: the title carries the verb instead. */
export const actionLabel = (action: string) => /^\s*(ok|okay|yes|confirm|sure|go)\s*[.!]?\s*$/iu.test(action) ? "Continue" : action;

/**
 * Asks before an action (a destructive one unless `tone` says otherwise) in an app dialog instead of the browser’s confirm box (V12-10). `onConfirm` runs only when
 * the user presses the action button; Cancel, Escape and × do nothing. The app renders one `Confirmer`.
 */
export function ask(question: Question, onConfirm: () => void) { show({ ...question, onConfirm, id: ++asked }); }

export function Confirmer() {
  const question = useSyncExternalStore(subscribe, () => open);
  if (!question) return null;
  return <Asking key={question.id} question={question} />;
}

function Asking({ question }: { question: NonNullable<typeof open> }) {
  const [typed, setTyped] = useState("");
  const note = useId();
  const name = question.typed?.trim();
  const danger = question.tone !== "primary";
  // What is typed so far may still become the name; anything else is told at once, since the button cannot say why it is off.
  const wrong = name !== undefined && !name.startsWith(typed.trim());
  // The dialog leaves the page and focus goes back to the button that asked before any action runs, so the action knows it.
  const cancel = () => { flushSync(() => { show(undefined); }); };
  return <Dialog title={question.title} onClose={cancel} className={danger ? "confirm-dialog danger-dialog" : "confirm-dialog"}>
    {question.object && <p className="confirm-object"><strong>{question.object}</strong></p>}
    {question.detail && <p className={danger ? "confirm-detail notice warning" : "confirm-detail"}>{question.detail}</p>}
    {name !== undefined && <>
      <label className="field"><span>Type <code>{name}</code> to confirm</span>
        <input value={typed} data-autofocus autoComplete="off" spellCheck={false} aria-describedby={note} onChange={(event) => { setTyped(event.target.value); }} /></label>
      <p id={note} role="status" className="hint typed-note">{wrong ? "That does not match. Capital letters count." : "Type the whole name. Capital letters count."}</p>
    </>}
    <DialogActions safe={question.typed === undefined} {...(question.dismiss && { cancel: question.dismiss })}>
      <button type="button" className={danger ? "danger-fill" : "primary"} disabled={name !== undefined && typed.trim() !== name}
        onClick={() => { cancel(); question.onConfirm(); }}>{actionLabel(question.action)}</button>
    </DialogActions>
  </Dialog>;
}
