import { StatusIcon } from "@schoty/design-tokens";
import { formatDateTime } from "./time.ts";
import { tip } from "./tooltip.ts";
import { useQuery } from "@tanstack/react-query";
import { useEffect, useId, useState } from "react";
import { statusHistoryRead } from "./issueReads.ts";
import { useScope, type Issue } from "./issues.ts";
import { useLate } from "./late.tsx";
import { LoadFailed } from "./LoadFailed.tsx";
import { MINUTE, spent } from "./durations.ts";
import "./css/status-history.css";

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
 * first, each its category icon and name with the time spent there on the right; the current status counts up to now.
 */
export function StatusHistory({ issue }: { issue: Issue }) {
  const id = useId();
  const now = useNow();
  const history = useQuery(statusHistoryRead(useScope(), issue));
  const late = useLate("status history", history, history.data?.items.length === 0);
  if (late) return late;
  // In a panel shown again the section keeps its place with one row, which every issue has (its current status).
  if (history.isPending) return <div className="status-history" aria-hidden="true"><p className="status-history-label">Status history</p><ul><li /></ul></div>;
  if (!history.data) return <LoadFailed inline what="The status history" error={history.error} busy={history.isFetching} onRetry={() => history.refetch()} />;
  if (history.data.items.length === 0) return null;
  return <section className="status-history" aria-labelledby={`${id}-label`}>
    <h3 id={`${id}-label`} className="status-history-label">Status history</h3>
    <ul>
      {history.data.items.map((period) => {
        const left = period.leftAt ? Date.parse(period.leftAt) : now;
        return <li key={`${period.status}-${period.enteredAt}`} data-status={period.status}>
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
    </ul>
  </section>;
}
