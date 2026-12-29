import type { components } from "@schoty/sdk";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { api, data } from "../api.ts";
import { Alert, Form, FormError, TimeField } from "../forms.tsx";
import { useKey } from "../issues.ts";
import { SaveBar, useAdminAction } from "./common.tsx";
import { useChanges } from "./changes.ts";
import { formatDateTime } from "../time.ts";
import { LoadFailed } from "../LoadFailed.tsx";
import { PageLoading } from "../loading.tsx";
import { announce } from "../announce.tsx";
import { TableScroll } from "../Table.tsx";
import { useState } from "react";
import { Notice } from "../ux/Notice.tsx";
import { ProgressBar } from "../ux/Progress.tsx";
import { parseNumber } from "../ux/forgiving.ts";
import { EmptyState } from "../EmptyState.tsx";

type Run = components["schemas"]["BackupRun"];

const stateLabel: Record<Run["state"], string> = {
  queued: "Queued", running: "Running", succeeded: "Succeeded", failed: "Failed", interrupted: "Interrupted",
};

const when = (value: string | undefined) => value ? formatDateTime(value) : "—";
const guide = "https://github.com/masonbesmer/schoty/blob/main/docs/INSTALL.md#backups";

function size(bytes: number | undefined) {
  if (bytes === undefined) return "—";
  const units = ["B", "KB", "MB", "GB", "TB"];
  let n = bytes, unit = 0;
  while (n >= 1000 && unit < units.length - 1) { n /= 1000; unit++; }
  return `${n.toFixed(unit === 0 ? 0 : 1)} ${units[unit] ?? "B"}`;
}

/** The instance's backups; the import below them on the same page waits for them too (Export.tsx), so that it is never pushed down. */
export function useBackups() {
  return useQuery({
    queryKey: useKey()("admin", "backups"),
    queryFn: async ({ signal }) => data(await api.GET("/admin/backups", { signal })),
    // Poll while a run is active so the result appears without a reload.
    refetchInterval: (query) => query.state.data?.runs.some((r) => r.state === "queued" || r.state === "running") ? 5000 : false,
  });
}

/** Instance backups: status, schedule, retention, and manual runs. Restore stays CLI-only. */
export function Backups() {
  const key = useKey()("admin", "backups");
  const client = useQueryClient();
  const action = useAdminAction();
  const status = useBackups();
  const st = status.data;
  // The run started on this page, followed until it ends.
  const [started, setStarted] = useState<string>();
  const running = st?.runs.find((r) => r.state === "queued" || r.state === "running");
  const mine = started ? st?.runs.find((r) => r.id === started && r.finishedAt !== undefined) : undefined;
  const failed = status.error && <LoadFailed inline what="The backups" error={status.error} busy={status.isFetching} onRetry={() => status.refetch()} />;
  if (!st) return <section className="panel" aria-labelledby="backup-status-title">
    <h2 id="backup-status-title">Backups</h2>
    {failed ?? <PageLoading shape="form" rows={4}>Loading backups…</PageLoading>}
  </section>;
  const active = st.runs.some((r) => r.state === "queued" || r.state === "running");
  // With nothing to run it, a schedule could be saved but not turned on (P24-009); one that is on can still be turned off.
  const locked = !st.available && !st.settings.enabled;
  const lastFinished = st.runs.find((r) => r.finishedAt !== undefined);

  return <>
    {action.dialog}
    <section className="panel" aria-labelledby="backup-status-title">
      <h2 id="backup-status-title">Backups</h2>
      {failed}
      <Alert>{action.error}</Alert>
      {!st.available && <p className="notice">{st.unavailableReason ?? "Backups are not configured on this server."} See <a href={guide} target="_blank" rel="noreferrer">Backups in the installation guide</a>.</p>}
      {lastFinished && lastFinished.state !== "succeeded" && lastFinished.id !== mine?.id && <p className="notice error" role="alert">The last backup {lastFinished.state === "failed" ? "failed" : "was interrupted"}: {lastFinished.error}</p>}
      <dl className="facts">
        <dt>Last successful backup</dt><dd>{st.lastSuccess ? `${when(st.lastSuccess.finishedAt)} (${size(st.lastSuccess.bytes)})` : "None yet"}</dd>
        <dt>Next scheduled backup</dt><dd>{st.nextRunAt ? when(st.nextRunAt) : "Not scheduled"}</dd>
        {st.target && <><dt>Target</dt><dd><code>{st.target}</code></dd></>}
        <dt>Encryption</dt><dd>{st.encrypted ? "Encrypted with age" : "Not encrypted"}</dd>
      </dl>
      {/* The page's one filled button, and only where it can be pressed: a faded primary beside the notice reads as broken (R08-14). */}
      <button className={st.available ? undefined : "secondary"} disabled={!st.available || active || action.busy} onClick={() => {
        action.run(async () => {
          const run = data(await api.POST("/admin/backups/runs"));
          setStarted(run.id);
          await client.invalidateQueries({ queryKey: key });
        });
      }}>{active ? "Backup in progress…" : "Back up now"}</button>
      {/* A running backup is shown as one (Doherty threshold): the server says its state, not how far it is. */}
      {running && <ProgressBar label={running.state === "queued" ? "Backup queued" : "Backing up"}>{running.state === "queued" ? "Starts within a minute…" : `Started ${when(running.startedAt ?? running.createdAt)}`}</ProgressBar>}
      {/* The backup started here ends with what came of it, in plain words (peak-end rule). */}
      {mine?.state === "succeeded" && <Notice tone="success" title="Backup finished">{size(mine.bytes)}{mine.archive && <>, saved as <code>{mine.archive}</code></>}, at {when(mine.finishedAt)}.</Notice>}
      {mine && (mine.state === "failed" || mine.state === "interrupted") && <Notice tone="error" title={`The backup ${mine.state === "failed" ? "failed" : "was interrupted"}`}>
        {mine.error ?? "The server gave no reason."} Nothing was changed; the earlier backups are kept. Check the server, then try again.</Notice>}
      <p className="muted">Backups start within a minute. Restoring is done offline with <code>schoty admin backup restore</code>.</p>
    </section>
    <section className="panel" aria-labelledby="backup-schedule-title">
      <h2 id="backup-schedule-title">Schedule and retention</h2>
      <p className="muted">{st.settingsSource === "configuration" ? "Using the server configuration defaults." : "Set by an administrator."}
        {locked && " Backups do not run on this server yet (see above), so there is no schedule to change."}</p>
      <Schedule stored={st.settings} locked={locked} action={action} />
    </section>
    <section className="panel" aria-labelledby="backup-runs-title">
      <h2 id="backup-runs-title">Recent runs</h2>
      {st.runs.length === 0 ? <EmptyState className="compact" icon="clock" title="No backups have run yet.">{st.available ? "Back up now makes the first one; the schedule above makes the rest." : "They run once the server is set up for them."}</EmptyState> : <TableScroll label="Recent runs" cards><table className="issues">
        <thead><tr><th scope="col">Started</th><th scope="col">Trigger</th><th scope="col">Result</th><th scope="col">Size</th><th scope="col">Archive</th></tr></thead>
        <tbody>{st.runs.map((run) => <tr key={run.id}>
          <td>{when(run.startedAt ?? run.createdAt)}</td>
          <td>{run.trigger === "manual" ? "Manual" : "Scheduled"}</td>
          <td>{stateLabel[run.state]}{run.error && <span className="muted"> — {run.error}</span>}</td>
          <td>{size(run.bytes)}</td>
          <td>{run.archive ? <code>{run.archive}</code> : "—"}</td>
        </tr>)}</tbody>
      </table></TableScroll>}
    </section>
  </>;
}

