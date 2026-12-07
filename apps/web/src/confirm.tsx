import { useSyncExternalStore } from "react";
import { flushSync } from "react-dom";
import { Dialog } from "./Dialog.tsx";

type Question = { title: string; detail?: string; action: string };
let open: (Question & { onConfirm: () => void; opener: Element | null }) | undefined;
const listeners = new Set<() => void>();
const show = (next: typeof open) => { open = next; listeners.forEach((listener) => { listener(); }); };
const subscribe = (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener); }; };

/**
 * Asks before a destructive action in an app dialog instead of the browser’s confirm box (V12-10). `onConfirm` runs only when
 * the user presses the action button; Cancel, Escape and × do nothing. The app renders one `Confirmer`.
 */
export function ask(question: Question, onConfirm: () => void) { show({ ...question, onConfirm, opener: document.activeElement }); }

export function Confirmer() {
  const question = useSyncExternalStore(subscribe, () => open);
  if (!question) return null;
  // The dialog leaves the page first, then focus goes back to the button that asked, before any action runs.
  const cancel = () => {
    flushSync(() => { show(undefined); });
    if (question.opener instanceof HTMLElement && question.opener.isConnected) question.opener.focus();
  };
  return <Dialog title={question.title} onClose={cancel}>
    {question.detail && <p>{question.detail}</p>}
    <div className="actions">
      <button type="button" className="danger-fill" onClick={() => { cancel(); question.onConfirm(); }}>{question.action}</button>
      <button type="button" className="secondary" data-autofocus onClick={cancel}>Cancel</button>
    </div>
  </Dialog>;
}
