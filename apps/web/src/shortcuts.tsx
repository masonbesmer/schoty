import { useEffect, useRef } from "react";
import { Dialog } from "./Dialog.tsx";

export type ShortcutAction = "new-issue" | "home" | "inbox" | "boards" | "settings" | "help";

/** The single-key shortcuts (V12-9), as shown in the shortcut list and beside palette commands. */
export const shortcuts: { action: ShortcutAction; keys: string[]; label: string }[] = [
  { action: "new-issue", keys: ["C"], label: "New issue" },
  { action: "home", keys: ["G", "M"], label: "Go to My work" },
  { action: "inbox", keys: ["G", "I"], label: "Go to Inbox" },
  { action: "boards", keys: ["G", "B"], label: "Go to Projects (in the sidebar)" },
  { action: "settings", keys: ["G", "S"], label: "Go to Settings" },
  { action: "help", keys: ["?"], label: "Show keyboard shortcuts" },
];
export const shortcutOf = (action: ShortcutAction) => shortcuts.find((item) => item.action === action)?.keys;
/** For `aria-keyshortcuts`, which has no key sequences: single keys only. */
export const ariaKeys = (action: ShortcutAction) => { const keys = shortcutOf(action); return keys?.length === 1 ? keys[0] : undefined; };

/** Typing in a field, or a dialog, popover or menu that is open, owns the keyboard. */
function busy(target: EventTarget | null) {
  const element = target instanceof Element ? target : null;
  if (element?.closest("input, textarea, select, [contenteditable]:not([contenteditable='false']), [role='textbox'], [role='combobox']")) return true;
  // A tooltip (ADR 0092) is a manual popover too, but it never owns the keyboard.
  return document.querySelector("dialog[open], :popover-open:not(.tooltip), [role='menu']") !== null;
}

/** A shortcut key within this long after a typed character is taken as more typing, not a shortcut. */
const typingPause = 1000;

/**
 * Listens for the shortcuts on the window. `G` waits 1.5 seconds for its second key. Keys with Ctrl, ⌘ or Alt,
 * repeats, and keys meant for a field, dialog or menu are left alone. So is a key within a second of other
 * characters typed into no field: a sentence that goes on after focus left its field (a reply box closing) must not
 * open New issue with its "c" and fill the title with the rest (A17-11).
 */
export function useShortcuts(run: (action: ShortcutAction) => void) {
  const action = useRef(run);
  useEffect(() => { action.current = run; }, [run]);
  useEffect(() => {
    let leader = 0;
    let typed = 0;
    const listener = (event: KeyboardEvent) => {
      const printable = event.key.length === 1 && !event.ctrlKey && !event.metaKey && !event.altKey;
      if (event.defaultPrevented || event.repeat || event.isComposing || event.ctrlKey || event.metaKey || event.altKey || busy(event.target)) { leader = 0; return; }
      if (printable && !leader && Date.now() - typed < typingPause) { typed = Date.now(); return; }
      const key = event.key.toLowerCase();
      const second = leader && Date.now() - leader < 1500 ? ({ m: "home", i: "inbox", b: "boards", s: "settings" } as const)[key as "m"] : undefined;
      leader = 0;
      const chosen: ShortcutAction | undefined = second ?? (key === "c" ? "new-issue" : event.key === "?" ? "help" : undefined);
      if (key === "g" && !second) { leader = Date.now(); event.preventDefault(); return; }
      if (!chosen) { if (printable) typed = Date.now(); return; }
      event.preventDefault();
      action.current(chosen);
    };
    window.addEventListener("keydown", listener);
    return () => { window.removeEventListener("keydown", listener); };
  }, []);
}

export const Keys = ({ keys }: { keys: string[] }) => <span className="keys">{keys.map((key, at) =>
  <span key={key}>{at > 0 && <span className="muted"> then </span>}<kbd>{key}</kbd></span>)}</span>;

export function ShortcutList({ onClose }: { onClose: () => void }) {
  const mac = /Mac|iPhone|iPad/u.test(navigator.userAgent);
  return <Dialog title="Keyboard shortcuts" onClose={onClose}>
    <table className="shortcut-list">
      <caption className="visually-hidden">Keyboard shortcuts</caption>
      <thead><tr><th scope="col">Action</th><th scope="col">Keys</th></tr></thead>
      <tbody>
        {shortcuts.map((item) => <tr key={item.action}><td>{item.label}</td><td><Keys keys={item.keys} /></td></tr>)}
        <tr><td>Open commands</td><td><Keys keys={[mac ? "⌘K" : "Ctrl K"]} /></td></tr>
      </tbody>
    </table>
    <p className="hint">Shortcuts do nothing while you type in a field or while a dialog or menu is open.</p>
    <div className="actions"><button type="button" data-autofocus onClick={onClose}>Close</button></div>
  </Dialog>;
}
