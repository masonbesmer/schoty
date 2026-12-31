/**
 * Cue what changed (Laws of UX: selective attention, change blindness, working memory, Doherty threshold).
 *
 *   flashChanged(row, "ATL-12 moved to Done by Ann.")     an item changed by someone else or by an action elsewhere on screen
 *   const ref = useFlashOnChange<HTMLLIElement>(issue.version, `${issue.key} was updated.`);   on an element whose value can change under the reader
 *
 * The changed element gets `data-changed` for --flash (1.6s): a tint that fades and an accent edge at its start (styles in
 * ux.css), so the eye is drawn to it; under reduced motion the edge and tint stand still for that time and then go. The
 * words, when given, are said by the polite live region (announce's), so a screen reader hears the change too. Cue one
 * change at a time: several at once compete (change blindness).
 */
import { useLayoutEffect, useRef } from "react";

const FLASH_MS = 1600;
const timers = new WeakMap<Element, ReturnType<typeof setTimeout>>();

/** Marks `element` as just changed for a moment and, with `text`, says what changed to screen readers. */
export function flashChanged(element: Element | null | undefined, text?: string) {
  if (element) {
    clearTimeout(timers.get(element));
    // Restarted when it changes again during its flash: the attribute goes for a frame so the animation runs anew.
    element.removeAttribute("data-changed");
    requestAnimationFrame(() => {
      element.setAttribute("data-changed", "");
      timers.set(element, setTimeout(() => { element.removeAttribute("data-changed"); timers.delete(element); }, FLASH_MS));
    });
  }
  if (text) {
    const region = document.getElementById("announcer");
    if (region) { region.textContent = ""; requestAnimationFrame(() => { region.textContent = text; }); }
  }
}

/**
 * A ref for an element that flashes whenever `value` changes after it was first drawn (a version number, an updated-at
 * time, a status). The first value never flashes. `text` is said with it.
 */
export function useFlashOnChange<T extends Element>(value: unknown, text?: string) {
  const ref = useRef<T>(null);
  const last = useRef(value);
  useLayoutEffect(() => {
    if (Object.is(last.current, value)) return;
    last.current = value;
    flashChanged(ref.current, text);
  }, [value, text]);
  return ref;
}
