import { useId, type ReactNode } from "react";
import { pressTip } from "./tooltip.ts";

/**
 * Text or a mark whose explanation is not on screen anywhere else (ADR 0170): a small button, so the explanation shows on
 * hover, on keyboard focus and on a tap, and is the button's description for assistive tech.
 */
export function InfoTip({ text, className = "", children }: { text: string; className?: string; children: ReactNode }) {
  const id = useId();
  return <><button type="button" className={`info-tip ${className}`.trim()} aria-describedby={id} {...pressTip(text)}>{children}</button>
    <span id={id} hidden>{text}</span></>;
}
