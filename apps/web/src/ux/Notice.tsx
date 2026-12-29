/**
 * Inline notices (Laws of UX: selective attention, Von Restorff effect, peak-end rule, cognitive bias).
 *
 *   <Notice tone="warn" title="Two-step verification is off">Turn it on to protect the workspace. <a href=…>Set it up</a></Notice>
 *   <Notice tone="error" action={<button className="secondary" onClick={retry}>Try again</button>}>The list could not be saved.</Notice>
 *   <Notice tone="success">Imported 120 issues.</Notice>
 *   <Notice tone="info" onDismiss={hide}>Archived projects are hidden from the navigator.</Notice>
 *
 * A notice stands in the flow next to what it is about, never as a promo-style banner across the top (banner blindness).
 * Its tone is said three ways: an icon, the words and the colour (never colour alone). `error` is an alert (read out at
 * once), `warn` and `success` a status (read out politely), `info` is plain text. Only one notice should demand attention
 * in a region at a time. The same look on plain markup: `<p className="notice error">`, `notice warning`, `notice success`,
 * `notice info` all get the tone's icon from styles.css.
 */
import type { ReactNode } from "react";

export type Tone = "info" | "warn" | "error" | "success";
const toneClass: Record<Tone, string> = { info: "info", warn: "warning", error: "error", success: "success" };
const roles: Record<Tone, "alert" | "status" | undefined> = { error: "alert", warn: "status", success: "status", info: undefined };

export function Notice({ tone = "info", title, children, action, onDismiss, id, className, live = true }: {
  tone?: Tone; title?: ReactNode; children?: ReactNode; action?: ReactNode; onDismiss?: (() => void) | undefined; id?: string | undefined; className?: string | undefined;
  /** False for a notice that is there when the page opens, which should not interrupt a screen reader. */
  live?: boolean;
}) {
  return <div id={id} className={["notice", toneClass[tone], "ux-notice", className].filter(Boolean).join(" ")} role={live ? roles[tone] : undefined}>
    <div className="ux-notice-body">
      {title && <p className="ux-notice-title">{title}</p>}
      {children !== undefined && <div className="ux-notice-text">{children}</div>}
      {action && <div className="ux-notice-action">{action}</div>}
    </div>
    {onDismiss && <button type="button" className="quiet icon-only ux-notice-dismiss" aria-label="Dismiss" onClick={onDismiss}>×</button>}
  </div>;
}
