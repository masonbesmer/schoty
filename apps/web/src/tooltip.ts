import "./css/huly.css";
import "./css/tooltip.css";

/**
 * Huly-style hover text (ADR 0092): any element with `data-tooltip` shows its text in a small dark bubble 8px under it
 * (above when there is no room), centred and kept on screen. One shared layer serves the whole app: it follows the
 * pointer (after a short delay, then at once while moving between elements that have one) and keyboard focus, and hides
 * on leaving, pressing, scrolling or Escape. Touch shows nothing. The bubble repeats text the element already has as its
 * accessible name or description, so it is hidden from assistive tech; `data-tooltip` replaces the native `title`.
 */
export const tip = (text: string | undefined) => text ? { "data-tooltip": text } : {};

/** Before the first bubble shows; a pointer that moves on to another element with a tooltip within `WARM` gets it at once. */
const DELAY = 150;
const WARM = 400;
const GAP = 8;
const MARGIN = 8;

let installed = false;

export function installTooltips(root: Document = document) {
  if (installed) return;
  installed = true;
  const bubble = root.createElement("div");
  bubble.className = "tooltip";
  bubble.setAttribute("aria-hidden", "true");
  // A manual popover sits in the top layer, above dialogs and other popovers opened before it.
  bubble.popover = "manual";
  let target: HTMLElement | undefined;
  let timer: number | undefined;
  let hiddenAt = 0;

  const anchorOf = (node: EventTarget | null) => node instanceof Element ? node.closest<HTMLElement>("[data-tooltip]") ?? undefined : undefined;
  const place = (anchor: HTMLElement) => {
    const rect = anchor.getBoundingClientRect();
    const width = bubble.offsetWidth;
    const height = bubble.offsetHeight;
    let top = rect.bottom + GAP;
    if (top + height > innerHeight - MARGIN && rect.top - GAP - height >= MARGIN) top = rect.top - GAP - height;
    const left = Math.max(MARGIN, Math.min(rect.left + rect.width / 2 - width / 2, innerWidth - width - MARGIN));
    bubble.style.top = `${String(top)}px`;
    bubble.style.left = `${String(left)}px`;
  };
  const show = (anchor: HTMLElement) => {
    const text = anchor.dataset.tooltip;
    if (!text || !anchor.isConnected) return;
    if (!bubble.isConnected) root.body.append(bubble);
    bubble.textContent = text;
    if (!bubble.matches(":popover-open")) {
      // Focus that a popover moves while it is being shown (Enter on a chip, the Assignees picker) lands here inside that
      // show, where the browser refuses another one (A09-5, A15-14): the bubble then shows on the next task instead.
      try { bubble.showPopover(); } catch {
        window.setTimeout(() => { if (target === anchor) show(anchor); }, 0);
        return;
      }
    }
    place(anchor);
  };
  const hide = () => {
    window.clearTimeout(timer);
    timer = undefined;
    if (target) hiddenAt = Date.now();
    target = undefined;
    if (bubble.isConnected && bubble.matches(":popover-open")) {
      try { bubble.hidePopover(); } catch { window.setTimeout(() => { if (!target && bubble.matches(":popover-open")) bubble.hidePopover(); }, 0); }
    }
  };
  const enter = (anchor: HTMLElement) => {
    if (anchor === target) return;
    const warm = target !== undefined || Date.now() - hiddenAt < WARM;
    hide();
    target = anchor;
    if (warm) show(anchor);
    else timer = window.setTimeout(() => { if (target === anchor) show(anchor); }, DELAY);
  };

  root.addEventListener("pointerover", (event) => {
    if (event.pointerType === "touch") return;
    const anchor = anchorOf(event.target);
    if (anchor) enter(anchor);
    else if (target) hide();
  });
  root.addEventListener("pointerout", (event) => {
    if (target && !target.contains(event.relatedTarget as Node | null)) hide();
  });
  root.addEventListener("focusin", (event) => {
    const anchor = anchorOf(event.target);
    if (anchor && (event.target as Element).matches(":focus-visible")) enter(anchor);
  });
  root.addEventListener("focusout", () => { hide(); });
  root.addEventListener("pointerdown", () => { hide(); }, true);
  root.addEventListener("keydown", (event) => { if (event.key === "Escape" && target) hide(); }, true);
  root.addEventListener("scroll", () => { hide(); }, true);
  // An element whose text changes while shown (a toggled button) updates the bubble.
  new MutationObserver(() => {
    if (!target) return;
    if (!target.isConnected) hide();
    else if (bubble.matches(":popover-open") && bubble.textContent !== target.dataset.tooltip) show(target);
  }).observe(root.body, { subtree: true, childList: true, attributes: true, attributeFilter: ["data-tooltip"] });
}
