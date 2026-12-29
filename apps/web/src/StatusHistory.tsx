import { StatusIcon } from "@schoty/design-tokens";
import { formatDateTime } from "./time.ts";
import { tip } from "./tooltip.ts";
import { useQuery } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { statusHistoryRead } from "./issueReads.ts";
import { useScope, type Issue } from "./issues.ts";
import { useLate } from "./late.tsx";
import { LoadFailed } from "./LoadFailed.tsx";
import { MINUTE, spent } from "./durations.ts";
import "./css/status-history.css";
import { Section } from "./ux/Layout.tsx";

/** The current time, ticking every minute so the current status's duration counts up. */
function useNow() {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = window.setInterval(() => { setNow(Date.now()); }, MINUTE);
    return () => { window.clearInterval(timer); };
  }, []);
  return now;
}

/**
 * The properties panel's last section (ADR 0093): "Status history" (the word every other part uses, R03b-28) and one row per status the issue has been in, newest
 * first, each its category icon and name with the time spent there on the right; the current status counts up to now. Laws of
 * UX: the periods are one connected timeline (uniform connectedness), the current one marked by shape as well as colour.
 */
export function StatusHistory({ issue }: { issue: Issue }) {
  const now = useNow();
  const history = useQuery(statusHistoryRead(useScope(), issue));
  const late = useLate("status history", history, history.data?.items.length === 0);
  if (late) return late;
  // In a panel shown again the section keeps its place with one row, which every issue has (its current status).
  if (history.isPending) return <div className="ux-section prop-group status-history" aria-hidden="true"><header className="ux-section-head"><div className="ux-section-title">
    <h3>Status history</h3></div></header><ol className="ux-timeline"><li><span className="ux-timeline-mark" /></li></ol></div>;
  if (!history.data) return <LoadFailed inline what="The status history" error={history.error} busy={history.isFetching} onRetry={() => history.refetch()} />;
  if (history.data.items.length === 0) return null;
  return <Section level={3} role="group" title="Status history" className="prop-group status-history">
    <ol className="ux-timeline">
      {history.data.items.map((period) => {
        const left = period.leftAt ? Date.parse(period.leftAt) : now;
        const tone = !period.leftAt ? "active" : period.statusCategory === "done" ? "done" : period.statusCategory === "canceled" ? "failed" : undefined;
        return <li key={`${period.status}-${period.enteredAt}`} data-status={period.status} aria-current={period.leftAt ? undefined : "step"}>
          <span className="ux-timeline-mark" data-tone={tone} aria-hidden="true" />
          <span className="status-history-name">
            {period.statusCategory && <span className={`status-icon status-${period.statusCategory}`}><StatusIcon category={period.statusCategory} /></span>}
            {period.statusName ?? period.status}
          </span>
          <time className="status-history-time" dateTime={period.enteredAt}
            {...tip(`Since ${formatDateTime(period.enteredAt)}${period.leftAt ? ` until ${formatDateTime(period.leftAt)}` : ""}`)}>
            {spent(Math.max(0, left - Date.parse(period.enteredAt)))}
          </time>
        </li>;
      })}
    </ol>
  </Section>;
}
