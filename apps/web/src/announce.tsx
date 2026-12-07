/**
 * Says something to screen readers and shows it briefly (V12-5): the workspace renders one `Announcer`.
 * The text is cleared first so the same message is announced again.
 */
let timer: ReturnType<typeof setTimeout> | undefined;
export function announce(text: string) {
  const region = document.getElementById("announcer");
  if (!region) return;
  region.textContent = "";
  clearTimeout(timer);
  requestAnimationFrame(() => {
    region.textContent = text;
    timer = setTimeout(() => { region.textContent = ""; }, 5000);
  });
}

export const Announcer = () => <p id="announcer" role="status" aria-live="polite" className="toast" />;
