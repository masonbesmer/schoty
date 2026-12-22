import type { components } from "@schoty/sdk";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { api, data, message } from "../api.ts";
import { Alert, Form, FormError, val } from "../forms.tsx";
import { useKey } from "../issues.ts";
import { useAdminAction } from "./common.tsx";
import { formatDateTime } from "../time.ts";
import { Loading } from "../loading.tsx";
import { announce } from "../announce.tsx";
import { TableScroll } from "../Table.tsx";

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

/** Instance backups: status, schedule, retention, and manual runs. Restore stays CLI-only. */
export function Backups() {
  const key = useKey()("admin", "backups");
  const client = useQueryClient();
  const action = useAdminAction();
  const status = useQuery({
    queryKey: key,
    queryFn: async ({ signal }) => data(await api.GET("/admin/backups", { signal })),
    // Poll while a run is active so the result appears without a reload.
    refetchInterval: (query) => query.state.data?.runs.some((r) => r.state === "queued" || r.state === "running") ? 5000 : false,
  });
  if (status.error) return <Alert>{message(status.error)}</Alert>;
  const st = status.data;
  if (!st) return <Loading>Loading backups…</Loading>;
  const active = st.runs.some((r) => r.state === "queued" || r.state === "running");
  // With nothing to run it, a schedule could be saved but not turned on (P24-009); one that is on can still be turned off.
  const locked = !st.available && !st.settings.enabled;
  const lastFinished = st.runs.find((r) => r.finishedAt !== undefined);

  return <>
    {action.dialog}
    <section className="panel" aria-labelledby="backup-status-title">
      <h2 id="backup-status-title">Backups</h2>
      <Alert>{action.error}</Alert>
      {!st.available && <p className="notice">{st.unavailableReason ?? "Backups are not configured on this server."} See <a href={guide} target="_blank" rel="noreferrer">Backups in the installation guide</a>.</p>}
      {lastFinished && lastFinished.state !== "succeeded" && <p className="notice error" role="alert">The last backup {lastFinished.state === "failed" ? "failed" : "was interrupted"}: {lastFinished.error}</p>}
      <dl className="facts">
        <dt>Last successful backup</dt><dd>{st.lastSuccess ? `${when(st.lastSuccess.finishedAt)} (${size(st.lastSuccess.bytes)})` : "None yet"}</dd>
        <dt>Next scheduled backup</dt><dd>{st.nextRunAt ? when(st.nextRunAt) : "Not scheduled"}</dd>
        {st.target && <><dt>Target</dt><dd><code>{st.target}</code></dd></>}
        <dt>Encryption</dt><dd>{st.encrypted ? "Encrypted with age" : "Not encrypted"}</dd>
      </dl>
      <button disabled={!st.available || active || action.busy} onClick={() => {
        action.run(async () => {
          data(await api.POST("/admin/backups/runs"));
          await client.invalidateQueries({ queryKey: key });
        });
      }}>{active ? "Backup in progress…" : "Back up now"}</button>
      <p className="muted">Backups start within a minute. Restoring is done offline with <code>schoty admin backup restore</code>.</p>
    </section>
    <section className="panel" aria-labelledby="backup-schedule-title">
      <h2 id="backup-schedule-title">Schedule and retention</h2>
      <p className="muted">{st.settingsSource === "configuration" ? "Using the server configuration defaults." : "Set by an administrator."}
        {locked && " Backups do not run on this server yet (see above), so there is no schedule to change."}</p>
      <Form key={JSON.stringify(st.settings)} action={action} submit={(fields) => {
        action.run(async () => {
          const body = { enabled: fields.get("enabled") === "on", time: val(fields, "time"),
            keepDaily: Number(val(fields, "keepDaily")), keepWeekly: Number(val(fields, "keepWeekly")) };
          client.setQueryData(key, data(await api.PUT("/admin/backups/settings", { body })));
          announce(body.enabled ? `Schedule saved. Backups run daily at ${body.time} UTC.` : "Schedule saved. Daily backups are off.");
        });
      }}>
        <fieldset disabled={locked} className="schedule-fields">
          <label className="check"><input type="checkbox" name="enabled" defaultChecked={st.settings.enabled} /> Back up daily</label>
          <label className="field"><span>Time (UTC)</span><input type="time" name="time" required defaultValue={st.settings.time} /></label>
          <label className="field"><span>Daily backups to keep</span><input type="number" name="keepDaily" min={1} max={1000} required defaultValue={st.settings.keepDaily} /></label>
          <label className="field"><span>Weekly backups to keep</span><input type="number" name="keepWeekly" min={1} max={1000} required defaultValue={st.settings.keepWeekly} /></label>
          <FormError />
          <button>Save schedule</button>
        </fieldset>
      </Form>
    </section>
    <section className="panel" aria-labelledby="backup-runs-title">
      <h2 id="backup-runs-title">Recent runs</h2>
      {st.runs.length === 0 ? <p className="muted">No backups have run yet.</p> : <TableScroll label="Recent runs" cards><table className="issues">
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
