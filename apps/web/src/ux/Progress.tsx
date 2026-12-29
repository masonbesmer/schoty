/**
 * Progress (Laws of UX: goal-gradient effect, Zeigarnik effect, Doherty threshold, uniform connectedness).
 *
 *   <Steps steps={["Account", "Workspace", "First project"]} current={1} />      a multi-step flow: "Step 2 of 3"
 *   <Progress done={3} total={8} label="Sub-issues" />                          done of total, with a bar and words
 *   <ProgressBar value={0.42} label="Uploading report.pdf" />                   an upload, import, export or backup
 *   <ProgressBar label="Preparing the export" />                                 the same while its size is unknown
 *
 * Steps start visibly part-filled (the line before the first step is already done: starting counts), are joined by one
 * line, and mark completed (check), current (ring, bold, `aria-current="step"`) and upcoming steps by shape and words, not
 * colour alone. Progress says the count in words beside the bar, so it reads without the bar; a finished one says "All
 * done". Every bar is a `role="progressbar"` with its values; under reduced motion it does not animate.
 */
import type { CSSProperties, ReactNode } from "react";

/** Steps of a flow, `current` counted from 0. `label` names the flow for assistive tech ("Setup"). */
export function Steps({ steps, current, label = "Progress" }: { steps: readonly string[]; current: number; label?: string }) {
  const at = Math.max(0, Math.min(current, steps.length - 1));
  // Starting counts: the line is already a step's worth in before the first step is done (goal-gradient effect).
  const filled = steps.length === 0 ? 0 : (at + 1) / (steps.length + 1);
  return <div className="ux-steps" role="group" aria-label={label} style={{ "--ux-filled": String(filled) } as CSSProperties}>
    <p className="ux-steps-count">Step {at + 1} of {steps.length}<span className="visually-hidden">: {steps[at]}</span></p>
    <ol>
      {steps.map((step, index) => {
        const state = index < at ? "done" : index === at ? "current" : "upcoming";
        return <li key={step} data-state={state} aria-current={state === "current" ? "step" : undefined}>
          <span className="ux-step-mark" aria-hidden="true">{state === "done" ? <Check /> : index + 1}</span>
          <span className="ux-step-name">{step}{state === "done" && <span className="visually-hidden"> (done)</span>}</span>
        </li>;
      })}
    </ol>
  </div>;
}

const Check = () => <svg className="icon" width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round"
  strokeLinejoin="round" aria-hidden="true" focusable="false"><path d="M3.5 8.5 6.5 11.5 12.5 4.5" /></svg>;

/** "3 of 8 done" with a bar. `label` names what is counted ("Sub-issues"); `unit` replaces "done" ("closed", "succeeded"). `compact` drops the label from view (it stays the bar's name). */
export function Progress({ done, total, label, unit = "done", compact = false, className }: {
  done: number; total: number; label: string; unit?: string; compact?: boolean; className?: string | undefined;
}) {
  const safe = Math.max(0, Math.min(done, total));
  const words = total > 0 && safe === total ? `All ${String(total)} ${unit}` : `${String(safe)} of ${String(total)} ${unit}`;
  return <div className={["ux-progress", compact && "compact", total > 0 && safe === total && "complete", className].filter(Boolean).join(" ")}>
    {!compact && <span className="ux-progress-label">{label}</span>}
    <span className="ux-bar" role="progressbar" aria-label={label} aria-valuemin={0} aria-valuemax={total} aria-valuenow={safe} aria-valuetext={words}>
      <span style={{ inlineSize: `${String(total > 0 ? (safe / total) * 100 : 0)}%` }} />
    </span>
    <span className="ux-progress-text" aria-hidden="true">{words}</span>
  </div>;
}

/**
 * A determinate bar for a wait with a known size (an upload, an import, an export, a backup): `value` from 0 to 1, shown as a
 * percentage too. Without `value` it is indeterminate (a moving band; still under reduced motion). `children` replaces the
 * words beside it ("12 of 40 rows").
 */
export function ProgressBar({ value, label, children }: { value?: number | undefined; label: string; children?: ReactNode }) {
  const known = value !== undefined && Number.isFinite(value);
  const percent = known ? Math.round(Math.max(0, Math.min(1, value)) * 100) : undefined;
  return <div className="ux-progress ux-progress-bar">
    <span className="ux-progress-label">{label}</span>
    <span className={known ? "ux-bar" : "ux-bar indeterminate"} role="progressbar" aria-label={label} aria-valuemin={known ? 0 : undefined} aria-valuemax={known ? 100 : undefined}
      aria-valuenow={percent} aria-valuetext={percent === undefined ? "In progress" : `${String(percent)}%`}>
      <span style={known ? { inlineSize: `${String(percent)}%` } : undefined} />
    </span>
    <span className="ux-progress-text">{children ?? (percent === undefined ? "Working…" : `${String(percent)}%`)}</span>
  </div>;
}
