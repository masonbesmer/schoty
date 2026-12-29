/**
 * Ends of flows (Laws of UX: peak-end rule, Flow, Tesler's law, cognitive bias, paradox of the active user).
 *
 *   <SuccessState title="Setup is done" next={<a className="button" href=…>Open your first project</a>}>Your workspace is ready.</SuccessState>
 *   <ErrorState title="The import stopped" kept="The 40 rows before row 41 were imported and are in the project."
 *     onRetry={retry} busy={retrying}>Row 41 has no title.</ErrorState>
 *
 * The last screen of a flow is designed, never a blank or an abrupt redirect: a success says what was done (the result, with
 * its numbers) and offers the one next step; a failure says in plain words what happened, what was kept (nothing typed or
 * done is silently lost), and how to go on (retry, or what to change). Never a raw error code alone; put technical detail
 * behind a disclosure (`detail`). Both take focus when they appear (their heading), so a keyboard and a screen reader land on them.
 * For a failed read inside a page use `LoadFailed`; for a passing confirmation, `announce`.
 */
import { useId, useLayoutEffect, useRef, type ReactNode } from "react";

const Mark = ({ ok }: { ok: boolean }) => <svg className="icon ux-result-icon" width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75"
  strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" focusable="false">
  <circle cx="12" cy="12" r="9.25" />{ok ? <path d="m7.75 12.25 3 3 5.5-6.5" /> : <path d="M12 7.5v5.25M12 16.25v.25" />}
</svg>;

/** Puts focus on the heading when the state appears (`focus={false}` where focus is already where it should be). */
function useFocusHeading(focus: boolean) {
  const heading = useRef<HTMLHeadingElement>(null);
  useLayoutEffect(() => { if (focus) heading.current?.focus({ preventScroll: false }); }, [focus]);
  return heading;
}

export function SuccessState({ title, children, next, focus = true, level = 2 }: {
  title: string; children?: ReactNode; next?: ReactNode; focus?: boolean; level?: 2 | 3;
}) {
  const heading = useFocusHeading(focus);
  const id = useId();
  const Heading = level === 2 ? "h2" : "h3";
  return <section className="ux-result success" aria-labelledby={id}>
    <Mark ok />
    <div className="ux-result-body">
      <Heading id={id} ref={heading} tabIndex={-1}>{title}</Heading>
      {children && <div className="ux-result-text">{children}</div>}
      {next && <div className="actions ux-result-next">{next}</div>}
    </div>
  </section>;
}

export function ErrorState({ title, children, kept, onRetry, retryLabel = "Try again", busy = false, detail, other, focus = true, level = 2, live = true }: {
  title: string; children?: ReactNode; kept?: ReactNode; onRetry?: (() => void) | undefined; retryLabel?: string; busy?: boolean; detail?: string | undefined;
  /** Another way on beside the retry (a link back, Contact your admin). */ other?: ReactNode; focus?: boolean; level?: 2 | 3;
  /** False for a failure that is there when the page opens (a run page of a failed run): it is read in order, not as an alert. */ live?: boolean;
}) {
  const heading = useFocusHeading(focus);
  const id = useId();
  const Heading = level === 2 ? "h2" : "h3";
  return <section className="ux-result failure" aria-labelledby={id} role={live ? "alert" : undefined}>
    <Mark ok={false} />
    <div className="ux-result-body">
      <Heading id={id} ref={heading} tabIndex={-1}>{title}</Heading>
      {children && <div className="ux-result-text">{children}</div>}
      {kept && <p className="ux-result-kept"><strong>Kept: </strong>{kept}</p>}
      {(onRetry || other) && <div className="actions ux-result-next">
        {onRetry && <button type="button" className="secondary" aria-disabled={busy || undefined} aria-busy={busy || undefined} onClick={() => { if (!busy) onRetry(); }}>{busy ? "Trying again…" : retryLabel}</button>}
        {other}
      </div>}
      {detail && <details className="folded ux-result-detail"><summary>Technical details</summary><pre>{detail}</pre></details>}
    </div>
  </section>;
}
