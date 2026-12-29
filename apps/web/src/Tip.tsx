import { useId, type ReactNode } from "react";
import { pressTip } from "./tooltip.ts";

/**
 * Help in context (Laws of UX: paradox of the active user, working memory). Text or a mark whose explanation is not on screen
 * anywhere else (ADR 0170): a small button, so the explanation shows on hover, on keyboard focus and on a tap, and is the
 * button's description for assistive tech. Without `children` it draws the help mark (a "?" in a circle) named by `label`
 * ("About priorities"). `shortcut` adds a key hint to the bubble. For a sentence that belongs beside a field, use the field's
 * `hint` instead: a tooltip is for what most people do not need to read.
 *
 *   <InfoTip text="Issues in Backlog are not on the board.">Backlog</InfoTip>
 *   <InfoTip label="About priorities" text="Urgent issues are listed first everywhere." />
 */
export function InfoTip({ text, className = "", children, label = "More about this", shortcut }: {
  text: string; className?: string; children?: ReactNode; label?: string; shortcut?: string | undefined;
}) {
  const id = useId();
  return <><button type="button" className={`info-tip ${children === undefined ? "help-mark " : ""}${className}`.trim()} aria-describedby={id}
    {...(children === undefined && { "aria-label": label })} {...pressTip(text, shortcut)}>
    {children ?? <HelpIcon />}
  </button>
    <span id={id} hidden>{text}</span></>;
}

const HelpIcon = () => <svg className="icon" width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round"
  aria-hidden="true" focusable="false"><circle cx="8" cy="8" r="6.25" /><path d="M6.4 6.3a1.7 1.7 0 0 1 3.3.5c0 1.1-1.7 1.4-1.7 2.5" /><circle cx="8" cy="11.4" r=".4" fill="currentColor" /></svg>;
