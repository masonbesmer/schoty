import type { components } from "@schoty/sdk";
import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { Dialog, DialogActions } from "../Dialog.tsx";
import { api, check, data, pages, versionTag } from "../api.ts";
import { Alert, fieldError, Form, FormError, TimeField, val } from "../forms.tsx";
import { useKey, useRefresh, useScope, useTemplates, type Project } from "../issues.ts";
import { useAdminAction } from "./common.tsx";
import { days, describeRule, ZoneInput, zoneProblem } from "./schedule.tsx";
import { ask } from "../confirm.tsx";
import { announce } from "../announce.tsx";
import { may } from "../may.ts";
import { formatDateTimeIn, formatDay, timeZone, today } from "../time.ts";
import { withFieldErrors } from "../fieldErrors.ts";
import { follow, href } from "../route.ts";
import { Loading, PageLoading } from "../loading.tsx";
import { LoadFailed } from "../LoadFailed.tsx";
import { NavIcon } from "@schoty/design-tokens";
import { EmptyState } from "../EmptyState.tsx";
import { focusOn } from "../focus.ts";
import { counted } from "../naming.ts";
import { FieldGroup } from "../ux/Layout.tsx";
import { MoreMenu } from "../ux/Menu.tsx";
import { SearchSelect } from "../ux/SearchSelect.tsx";

type Recurrence = components["schemas"]["Recurrence"];
type Weekday = components["schemas"]["Weekday"];
const reasons: Record<string, string> = {
  manual: "Paused", owner_lost_access: "Paused: its owner can no longer create issues here. Resume to take it over.",
  template_invalid: "Paused: the template no longer validates. Fix the template, then resume.",
  owner_two_factor: "Paused: its owner must turn on two-step verification, which this workspace requires.",
};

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
  // The template last used here comes first, else the first one (Parkinson's law): a one-template project needs no choice.
  const [picked, setPicked] = useState(rule?.templateId ?? "");
  const template = picked || templates?.[0]?.id || "";
  const startDay = today();
  return <Dialog title={rule ? "Edit recurring issue" : "New recurring issue"} onClose={onClose}>
    {action.dialog}
    <Form action={action} submit={(fields) => {
      action.run(async () => {
        if (frequency === "weekly" && fields.getAll("byDay").length === 0) throw new Error("Choose at least one day of the week.");
        const zone = zoneProblem(val(fields, "timeZone"));
        if (zone) throw fieldError(zone, "timeZone");
        // "1, 15", "1 15" and "1;15" are the same days (Postel's law).
        const monthDays = val(fields, "byMonthDay").split(/[\s,;]+/u).filter(Boolean).map(Number);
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
        const name = templates?.find((t) => t.id === body.templateId)?.name ?? "The rule";
        announce(rule ? `${name}: recurring issue saved.` : `${name} now repeats. The first issue is created on its next date.`);
      });
    }}>
      {/* What it creates, then when (chunking); dates typed as people write them (Postel's law). */}
      <FieldGroup legend="What it creates">
        <label className="field"><span>Template</span><SearchSelect name="template" required value={template} onChange={setPicked} recentKey={`recent:templates:${project.id}`}
          options={(templates ?? []).map((t) => ({ value: t.id, label: t.name }))} /></label>
      </FieldGroup>
      <FieldGroup legend="When">
      <div className="row">
        <label className="field"><span>Repeats</span><select value={frequency} onChange={(e) => { setFrequency(e.target.value as Recurrence["frequency"]); }}>
          <option value="daily">Daily</option><option value="weekly">Weekly</option><option value="monthly">Monthly</option>
        </select></label>
        <label className="field"><span>Every</span><input name="interval" type="text" inputMode="numeric" data-normalise="number" min={1} max={365} defaultValue={rule?.interval ?? 1} /></label>
      </div>
      {/* The room of the taller of the two stays, also empty: the fields under it keep their place when Repeats changes (R05-31). */}
      <div className="repeat-on">
      {frequency === "weekly" && <fieldset className="choices"><legend>On</legend>{days.map(([key, label]) =>
        <label key={key}><input type="checkbox" name="byDay" value={key} defaultChecked={rule?.byDay.includes(key)} /> {label}</label>)}
      </fieldset>}
      {frequency === "monthly" && <label className="field"><span>Days of the month</span>
        <input name="byMonthDay" pattern="\s*-?\d+([\s,;]+-?\d+)*\s*" aria-describedby="month-days-hint" defaultValue={rule?.byMonthDay.join(", ") ?? "1"} />
        <span id="month-days-hint" className="hint">Days 1 to 31, separated by commas or spaces, like 1, 15. -1 is the last day of the month.</span></label>}
      </div>
      <div className="row">
        <label className="field"><span>Starts</span><input name="startDate" type="text" data-normalise="date" required placeholder="e.g. today, mon, 2027-01-04" autoComplete="off" defaultValue={rule?.startDate ?? startDay} /></label>
        <TimeField label="Time" name="time" required defaultValue={rule?.time ?? "09:00"} />
        <label className="field"><span>Time zone</span><ZoneInput name="timeZone" defaultValue={rule?.timeZone ?? timeZone()} /></label>
      </div>
      </FieldGroup>
      <p className="hint">Saving makes you the rule’s owner: issues are created as you. Dates missed while the server was down are skipped, and you can catch up on them later. Dates that pass while the rule is paused are not created.</p>
      <FormError />
      <DialogActions><button type="submit">{rule ? "Save rule" : "Create rule"}</button></DialogActions>
    </Form>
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
  return <details className="occurrences folded" onToggle={(event) => { setOpen(event.currentTarget.open); }}>
    <summary><NavIcon name="expand" />History</summary>
    {occurrences.error ? <LoadFailed inline what="The history" error={occurrences.error} busy={occurrences.isFetching} onRetry={() => occurrences.refetch()} />
      : !items ? open && <Loading shape="list" rows={3}>Loading the history…</Loading>
      : items.length === 0 ? <EmptyState className="compact" icon="clock" title="No occurrences yet.">Each issue it creates, or a date it skips, is listed here on the day it falls due.</EmptyState>
      : <>
        <ul className="plain" aria-label="Occurrences">{items.map((o) => {
          const target = o.issueId && { workspace, project: project.id, issue: o.issueId };
          return <li key={o.occursAt}>{formatDay(o.date)}: {o.state === "created" ? "created" : "skipped"}
            {target && <> · <a href={href(target)} onClick={(event) => { follow(event, target); }}>Open issue<span className="visually-hidden"> of {formatDay(o.date)}</span></a></>}</li>;
        })}</ul>
        {occurrences.data?.nextCursor && <p className="muted">The latest {historyLimit} occurrences.</p>}
      </>}
  </details>;
}

