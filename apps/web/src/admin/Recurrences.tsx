import type { components } from "@schoty/sdk";
import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { Dialog } from "../Dialog.tsx";
import { api, check, data, message, pages, versionTag } from "../api.ts";
import { Alert, val } from "../forms.tsx";
import { useKey, useRefresh, useScope, useTemplates, type Project } from "../issues.ts";
import { useAdminAction } from "./common.tsx";
import { ask } from "../confirm.tsx";
import { formatStampIn, timeZone, today } from "../time.ts";
import { MAX_DAY, withFieldErrors } from "../fieldErrors.ts";
import { follow, href } from "../route.ts";
import { Loading } from "../loading.tsx";

type Recurrence = components["schemas"]["Recurrence"];
type Weekday = components["schemas"]["Weekday"];
const days: [Weekday, string][] = [["MO", "Mon"], ["TU", "Tue"], ["WE", "Wed"], ["TH", "Thu"], ["FR", "Fri"], ["SA", "Sat"], ["SU", "Sun"]];
const unit = { daily: ["day", "days"], weekly: ["week", "weeks"], monthly: ["month", "months"] } as const;
const reasons: Record<string, string> = {
  manual: "Paused", owner_lost_access: "Paused: its owner can no longer create issues here. Resume to take it over.",
  template_invalid: "Paused: the template no longer validates. Fix the template, then resume.",
  owner_two_factor: "Paused: its owner must turn on two-step verification, which this workspace requires.",
};

/** Human summary such as "Every 2 weeks on Mon, Thu at 09:00 (Europe/Berlin)". */
export function describeRule(r: Recurrence): string {
  const every = r.interval === 1 ? `Every ${unit[r.frequency][0]}` : `Every ${String(r.interval)} ${unit[r.frequency][1]}`;
  // A weekly rule with no day runs on its start date's weekday (A08-4).
  const weekdays = r.byDay.length > 0 ? r.byDay : [days[(new Date(`${r.startDate}T12:00:00Z`).getUTCDay() + 6) % 7]?.[0] ?? "MO"];
  const on = r.frequency === "weekly" ? ` on ${weekdays.map((d) => days.find(([k]) => k === d)?.[1] ?? d).join(", ")}`
    : r.frequency === "monthly" ? ` on day ${r.byMonthDay.map((d) => d === -1 ? "last" : String(d)).join(", ")}` : "";
  return `${every}${on} at ${r.time} (${r.timeZone})`;
}

function useRecurrences(project: string) {
  const { workspace } = useScope();
  const key = useKey();
  return useQuery({
    queryKey: key("recurrences", project),
    queryFn: async ({ signal }) => pages(async (cursor) => data(await api.GET("/workspaces/{workspace}/projects/{project}/recurrences", {
      params: { path: { workspace, project }, query: cursor ? { cursor } : {} }, signal,
    }))),
  });
}

const fieldCodes: Record<string, string> = {
  unknown_template: "is not a template of this project", invalid_time: "is not a time (HH:MM)",
  invalid_time_zone: "is not a time zone name this server knows, such as Europe/Berlin or UTC", invalid_date: "must be a date from 2000 to 9999",
};

/** The server reports a rule that cannot repeat (such as day 0 of a month) on `frequency`; the form says which part it means. */
const fieldText = (frequency: Recurrence["frequency"]) => ({
  labels: { templateId: "Template", byDay: "On", time: "Time", timeZone: "Time zone", startDate: "Starts", interval: "Every",
    frequency: frequency === "monthly" ? "Days of the month" : "Repeats" },
  codes: { ...fieldCodes, invalid_rule: frequency === "monthly" ? "must each be 1 to 31, or -1 for the last day" : "does not make a schedule that repeats" },
});

