/**
 * Progress (Laws of UX: goal-gradient effect, Zeigarnik effect, Doherty threshold, uniform connectedness).
 *
 *   <Steps steps={["Account", "Workspace", "First project"]} current={1} />      a multi-step flow: "Step 2 of 3"
 *   <Progress done={3} total={8} label="Sub-issues" />                          done of total, with a bar and words
 *   <ProgressBar value={0.42} label="Uploading report.pdf" />                   an upload, import, export or backup
 *   <ProgressBar label="Preparing the export" />                                 the same while its size is unknown
 *   <LimitMeter count={6} limit={5} label="Work in progress in Doing" />        a count against a limit it may pass: "Over limit by 1"
 *
 * Steps start visibly part-filled (the line already reaches half way to the second mark: starting counts), are joined by
 * one line from the first mark to the last, and mark completed (check), current (ring, bold, `aria-current="step"`) and
 * upcoming steps by shape and words, not colour alone; a finished flow draws its last step done. Progress says the count in words beside the bar, so it reads without the bar; a finished one says "All
 * done". Every bar is a `role="progressbar"` with its values; under reduced motion it does not animate.
 */
import type { CSSProperties, ReactNode } from "react";

/**
 * How far the line between the marks of `count` steps is filled, from the first mark's centre (0) to the last one's (1), at
 * step `at` (from 0). Starting counts: the line already reaches half way to the next mark (goal-gradient effect). A finished
 * flow (`complete`, or the last step) reaches the last mark.
 */
export function stepsFilled(count: number, at: number, complete = false): number {
  if (count <= 1 || complete) return 1;
  return Math.min(1, (Math.max(0, at) + 0.5) / (count - 1));
}

/**
 * Steps of a flow, `current` counted from 0. `label` names the flow for assistive tech ("Setup"). `complete` draws every step
 * done (the last one too, with its check): the end of a flow. It is implied when `current` is past the last step, or when the
 * flow stands on a last step named "Done".
 */
export function Steps({ steps, current, label = "Progress", complete: finished }: { steps: readonly string[]; current: number; label?: string; complete?: boolean }) {
  const at = Math.max(0, Math.min(current, steps.length - 1));
  const complete = finished ?? (steps.length > 0 && (current >= steps.length || (at === steps.length - 1 && /^done$/iu.test(steps[at] ?? ""))));
  const filled = stepsFilled(steps.length, at, complete);
  return <div className="ux-steps" role="group" aria-label={label} data-complete={complete || undefined}
    style={{ "--ux-filled": String(filled), "--ux-count": String(Math.max(1, steps.length)) } as CSSProperties}>
    <p className="ux-steps-count">Step {at + 1} of {steps.length}<span className="visually-hidden">: {complete ? "all done" : steps[at]}</span></p>
    <ol>
      {steps.map((step, index) => {
        const state = complete || index < at ? "done" : index === at ? "current" : "upcoming";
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
    <Bar label={label} max={total} now={safe} valueText={words} parts={[{ share: total > 0 ? (safe / total) * 100 : 0 }]} />
    <span className="ux-progress-text" aria-hidden="true">{words}</span>
  </div>;
}

/** One filled part of a `Bar`: its share of the whole in percent; `faded` for work that is closed but not done (canceled). */
export type BarPart = { share: number; faded?: boolean | undefined };

const percentOf = (value: number) => Math.max(0, Math.min(100, Number.isFinite(value) ? value : 0));

/**
 * The one drawing of a progress bar (law of similarity): a rounded track with an edge, its filled parts in order (done, then
 * canceled drawn faded), the done part in the success colour once `complete`, and an optional `marker` (a percentage along the
 * track: today on a milestone) standing out of it. `Progress` draws with it, and so do an epic's and a milestone's rows, which
 * keep their own words beside it. With `label` it is a `progressbar` with `max`, `now` and `valueText`; without, it is a drawing
 * only (`aria-hidden`), for a count said beside it.
 */
export function Bar({ parts, label, max = 100, now, valueText, complete = false, marker, className }: {
  parts: readonly BarPart[]; label?: string | undefined; max?: number; now?: number | undefined; valueText?: string | undefined; complete?: boolean;
  marker?: number | undefined; className?: string | undefined;
}) {
  const named = label === undefined ? { "aria-hidden": true }
    : { role: "progressbar", "aria-label": label, "aria-valuemin": 0, "aria-valuemax": max, "aria-valuenow": now, "aria-valuetext": valueText };
  return <span className={["ux-bar", complete && "complete", marker !== undefined && "marked", className].filter(Boolean).join(" ")} {...named}>
    <span className="ux-bar-fill">{parts.map((part, at) => <span key={at} data-faded={part.faded || undefined} style={{ inlineSize: `${String(percentOf(part.share))}%` }} />)}</span>
    {marker !== undefined && <span className="ux-bar-marker" style={{ insetInlineStart: `${String(percentOf(marker))}%` }} />}
  </span>;
}

/** How a count stands against its limit (a board column's work-in-progress limit): the words, and how far over it is. */
export function limitState(count: number, limit: number) {
  const over = Math.max(0, count - limit);
  const state: "under" | "at" | "over" = count > limit ? "over" : count === limit ? "at" : "under";
  const words = `${String(count)} of ${String(limit)}`;
  return { state, over, words, text: state === "over" ? `${words}, over the limit by ${String(over)}` : state === "at" ? `${words}, at the limit` : words };
}

/**
 * A count against a limit it may pass (a board column's work-in-progress limit, ADR 0209): "3 of 5" with a bar, a full bar at
 * the limit, and past it "Over limit by 2" with a warning icon, in words and shape as well as colour. The limit is advice:
 * nothing is refused for passing it. It draws with `Bar`, the bar turning the warning colour past the limit.
 */
export function LimitMeter({ count, limit, label, className }: { count: number; limit: number; label: string; className?: string | undefined }) {
  const { state, over, words, text } = limitState(count, limit);
  return <div className={["ux-progress compact ux-limit", className].filter(Boolean).join(" ")} data-state={state}>
    <Bar label={label} max={limit} now={Math.min(count, limit)} valueText={text} parts={[{ share: limit > 0 ? Math.min(1, count / limit) * 100 : 0 }]} />
    <span className="ux-progress-text" aria-hidden="true">{words}</span>
    {state === "over" && <span className="ux-limit-over"><Warning />Over limit by {over}</span>}
  </div>;
}

const Warning = () => <svg className="icon" width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round"
  strokeLinejoin="round" aria-hidden="true" focusable="false"><path d="M8 2.2 14.5 13.5h-13Z" /><path d="M8 6.5v3.2M8 11.6v.1" /></svg>;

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
