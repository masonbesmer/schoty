/**
 * Says something to screen readers and shows it as a toast (V12-5): the workspace renders one `Announcer`.
 * The text is cleared first so the same message is announced again. The part that is read out never moves; the part that
 * is seen is a manual popover, shown anew each time so that it sits above a dialog open over the page (P14-010).
 *
 * A confirmation ("Copied ATL-12.") goes away by itself: after 5 seconds, or longer for a longer text, and not while the
 * pointer or the focus is on it. A failure (`{ failure: true }`) stays until its close button is pressed or the next
 * announcement replaces it, so it can be read and reread (ADR 0176 §7's rule for every caller).
 */
let timer: ReturnType<typeof setTimeout> | undefined;
/** How long a confirmation stays: 5 seconds, or 60ms a character where that is longer. */
export const toastTime = (text: string) => Math.max(5000, text.length * 60);

const parts = () => {
  const region = document.getElementById("announcer");
  const toast = document.getElementById("toast");
  const words = document.getElementById("toast-text");
  return region && toast && words ? { region, toast, words } : undefined;
};
const dismiss = () => {
  clearTimeout(timer);
  const now = parts();
  if (!now) return;
  now.region.textContent = "";
  if (now.toast.matches(":popover-open")) now.toast.hidePopover();
};
/** Starts (or starts again) the time a confirmation has left; a failure has none. */
const wait = () => {
  clearTimeout(timer);
  const now = parts();
  if (!now || now.toast.dataset.failure !== undefined) return;
  timer = setTimeout(dismiss, toastTime(now.words.textContent));
};
const hold = () => { clearTimeout(timer); };

export function announce(text: string, { failure = false }: { failure?: boolean } = {}) {
  const now = parts();
  if (!now) return;
  now.region.textContent = "";
  clearTimeout(timer);
  requestAnimationFrame(() => {
    const { region, toast, words } = now;
    if (!region.isConnected || !toast.isConnected) return;
    region.textContent = words.textContent = text;
    // A failure's toast has a button to press, so it is not hidden from assistive technology; a confirmation's is only
    // the seen copy of what the status region says.
    if (failure) { toast.dataset.failure = ""; toast.removeAttribute("aria-hidden"); } else { delete toast.dataset.failure; toast.setAttribute("aria-hidden", "true"); }
    if (toast.matches(":popover-open")) toast.hidePopover();
    toast.showPopover();
    wait();
  });
}

let naming: ReturnType<typeof setTimeout> | undefined;
/**
 * Says the name of the page a person went to, to screen readers only: focus stays on the link they followed, so nothing else
 * says that the page changed (R09b-7). It has a place of its own, so it never takes the place of a message ("Copied ATL-12.").
 * A name that is replaced at once (a key, then the issue's title) is said once, when it is known.
 */
export function say(text: string) {
  clearTimeout(naming);
  naming = setTimeout(() => {
    const region = document.getElementById("page-name");
    if (!region) return;
    region.textContent = text;
    // Said once it is in the page; it does not stay there as a second copy of the heading.
    naming = setTimeout(() => { region.textContent = ""; }, 1000);
  }, 300);
}

export const Announcer = () => <>
  <p id="announcer" role="status" aria-live="polite" className="visually-hidden" />
  <p id="page-name" aria-live="polite" className="visually-hidden" />
  <div id="toast" className="toast" popover="manual" aria-hidden="true" onPointerEnter={hold} onPointerLeave={wait} onFocus={hold} onBlur={wait}>
    <span id="toast-text" />
    <button type="button" className="quiet toast-close" aria-label="Dismiss" onClick={dismiss} />
  </div>
</>;
