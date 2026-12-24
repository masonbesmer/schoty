import "./css/tokens.css";
import { useEffect, useId, useRef, type ReactNode } from "react";

/**
 * A secret that is shown once, right after it was made (a token, a webhook secret). It stands where the action was, comes to
 * the middle of the window and takes focus, so that nobody creates one and sees nothing happen; `says` is the sentence that
 * asks to copy it, and names the notice for assistive technology. The caller renders it with a `key` per secret, puts it
 * away on Done and moves focus on. For a link with its token there is `TokenNotice` (admin/common.tsx).
 */
export function ShownOnce({ says, children }: { says: ReactNode; children: ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);
  const id = useId();
  useEffect(() => {
    ref.current?.focus({ preventScroll: true });
    ref.current?.scrollIntoView({ block: "center" });
  }, []);
  return <div ref={ref} className="notice shown-once" role="status" tabIndex={-1} aria-labelledby={id}>
    <p id={id}>{says}</p>
    {children}
  </div>;
}
