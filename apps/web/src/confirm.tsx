import { useState, useSyncExternalStore } from "react";
import { flushSync } from "react-dom";
import { Dialog } from "./Dialog.tsx";

/** `typed`: the action stays disabled until this text (a name) is typed exactly, for what cannot be undone (A03-13). */
type Question = { title: string; detail?: string; action: string; typed?: string };
let open: (Question & { onConfirm: () => void; opener: Element | null; id: number }) | undefined;
let asked = 0;
const listeners = new Set<() => void>();
const show = (next: typeof open) => { open = next; listeners.forEach((listener) => { listener(); }); };
const subscribe = (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener); }; };

/**
 * Asks before a destructive action in an app dialog instead of the browser’s confirm box (V12-10). `onConfirm` runs only when
 * the user presses the action button; Cancel, Escape and × do nothing. The app renders one `Confirmer`.
 */
export function ask(question: Question, onConfirm: () => void) { show({ ...question, onConfirm, opener: document.activeElement, id: ++asked }); }

export function Confirmer() {
  const question = useSyncExternalStore(subscribe, () => open);
  if (!question) return null;
  return <Asking key={question.id} question={question} />;
}

function Asking({ question }: { question: NonNullable<typeof open> }) {
  const [typed, setTyped] = useState("");
  // The dialog leaves the page first, then focus goes back to the button that asked, before any action runs.
  const cancel = () => {
    flushSync(() => { show(undefined); });
    if (question.opener instanceof HTMLElement && question.opener.isConnected) question.opener.focus();
  };
  return <Dialog title={question.title} onClose={cancel}>
    {question.detail && <p>{question.detail}</p>}
    {question.typed !== undefined && <label className="field"><span>Type {question.typed} to confirm</span>
      <input value={typed} data-autofocus autoComplete="off" spellCheck={false} onChange={(event) => { setTyped(event.target.value); }} /></label>}
    <div className="actions">
      <button type="button" className="danger-fill" disabled={question.typed !== undefined && typed !== question.typed}
        onClick={() => { cancel(); question.onConfirm(); }}>{question.action}</button>
      <button type="button" className="secondary" data-autofocus={question.typed === undefined || undefined} onClick={cancel}>Cancel</button>
    </div>
  </Dialog>;
}
