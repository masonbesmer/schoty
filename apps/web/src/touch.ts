/**
 * Touch screens (a coarse pointer): opening a dialog or popover there must not focus a text field, since that raises the
 * on-screen keyboard and, on iOS Safari, zooms the page to the field. The user taps the field to type.
 */
export const isTouch = () => typeof matchMedia === "function" && matchMedia("(pointer: coarse)").matches;

/** A control that takes typed text (and so brings up the keyboard on a touch screen). */
export function takesTyping(element: Element | null): boolean {
  if (!element) return false;
  if (element instanceof HTMLTextAreaElement) return true;
  if (element instanceof HTMLInputElement) return !["checkbox", "radio", "button", "submit", "reset", "file", "range", "color", "hidden"].includes(element.type);
  return element instanceof HTMLElement && element.isContentEditable;
}
