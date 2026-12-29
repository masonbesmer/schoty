/**
 * The key a shortcut is matched against, in lower case. A layout without Latin letters (Russian, Greek, Hebrew…) types
 * another character there, so the letter printed on that key counts (P03-017); a Latin layout (Dvorak, AZERTY) keeps its own.
 */
export function shortcutKey({ key, code, shiftKey }: { key: string; code: string; shiftKey: boolean }): string {
  if (key.length === 1 && key > "\x7f") {
    const letter = /^Key([A-Z])$/u.exec(code)?.[1];
    if (letter) return letter.toLowerCase();
    if (code === "Slash" && shiftKey) return "?";
  }
  return key.toLowerCase();
}

const isMac = typeof navigator !== "undefined" && /Mac|iPhone|iPad/u.test(navigator.userAgent);

/** Keys pressed together as this device writes them: "Ctrl Shift S" is "⌘⇧S" on a Mac. */
export const chord = (keys: string, mac = isMac) => mac ? keys.replaceAll("Ctrl ", "⌘").replaceAll("Shift ", "⇧").replaceAll("Alt ", "⌥") : keys;

/** Ctrl Enter, or Cmd Enter on a Mac: sends a form from a multi-line field or anywhere in a dialog (Jakob's law). */
export const isSubmitChord = (event: { key: string; ctrlKey: boolean; metaKey: boolean; altKey: boolean; shiftKey: boolean; nativeEvent?: { isComposing?: boolean } }) =>
  event.key === "Enter" && (event.ctrlKey || event.metaKey) && !event.altKey && !event.shiftKey && !event.nativeEvent?.isComposing;
