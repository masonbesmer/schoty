/**
 * Says something to screen readers and shows it briefly (V12-5): the workspace renders one `Announcer`.
 * The text is cleared first so the same message is announced again. The part that is read out never moves; the part that
 * is seen is a manual popover, shown anew each time so that it sits above a dialog open over the page (P14-010).
 */
let timer: ReturnType<typeof setTimeout> | undefined;
export function announce(text: string) {
  const region = document.getElementById("announcer");
  const toast = document.getElementById("toast");
  if (!region || !toast) return;
  region.textContent = "";
  clearTimeout(timer);
  requestAnimationFrame(() => {
    if (!region.isConnected || !toast.isConnected) return;
    region.textContent = toast.textContent = text;
    toast.hidePopover();
    toast.showPopover();
    timer = setTimeout(() => {
      region.textContent = "";
      if (toast.isConnected) toast.hidePopover();
    }, 5000);
  });
}

export const Announcer = () => <>
  <p id="announcer" role="status" aria-live="polite" className="visually-hidden" />
  <p id="toast" className="toast" popover="manual" aria-hidden="true" />
</>;