function RuleForm({ project, rule, onClose }: { project: Project; rule?: Recurrence | undefined; onClose: () => void }) {
  const { workspace } = useScope();
  const refresh = useRefresh();
  const action = useAdminAction();
  const templates = useTemplates(project.id).data;
  const [frequency, setFrequency] = useState<Recurrence["frequency"]>(rule?.frequency ?? "weekly");
  const startDay = today();
  return <Dialog title={rule ? "Edit recurring issue" : "New recurring issue"} onClose={onClose}>
    {action.dialog}
    <form onSubmit={(event) => {
      event.preventDefault();
      const fields = new FormData(event.currentTarget);
      action.run(async () => {
        if (frequency === "weekly" && fields.getAll("byDay").length === 0) throw new Error("Choose at least one day of the week.");
        const monthDays = val(fields, "byMonthDay").split(",").map((part) => part.trim()).filter(Boolean).map(Number);
        const body = {
          templateId: val(fields, "template"), frequency, interval: Number(val(fields, "interval") || "1"),
          startDate: val(fields, "startDate"), time: val(fields, "time"), timeZone: val(fields, "timeZone").trim(),
          ...(frequency === "weekly" && { byDay: fields.getAll("byDay") as Weekday[] }),
          ...(frequency === "monthly" && monthDays.length > 0 && { byMonthDay: monthDays }),
        };
        const path = { workspace, project: project.id };
        try {
          if (rule) {
            data(await api.PUT("/workspaces/{workspace}/projects/{project}/recurrences/{recurrence}", {
              params: { path: { ...path, recurrence: rule.id }, header: { "If-Match": versionTag(rule.version) } }, body,
            }));
          } else {
            data(await api.POST("/workspaces/{workspace}/projects/{project}/recurrences", { params: { path }, body }));
          }
        } catch (error) {
          const { labels, codes } = fieldText(frequency);
          throw withFieldErrors(error, labels, codes);
        }
        await refresh();
        onClose();
      });
    }}>
      <fieldset disabled={action.busy}>
        <label className="field"><span>Template</span><select name="template" required defaultValue={rule?.templateId} data-autofocus>
          {(templates ?? []).map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}
        </select></label>
        <div className="row">
          <label className="field"><span>Repeats</span><select value={frequency} onChange={(e) => { setFrequency(e.target.value as Recurrence["frequency"]); }}>
            <option value="daily">Daily</option><option value="weekly">Weekly</option><option value="monthly">Monthly</option>
          </select></label>
          <label className="field"><span>Every</span><input name="interval" type="number" min={1} max={365} defaultValue={rule?.interval ?? 1} /></label>
        </div>
        {frequency === "weekly" && <fieldset className="choices"><legend>On</legend>{days.map(([key, label]) =>
          <label key={key}><input type="checkbox" name="byDay" value={key} defaultChecked={rule?.byDay.includes(key)} /> {label}</label>)}
        </fieldset>}
        {frequency === "monthly" && <label className="field"><span>Days of the month (comma separated, -1 is the last day)</span>
          <input name="byMonthDay" pattern="\s*-?\d+(\s*,\s*-?\d+)*\s*" defaultValue={rule?.byMonthDay.join(", ")} /></label>}
        <div className="row">
          <label className="field"><span>Starts</span><input name="startDate" type="date" required min="2000-01-01" max={MAX_DAY} defaultValue={rule?.startDate ?? startDay} /></label>
          <label className="field"><span>Time</span><input name="time" type="time" required defaultValue={rule?.time ?? "09:00"} /></label>
          <label className="field"><span>Time zone</span><input name="timeZone" required maxLength={64} defaultValue={rule?.timeZone ?? timeZone()} /></label>
        </div>
        <p className="hint">Saving makes you the rule’s owner: issues are created as you. Missed occurrences are skipped; you can catch up later.</p>
        <Alert>{action.error}</Alert>
        <button type="submit">{rule ? "Save rule" : "Create rule"}</button>
      </fieldset>
    </form>
  </Dialog>;
}

const historyLimit = 50;

/**
 * A rule's occurrences, newest first (QA A08-11): the day, whether an issue was created (with a link to it) or the
 * occurrence was skipped. Loaded when the disclosure opens; the latest 50.
 */
