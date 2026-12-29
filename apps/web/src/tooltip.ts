import "./css/tooltip.css";
import { pageWidth } from "./overlay.ts";

/**
 * Help in context (Laws of UX: paradox of the active user, Jakob's law). People do not read manuals: a control whose meaning
 * is not obvious explains itself in a tooltip, and a control with a keyboard shortcut shows the keys there, so the faster
 * path is learnt while using the slower one: `tip("New issue", "C")`, `tip("Search", chord("Ctrl K"))`.
 *
 * Hover text (ADR 0092): any element with `data-tooltip` shows its text in a small dark bubble 8px under it
 * (above when there is no room), centred and kept on screen. One shared layer serves the whole app: it follows the
 * pointer (after a short delay, then at once while moving between elements that have one) and keyboard focus, and hides
 * on leaving, pressing, scrolling or Escape. Touch shows nothing, except on a button made for it (`pressTip`). The bubble
 * repeats text the element already has as its accessible name or description, so it is hidden from assistive tech;
 * `data-tooltip` replaces the native `title`.
 */
export const tip = (text: string | undefined, keys?: string) => text ? { "data-tooltip": text, ...(keys && { "data-tooltip-keys": keys }) } : {};

/** Text cut to its box by an ellipsis or a line clamp (ADR 0170): the bubble shows it whole, only while it is cut. Goes on the box that cuts it. */
export const cut = (text: string | undefined) => text ? { "data-cut": text } : {};

/** As `tip`, and a click or tap shows it too: for a button with nothing else to do (InfoTip in Tip.tsx). */
export const pressTip = (text: string, keys?: string) => ({ "data-tooltip": text, "data-tooltip-press": "", ...(keys && { "data-tooltip-keys": keys }) });

const isCut = (element: HTMLElement) => element.scrollWidth > element.clientWidth + 1 || element.scrollHeight > element.clientHeight + 1;
const textOf = (element: HTMLElement) => element.dataset.tooltip ?? (isCut(element) ? element.dataset.cut : undefined);
/** The keys a tooltip shows after its text ("C", "G then I", "Ctrl K"). */
const keysOf = (element: HTMLElement) => element.dataset.tooltip !== undefined ? element.dataset.tooltipKeys : undefined;
/** What the bubble says for an element, as one string to compare with what it shows. */
const sayingOf = (element: HTMLElement) => { const keys = keysOf(element); return keys ? `${textOf(element) ?? ""} ${keys}` : textOf(element) ?? ""; };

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

  const anchorOf = (node: EventTarget | null) => {
    let anchor = node instanceof Element ? node.closest<HTMLElement>("[data-tooltip], [data-cut]") : null;
    // Text that fits has nothing to add: an element around it may.
    while (anchor && !textOf(anchor)) anchor = anchor.parentElement?.closest<HTMLElement>("[data-tooltip], [data-cut]") ?? null;
    return anchor ?? undefined;
  };
  const place = (anchor: HTMLElement) => {
    const rect = anchor.getBoundingClientRect();
    const width = bubble.offsetWidth;
    const height = bubble.offsetHeight;
    let top = rect.bottom + GAP;
    if (top + height > innerHeight - MARGIN && rect.top - GAP - height >= MARGIN) top = rect.top - GAP - height;
    const left = Math.max(MARGIN, Math.min(rect.left + rect.width / 2 - width / 2, pageWidth() - width - MARGIN));
    bubble.style.top = `${String(top)}px`;
    bubble.style.left = `${String(left)}px`;
  };
  const show = (anchor: HTMLElement) => {
    const text = textOf(anchor);
    if (!text || !anchor.isConnected) return;
    if (!bubble.isConnected) root.body.append(bubble);
    const keys = keysOf(anchor);
    if (keys) {
      const hint = root.createElement("kbd");
      hint.className = "tooltip-keys";
      hint.textContent = keys;
      bubble.replaceChildren(text, " ", hint);
    } else bubble.textContent = text;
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
  root.addEventListener("click", (event) => {
    const button = event.target instanceof Element ? event.target.closest<HTMLElement>("[data-tooltip-press]") : null;
    if (!button) return;
    hide();
    target = button;
    show(button);
  });
  root.addEventListener("keydown", (event) => { if (event.key === "Escape" && target) hide(); }, true);
  root.addEventListener("scroll", () => { hide(); }, true);
  // An element whose text changes while shown (a toggled button) updates the bubble.
  new MutationObserver(() => {
    if (!target) return;
    if (!target.isConnected) hide();
    else if (bubble.matches(":popover-open") && bubble.textContent !== sayingOf(target)) show(target);
  }).observe(root.body, { subtree: true, childList: true, attributes: true, attributeFilter: ["data-tooltip", "data-cut", "data-tooltip-keys"] });
}
