import { useState, useSyncExternalStore } from "react";
import { flushSync } from "react-dom";
import { Dialog, DialogActions } from "./Dialog.tsx";

/**
 * `typed`: the action stays disabled until this text (a name) is typed, letter case included, for what cannot be undone (A03-13).
 * `dismiss` renames Cancel, for an action that is itself a cancel.
 */
type Question = { title: string; detail?: string; action: string; typed?: string; dismiss?: string };
let open: (Question & { onConfirm: () => void; id: number }) | undefined;
let asked = 0;
const listeners = new Set<() => void>();
const show = (next: typeof open) => { open = next; listeners.forEach((listener) => { listener(); }); };
const subscribe = (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener); }; };

/**
 * Asks before a destructive action in an app dialog instead of the browser’s confirm box (V12-10). `onConfirm` runs only when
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
  // The dialog leaves the page and focus goes back to the button that asked before any action runs, so the action knows it.
  const cancel = () => { flushSync(() => { show(undefined); }); };
  return <Dialog title={question.title} onClose={cancel}>
    {question.detail && <p>{question.detail}</p>}
    {question.typed !== undefined && <label className="field"><span>Type <code>{question.typed}</code> to confirm</span>
      <input value={typed} data-autofocus autoComplete="off" spellCheck={false} onChange={(event) => { setTyped(event.target.value); }} /></label>}
    <DialogActions safe={question.typed === undefined} {...(question.dismiss && { cancel: question.dismiss })}>
      <button type="button" className="danger-fill" disabled={question.typed !== undefined && typed.trim() !== question.typed.trim()}
        onClick={() => { cancel(); question.onConfirm(); }}>{question.action}</button>
    </DialogActions>
  </Dialog>;
}
