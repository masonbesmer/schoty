import { useEffect, useRef } from "react";
import { Dialog, DialogActions } from "./Dialog.tsx";
import { chord, shortcutKey } from "./keyboard.ts";
import { followKey, inItems, wayOf } from "./listKeys.ts";

export type ShortcutAction = "new-issue" | "search" | "home" | "inbox" | "boards" | "settings" | "help";

/**
 * The single-key shortcuts (V12-9), as shown in the shortcut list and beside palette commands; `aliases` find them in the palette.
 * The two most used come first and the list of all of them last (serial position effect). "/" goes to the search field, as on
 * most sites with a search (Jakob's law).
 */
export const shortcuts: { action: ShortcutAction; keys: string[]; label: string; aliases?: string }[] = [
  { action: "new-issue", keys: ["C"], label: "New issue", aliases: "create add" },
  { action: "search", keys: ["/"], label: "Search", aliases: "find look up" },
  { action: "home", keys: ["G", "M"], label: "Go to My work" },
  { action: "inbox", keys: ["G", "I"], label: "Go to Inbox" },
  { action: "boards", keys: ["G", "B"], label: "Go to Board" },
  { action: "settings", keys: ["G", "S"], label: "Go to Settings" },
  { action: "help", keys: ["?"], label: "Show keyboard shortcuts", aliases: "help hotkeys" },
];
export const shortcutOf = (action: ShortcutAction) => shortcuts.find((item) => item.action === action)?.keys;
/** The keys of a shortcut as a tooltip shows them ("C", "G then I"). */
export const tipKeys = (action: ShortcutAction) => shortcutOf(action)?.join(" then ");

/** Opens the list of keyboard shortcuts from anywhere (the account menu), where the shell listens (`useShortcutListRequest`). */
const listAsked = "schoty:shortcut-list";
export const showShortcutList = () => { dispatchEvent(new Event(listAsked)); };
export function useShortcutListRequest(open: () => void) {
  useEffect(() => {
    addEventListener(listAsked, open);
    return () => { removeEventListener(listAsked, open); };
  }, [open]);
}
/** For `aria-keyshortcuts`, which has no key sequences: single keys only. */
export const ariaKeys = (action: ShortcutAction) => { const keys = shortcutOf(action); return keys?.length === 1 ? keys[0] : undefined; };

/**
 * Typing in a field, or a dialog, popover or menu that is open, owns the keyboard. A row's checkbox takes no text, so the keys that
 * go from row to row (`moving`) work on it too.
 */
export function busy(target: EventTarget | null, moving = false) {
  const element = target instanceof Element ? target : null;
  if (!(moving && element?.matches(".row-check input")) && element?.closest("input, textarea, select, [contenteditable]:not([contenteditable='false']), [role='textbox'], [role='combobox']")) return true;
  // A tooltip (ADR 0092) is a manual popover too, but it never owns the keyboard.
  return document.querySelector("dialog[open], :popover-open:not(.tooltip, .toast), [role='menu']") !== null;
}

/** A shortcut key within this long after a typed character is taken as more typing, not a shortcut. */
const typingPause = 1000;

/**
 * Listens for the shortcuts on the window. `G` waits 1.5 seconds for its second key. Keys with Ctrl, ⌘ or Alt,
 * repeats, and keys meant for a field, dialog or menu are left alone. So is a key within a second of other
 * characters typed into no field: a sentence that goes on after focus left its field (a reply box closing) must not
 * open New issue with its "c" and fill the title with the rest (A17-11). The keys that move through a list or a board
 * (`listKeys.ts`) are heard here too, under the same conditions; held down, they go on.
 */