type Stored = components["schemas"]["BackupSettings"];

/**
 * The schedule and how many archives stay. It has no version to check, so what was changed here is laid over what is stored
 * when it is saved. Saving without a change is allowed: it takes over the server configuration's defaults as set.
 */
function Schedule({ stored, locked, action }: { stored: Stored; locked: boolean; action: ReturnType<typeof useAdminAction> }) {
  const key = useKey()("admin", "backups");
  const client = useQueryClient();
  const form = useChanges({ enabled: stored.enabled, time: stored.time, keepDaily: String(stored.keepDaily), keepWeekly: String(stored.keepWeekly) });
  return <Form action={action} submit={() => {
    const { keepDaily, keepWeekly, ...rest } = form.changes;
    const count = (text: string) => parseNumber(text) ?? Number(text);
    const changes = { ...rest, ...(keepDaily !== undefined && { keepDaily: count(keepDaily) }), ...(keepWeekly !== undefined && { keepWeekly: count(keepWeekly) }) };
    action.run(async () => {
      const body = { ...data(await api.GET("/admin/backups")).settings, ...changes };
      client.setQueryData(key, data(await api.PUT("/admin/backups/settings", { body })));
      form.saved(form.changes);
      announce(body.enabled ? `Schedule saved. Backups run daily at ${body.time} UTC.` : "Schedule saved. Daily backups are off.");
    });
  }}>
    <fieldset disabled={locked} className="schedule-fields">
      <label className="check"><input type="checkbox" name="enabled" checked={form.value.enabled} onChange={(event) => { form.set({ enabled: event.target.checked }); }} /> Back up daily</label>
      <TimeField label="Time (UTC)" name="time" required value={form.value.time} onTime={(time) => { form.set({ time }); }} />
      {/* Counts typed as people write them, held to 1 to 1,000 by the form (Postel's law). */}
      <label className="field"><span>Daily backups to keep</span><input type="text" inputMode="numeric" data-normalise="number" name="keepDaily" min={1} max={1000} required autoComplete="off" value={form.value.keepDaily} onChange={(event) => { form.set({ keepDaily: event.target.value }); }} /></label>
      <label className="field"><span>Weekly backups to keep</span><input type="text" inputMode="numeric" data-normalise="number" name="keepWeekly" min={1} max={1000} required autoComplete="off" value={form.value.keepWeekly} onChange={(event) => { form.set({ keepWeekly: event.target.value }); }} /></label>
      <FormError />
      <SaveBar dirty={Object.keys(form.changes).length > 0}><button className="secondary">Save schedule</button></SaveBar>
    </fieldset>
  </Form>;
}