function History({ project, rule }: { project: Project; rule: Recurrence }) {
  const { workspace } = useScope();
  const key = useKey();
  const [open, setOpen] = useState(false);
  const occurrences = useQuery({
    queryKey: key("recurrences", project.id, rule.id, "occurrences", rule.version),
    enabled: open,
    queryFn: async ({ signal }) => data(await api.GET("/workspaces/{workspace}/projects/{project}/recurrences/{recurrence}/occurrences", {
      params: { path: { workspace, project: project.id, recurrence: rule.id }, query: { limit: historyLimit } }, signal,
    })),
  });
  const items = occurrences.data?.items;
  return <details className="occurrences" onToggle={(event) => { setOpen(event.currentTarget.open); }}>
    <summary>History</summary>
    {occurrences.error ? <Alert>{message(occurrences.error)}</Alert>
      : !items ? open && <Loading>Loading…</Loading>
      : items.length === 0 ? <p className="muted">No occurrences yet.</p>
      : <>
        <ul className="plain" aria-label="Occurrences">{items.map((o) => {
          const target = o.issueId && { workspace, project: project.id, issue: o.issueId };
          return <li key={o.occursAt}>{o.date}: {o.state === "created" ? "created" : "skipped"}
            {target && <> · <a href={href(target)} onClick={(event) => { follow(event, target); }}>Open issue<span className="visually-hidden"> of {o.date}</span></a></>}</li>;
        })}</ul>
        {occurrences.data?.nextCursor && <p className="muted">The latest {historyLimit} occurrences.</p>}
      </>}
  </details>;
}

export function Recurrences({ project }: { project: Project }) {
  const { workspace } = useScope();
  const rules = useRecurrences(project.id);
  const templates = useTemplates(project.id).data;
  const refresh = useRefresh();
  const action = useAdminAction();
  const [editing, setEditing] = useState<Recurrence | "new">();
  const path = (r: Recurrence) => ({ path: { workspace, project: project.id, recurrence: r.id }, header: { "If-Match": versionTag(r.version) } });
  return <section className="panel" aria-labelledby="recurrences-title">
    {action.dialog}
    <h3 id="recurrences-title">Recurring issues</h3>
    {rules.data?.length === 0 && <p>No recurring issues. Each rule creates an issue from a template on a schedule.</p>}
    <ul className="plain">{(rules.data ?? []).map((r) => ({ r, name: templates?.find((t) => t.id === r.templateId)?.name })).map(({ r, name }) => <li key={r.id} aria-label={name ?? "Recurring issue"}>
      <p><strong>{name}</strong> — {describeRule(r)}</p>
      <p className="muted">{r.state === "active" && r.nextOccurrenceAt ? `Next: ${formatStampIn(r.nextOccurrenceAt, r.timeZone)}` : reasons[r.pauseReason ?? "manual"]}
        {r.lastOccurrenceDate && ` · Last: ${r.lastOccurrenceDate}`}{(r.skippedCount ?? 0) > 0 && ` · ${String(r.skippedCount)} skipped`}</p>
      <History project={project} rule={r} />
      <div className="actions">
        <button className="secondary" onClick={() => { setEditing(r); }}>Edit<span className="visually-hidden"> {name}</span></button>
        <button className="secondary" disabled={action.busy} onClick={() => {
          action.run(async () => {
            data(await api.PUT("/workspaces/{workspace}/projects/{project}/recurrences/{recurrence}/state", { params: path(r), body: { state: r.state === "active" ? "paused" : "active" } }));
            await refresh();
          });
        }}>{r.state === "active" ? "Pause" : "Resume"}<span className="visually-hidden"> {name}</span></button>
        {(r.skippedCount ?? 0) > 0 && <button className="secondary" disabled={action.busy} onClick={() => {
          action.run(async () => {
            data(await api.POST("/workspaces/{workspace}/projects/{project}/recurrences/{recurrence}/catch-up", { params: path(r), body: { limit: Math.min(20, r.skippedCount ?? 1) } }));
            await refresh();
          });
        }}>Catch up {String(Math.min(20, r.skippedCount ?? 0))}</button>}
        <button className="secondary danger" disabled={action.busy} onClick={() => {
          ask({ title: "Delete this recurring issue?", detail: "Issues it created are kept.", action: "Delete" }, () => {
            action.run(async () => {
              check(await api.DELETE("/workspaces/{workspace}/projects/{project}/recurrences/{recurrence}", { params: path(r) }));
              await refresh();
            });
          });
        }}>Delete<span className="visually-hidden"> {name}</span></button>
      </div>
    </li>)}</ul>
    <Alert>{action.error}</Alert>
    {!project.archivedAt && (templates?.length ?? 0) > 0 && <button onClick={() => { setEditing("new"); }}>New recurring issue</button>}
    {editing && <RuleForm project={project} rule={editing === "new" ? undefined : editing} onClose={() => { setEditing(undefined); }} />}
  </section>;
}