export function useShortcuts(run: (action: ShortcutAction) => void) {
  const action = useRef(run);
  useEffect(() => { action.current = run; }, [run]);
  useEffect(() => {
    let leader = 0;
    let typed = 0;
    const listener = (event: KeyboardEvent) => {
      // Shift on its way to a capital, or Caps Lock, is no key of its own: G keeps waiting (P03-016).
      if (event.key === "Shift" || event.key === "CapsLock") return;
      const printable = event.key.length === 1 && !event.ctrlKey && !event.metaKey && !event.altKey;
      if (event.defaultPrevented || event.isComposing || event.ctrlKey || event.metaKey || event.altKey) { leader = 0; return; }
      const way = leader ? undefined : wayOf(event);
      if (busy(event.target, way !== undefined)) { leader = 0; return; }
      const among = way !== undefined && inItems(event.target);
      const sentence = printable && !leader && !among && Date.now() - typed < typingPause;
      if (way && !sentence && followKey(event, way)) { event.preventDefault(); return; }
      // At the end of the list, or of the row: nothing more to do with the letter.
      if (among && printable) return;
      if (event.repeat) { leader = 0; return; }
      if (sentence) { typed = Date.now(); return; }
      const key = shortcutKey(event);
      const second = leader && Date.now() - leader < 1500 ? ({ m: "home", i: "inbox", b: "boards", s: "settings" } as const)[key as "m"] : undefined;
      leader = 0;
      const chosen: ShortcutAction | undefined = second ?? (key === "c" ? "new-issue" : key === "?" ? "help" : key === "/" ? "search" : undefined);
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

/** What the other keys do, by where they work (P03-018); single keys and `G` sequences are in `shortcuts`. */
const elsewhere: { place: string; keys: [string, string][] }[] = [
  { place: "On a board or list", keys: [
    ["Go to the next or previous issue", "J, K, ↓ or ↑"], ["Go to the lane beside, or through the values of a row that you can change", "H, L, ← or →"], ["Open the focused issue, or change the focused value", "Enter"],
    ["Move the focused card, or an issue in the backlog", chord("Alt ← ↑ ↓ →")], ["Open the actions menu of the focused issue", chord("Shift F10")]] },
  { place: "In the inbox", keys: [["Go to the next or previous notification", "J, K, ↓ or ↑"], ["Mark the focused notification read or unread", "E"],
    ["Mark it done (archive it), or move it back from Archived", "D or Y"], ["Snooze it: open its snooze choices", "H"], ["Open its issue", "Enter"]] },
  { place: "In an issue", keys: [
    ["Close the issue", "Esc"], ["Save the title", "Enter"], ["Send a comment", "Enter"], ["Start a new line in a comment", chord("Shift Enter")], ["Create the issue being written", chord("Ctrl Enter")]] },
  { place: "In the text editor", keys: [
    ["Bold, italic, underline", `${chord("Ctrl B")}, ${chord("Ctrl I")}, ${chord("Ctrl U")}`], ["Strikethrough", chord("Ctrl Shift S")], ["Inline code", chord("Ctrl E")], ["Link the selected text", chord("Ctrl K")], ["Go to the format menu of the selected text", chord("Alt F10")],
    ["Heading 1, 2 or 3", `${chord("Ctrl Alt 1")}, 2, 3`], ["Numbered, bulleted or check list", `${chord("Ctrl Shift 7")}, 8, 9`], ["Quote", chord("Ctrl Shift B")],
    ["Mention a person", "@"], ["Start a code block", "```"], ["Paste as plain text", chord("Ctrl Shift V")]] },
  { place: "In a calendar", keys: [["Move by day or week", "← ↑ ↓ →"], ["Move by month", "Page Up, Page Down"]] },
  // The conventions every dialog, menu and form keeps (Jakob's law); Undo follows an action that can be taken back.
  { place: "In dialogs, menus and forms", keys: [
    ["Close the dialog, menu or popup", "Esc"], ["Send a one-line form", "Enter"], ["Send a form from a field of several lines", chord("Ctrl Enter")],
    ["Filter a long menu", "Type"], ["Undo the last action, while its message shows", chord("Ctrl Z")]] },
];

export function ShortcutList({ onClose }: { onClose: () => void }) {
  const titled = (place: string, rows: { label: string; keys: string[] }[]) => <tbody key={place}>
    <tr><th colSpan={2} scope="rowgroup">{place}</th></tr>
    {rows.map((row) => <tr key={row.label}><td>{row.label}</td><td><Keys keys={row.keys} /></td></tr>)}
  </tbody>;
  return <Dialog title="Keyboard shortcuts" className="shortcuts-dialog" onClose={onClose}>
    {/* The list scrolls and Close stays; focus starts in the list, so the arrow keys scroll it. */}
    <div className="shortcut-scroll" role="region" aria-label="Shortcuts" tabIndex={0} data-autofocus>
      <table className="shortcut-list">
        <caption className="visually-hidden">Keyboard shortcuts</caption>
        <thead><tr><th scope="col">Action</th><th scope="col">Keys</th></tr></thead>
        {titled("Anywhere", [...shortcuts, { label: "Open commands", keys: [chord("Ctrl K")] }])}
        {elsewhere.map(({ place, keys }) => titled(place, keys.map(([label, key]) => ({ label, keys: [key] }))))}
      </table>
    </div>
    <p className="hint">Single-key shortcuts do nothing while you type in a field or while a dialog or menu is open.</p>
    <DialogActions cancel="Close" />
  </Dialog>;
}