export function Recurrences({ project }: { project: Project }) {
  const { workspace } = useScope();
  const rules = useRecurrences(project.id);
  // A rule is known by its template's name.
  const named = useTemplates(project.id);
  const templates = named.data;
  const failed = rules.error ?? named.error;
  const refresh = useRefresh();
  const action = useAdminAction();
  const [editing, setEditing] = useState<Recurrence | "new">();
  const { configure } = may(project);
  const path = (r: Recurrence) => ({ path: { workspace, project: project.id, recurrence: r.id }, header: { "If-Match": versionTag(r.version) } });
  return <section className="panel" aria-labelledby="recurrences-title">
    {action.dialog}
    <h3 id="recurrences-title">Recurring issues</h3>
    {failed && <LoadFailed what="The recurring issues" error={failed} busy={rules.isFetching || named.isFetching}
      onRetry={() => Promise.all([rules, named].filter((query) => query.error).map((query) => query.refetch()))} />}
    {!failed && !(rules.data && templates) && <PageLoading shape="list" rows={2}>Loading recurring issues…</PageLoading>}
    {rules.data && templates && <>
    {/* No dead end: without a template, the way to make one (it is on this page, just above). */}
    {rules.data.length === 0 && <EmptyState icon="clock" title="No recurring issues yet."
      action={configure ? templates.length === 0
        ? <a className="button secondary" href="#templates-title" onClick={(event) => { event.preventDefault(); focusOn("templates-title"); document.getElementById("templates-title")?.scrollIntoView({ block: "start" }); }}>Make a template first</a>
        : <button className="secondary" onClick={() => { setEditing("new"); }}>New recurring issue</button> : undefined}>
      Each one creates an issue from a template on a schedule, such as a weekly report.</EmptyState>}
    {rules.data.length > 0 && <ul className="records recurrences">{rules.data.map((r) => ({ r, name: templates.find((t) => t.id === r.templateId)?.name })).map(({ r, name }) => <li key={r.id} aria-label={name ?? "Recurring issue"}>
      <div className="trash-row">
      <span><strong>{name}</strong> · {describeRule(r)}</span>
      {configure && <div className="actions row-actions">
        <button className="quiet" onClick={() => { setEditing(r); }}>Edit<span className="visually-hidden"> {name}</span></button>
        {/* One action in view; the rare ones behind "…", Delete last (Hick's law, Pareto, serial position). */}
        <MoreMenu label={`More actions for ${name ?? "this recurring issue"}`} items={[
          { label: r.state === "active" ? "Pause" : "Resume", disabled: action.busy, run: () => {
            action.run(async () => {
              const now = data(await api.PUT("/workspaces/{workspace}/projects/{project}/recurrences/{recurrence}/state", { params: path(r), body: { state: r.state === "active" ? "paused" : "active" } }));
              await refresh();
              announce(now.state !== "active" ? `${name ?? "The rule"} is paused. No issues are created until you resume it.`
                : `${name ?? "The rule"} is active again.${now.nextOccurrenceAt ? ` The next issue is created on ${formatDateTimeIn(now.nextOccurrenceAt, now.timeZone)}.` : ""}`);
            });
          } },
          ...((r.skippedCount ?? 0) > 0 ? [{ label: `Catch up ${String(Math.min(20, r.skippedCount ?? 0))} skipped`, disabled: action.busy, run: () => {
            action.run(async () => {
              const after = data(await api.POST("/workspaces/{workspace}/projects/{project}/recurrences/{recurrence}/catch-up", { params: path(r), body: { limit: Math.min(20, r.skippedCount ?? 1) } }));
              await refresh();
              // The result in numbers (peak-end rule): how many issues it made, and how many are still skipped.
              const made = Math.max(0, (r.skippedCount ?? 0) - (after.skippedCount ?? 0));
              announce(`Created ${counted(made, "issue")} from ${name ?? "the rule"}.${(after.skippedCount ?? 0) > 0 ? ` ${String(after.skippedCount)} still skipped.` : ""} History lists them.`);
            });
          } }] : []),
          { label: "Delete…", danger: true, disabled: action.busy, run: () => {
            ask({ title: `Delete the recurring issue ${name ?? ""}?`, object: name, detail: `${describeRule(r)}. No more issues are created; the ones it created are kept.`, action: "Delete" }, () => {
              action.run(async () => {
                check(await api.DELETE("/workspaces/{workspace}/projects/{project}/recurrences/{recurrence}", { params: path(r) }));
                await refresh();
                announce(`Recurring issue ${name ?? ""} deleted.`);
              });
            });
          } },
        ]} />
      </div>}
      </div>
      <p className="muted">{r.state === "active" && r.nextOccurrenceAt ? `Next: ${formatDateTimeIn(r.nextOccurrenceAt, r.timeZone)}` : reasons[r.pauseReason ?? "manual"]}
        {r.lastOccurrenceDate && ` · Last: ${formatDay(r.lastOccurrenceDate)}`}{(r.skippedCount ?? 0) > 0 && ` · ${String(r.skippedCount)} skipped`}</p>
      {/* A pause leaves nothing to catch up on (ADR 0035): the next issue is the first one due after Resume (P19-010). */}
      {r.state !== "active" && configure && <p className="hint">Resume starts with the next date after today. Issues that were due while the rule was paused are not created, and there is nothing to catch up on.</p>}
      <History project={project} rule={r} />
    </li>)}</ul>}
    </>}
    <Alert>{action.error}</Alert>
    {configure && rules.data && rules.data.length > 0 && (templates?.length ?? 0) > 0 && <button className="secondary" onClick={() => { setEditing("new"); }}>New recurring issue</button>}
    {editing && <RuleForm project={project} rule={editing === "new" ? undefined : editing} onClose={() => { setEditing(undefined); }} />}
  </section>;
}
