import type { components } from "@schoty/sdk";
import { useQuery } from "@tanstack/react-query";
import { useId, useState } from "react";
import { Conflict } from "./Conflict.tsx";
import { Dialog, DialogActions } from "./Dialog.tsx";
import { api, check, data, versionTag } from "./api.ts";
import { Alert, CopyButton, Form, FormError, val } from "./forms.tsx";
import { useKey, useMilestones, useProjectTypes, useRefresh, useScope, workflowStatus, type Project } from "./issues.ts";
import { MarkDone } from "./Transitions.tsx";
import { useAdminAction } from "./admin/common.tsx";
import { announce } from "./announce.tsx";
import { focusAfter, nextRow } from "./focus.ts";
import { ask } from "./confirm.tsx";
import { dayIn, formatDay, formatDayRange, timeZone, today } from "./time.ts";
import { daysBetween } from "./dates.ts";
import { counted } from "./naming.ts";
import { NavIcon } from "@schoty/design-tokens";
import { ProjectHeader, ReadOnlyNote } from "./ProjectHeader.tsx";
import { tip } from "./tooltip.ts";
import { MAX_DAY, withFieldErrors } from "./fieldErrors.ts";
import { href, navigate, type Route } from "./route.ts";
import { Loading } from "./loading.tsx";
import { SkeletonList } from "./ux/Skeleton.tsx";
import { Marker } from "./ux/Marker.tsx";
import { MoreMenu } from "./ux/Menu.tsx";
import { LoadFailed } from "./LoadFailed.tsx";
import { EmptyState } from "./EmptyState.tsx";
import "./css/lists.css";

type Milestone = components["schemas"]["Milestone"];

const fieldLabels: Record<string, string> = {
  name: "Milestone name", description: "Description", startDate: "Start date", targetDate: "Target date", state: "State", releaseNotes: "Release notes introduction",
};
const fieldCodes: Record<string, string> = {
  invalid_name: "must be 1 to 100 characters", invalid_description: "is too long", invalid_state: "is not open or closed", invalid_release_notes: "is too long",
  invalid_date: "is not a valid date (years 1 to 9999)", before_start_date: "is before the start date",
};

export { useMilestones };

function MilestoneForm({ project, milestone: opened, onClose, onSaved }: { project: Project; milestone?: Milestone | undefined; onClose: () => void;
  /** Said once it is saved, with the way to its issues (flow, peak-end rule): the milestone and whether it was new. */
  onSaved: (milestone: Milestone, created: boolean) => void }) {
  const { workspace } = useScope();
  const refresh = useRefresh();
  const action = useAdminAction();
  const id = useId();
  const [milestone, setMilestone] = useState(opened);
  // What someone else saved while this was open: nothing is sent until the user has chosen between the two (P10-008).
  const [theirs, setTheirs] = useState<Milestone>();
  const save = (f: FormData, version = milestone?.version ?? 0) => {
    const body = {
      name: val(f, "name").trim(), description: val(f, "description").trim(), releaseNotes: val(f, "releaseNotes").trim(),
      ...(val(f, "startDate") && { startDate: val(f, "startDate") }), ...(val(f, "targetDate") && { targetDate: val(f, "targetDate") }),
      ...(milestone && { state: (theirs ?? milestone).state }),
    };
    action.run(async () => {
      const path = { workspace, project: project.id };
      let saved: Milestone;
      try {
        if (milestone) {
          const result = await api.PUT("/workspaces/{workspace}/projects/{project}/milestones/{milestone}", {
            params: { path: { ...path, milestone: milestone.id }, header: { "If-Match": versionTag(version) } }, body });
          if (result.response.status === 412) {
            const latest = data(await api.GET("/workspaces/{workspace}/projects/{project}/milestones", { params: { path } })).items.find((item) => item.id === milestone.id);
            if (!latest) throw new Error("This milestone was deleted. Copy what you typed before closing.");
            setTheirs(latest);
            return;
          }
          saved = data(result);
        } else {
          saved = data(await api.POST("/workspaces/{workspace}/projects/{project}/milestones", { params: { path }, body }));
        }
      } catch (error) {
        throw withFieldErrors(error, fieldLabels, fieldCodes);
      }
      await refresh();
      onClose();
      onSaved(saved, !milestone);
    });
  };
  return <Dialog title={milestone ? `Edit ${milestone.name}` : "New milestone"} onClose={onClose}>
    {action.dialog}
    <Form key={milestone?.version} id={id} action={action} submit={(f) => { save(f); }}>
      <label className="field"><span>Milestone name</span><input name="name" required maxLength={100} defaultValue={milestone?.name} data-autofocus /></label>
      <div className="row">
        {/* Typed in any common way ("next fri", "12/31", "+2w") and sent as YYYY-MM-DD (Postel's law). */}
        <label className="field"><span>Start date</span><input name="startDate" type="text" data-normalise="date" autoComplete="off" spellCheck={false} placeholder="e.g. next mon" defaultValue={milestone?.startDate} /></label>
        <label className="field"><span>Target date</span><input name="targetDate" type="text" data-normalise="date" autoComplete="off" spellCheck={false} placeholder="e.g. 12/31 or +6w" defaultValue={milestone?.targetDate} /></label>
      </div>
      <p className="hint">Dates as 2026-12-31, 12/31, next fri or +6w; up to {formatDay(MAX_DAY)}.</p>
      <label className="field"><span>Description</span><textarea name="description" rows={3} maxLength={5000} defaultValue={milestone?.description} /></label>
      <ReleaseNotesField value={milestone?.releaseNotes} />
      <FormError />
      {theirs && <Conflict what="This milestone" onLoad={() => { setMilestone(theirs); setTheirs(undefined); void refresh(); }}
        onOverwrite={() => { const form = document.getElementById(id); setTheirs(undefined); if (form instanceof HTMLFormElement) save(new FormData(form), theirs.version); }} />}
      <DialogActions><button type="submit" disabled={theirs !== undefined}>{milestone ? "Save milestone" : "Create milestone"}</button></DialogActions>
    </Form>
  </Dialog>;
}

/** The release-notes introduction (ADR 0106): Markdown placed as written at the top of the generated notes. */
const ReleaseNotesField = ({ value }: { value: string | undefined }) => <label className="field">
  <span>Release notes introduction (optional, Markdown)</span>
  <textarea name="releaseNotes" rows={4} maxLength={10000} defaultValue={value} aria-describedby="release-notes-hint" />
  <span id="release-notes-hint" className="hint">Shown at the top of the release notes, above the issues.</span>
</label>;

/**
 * Issues of the milestone whose sub-issues are all done while they are still open (QA A17-7), such as an epic nobody
 * closed: the release notes would list them as not included. Each gets a one-click move to done.
 */
function FinishedParents({ project, milestone }: { project: Project; milestone: Milestone }) {
  const { workspace } = useScope();
  const key = useKey();
  const refresh = useRefresh();
  const types = useProjectTypes(project.id).data;
  const issues = useQuery({
    queryKey: key("milestones", project.id, milestone.id, "parents", milestone.version),
    queryFn: async ({ signal }) => data(await api.POST("/workspaces/{workspace}/issues/query", {
      params: { path: { workspace }, query: { childCounts: true, limit: 100 } },
      body: { filter: { kind: "and", children: [{ kind: "project", id: project.id }, { kind: "milestone", id: milestone.id }] } }, signal,
    })).items,
  });
  const finished = (issues.data ?? []).filter((issue) => {
    const category = workflowStatus(types, issue)?.category;
    return issue.childCounts && issue.childCounts.total > 0 && issue.childCounts.done === issue.childCounts.total
      && category !== undefined && category !== "done" && category !== "canceled";
  });
  if (finished.length === 0) return null;
  return <div className="notice" role="status">
    <p>All sub-issues are done, but {finished.length === 1 ? "this issue is" : "these issues are"} still open and would be listed as not included:</p>
    <ul className="records" aria-label="Open issues with every sub-issue done">{finished.map((issue) => <li key={issue.id}>
      <code>{issue.key}</code> {issue.title}
      <MarkDone issue={issue} onChanged={refresh} after={() => document.querySelector("dialog[open] input[name=releaseName]")} />
    </li>)}</ul>
  </div>;
}

function ReleaseForm({ project, milestone, onClose }: { project: Project; milestone: Milestone; onClose: () => void }) {
  const { workspace } = useScope();
  const refresh = useRefresh();
  const action = useAdminAction();
  const open = milestone.progress.total - milestone.progress.done - milestone.progress.canceled;
  // Once released, the milestone's row is in the other group, without the button that opened this (P10-003).
  const row = `[data-milestone="${milestone.id}"]`;
  return <Dialog title={`Release ${milestone.name}`} onClose={onClose} returnFocus={() => document.querySelector(`${row} .milestone-release`) ?? document.querySelector(`${row} .milestone-name a`)}>
    {action.dialog}
    <Form action={action} submit={(f) => {
      const name = val(f, "releaseName").trim();
      action.run(async () => {
        try {
          data(await api.POST("/workspaces/{workspace}/projects/{project}/milestones/{milestone}/release", {
            params: { path: { workspace, project: project.id, milestone: milestone.id }, header: { "If-Match": versionTag(milestone.version) } },
            body: { ...(name && { releaseName: name }), releaseNotes: val(f, "releaseNotes").trim() } }));
        } catch (error) {
          throw withFieldErrors(error, { ...fieldLabels, releaseName: "Release name" }, fieldCodes);
        }
        await refresh();
        onClose();
        announce(`Released ${milestone.name}.`);
      });
    }}>
      {open > 0 && <p className="notice">{open === 1 ? "1 issue is not done. It stays in the milestone and is listed" : `${String(open)} issues are not done. They stay in the milestone and are listed`} as not included.</p>}
      <FinishedParents project={project} milestone={milestone} />
      <label className="field"><span>Release name (optional, for example a version)</span><input name="releaseName" maxLength={100} data-autofocus /></label>
      <ReleaseNotesField value={milestone.releaseNotes} />
      <FormError />
      <p className="hint">Releasing closes the milestone. You can reopen it from Released and closed.</p>
      <DialogActions><button type="submit">Release</button></DialogActions>
    </Form>
  </Dialog>;
}

function Notes({ project, milestone, onClose }: { project: Project; milestone: Milestone; onClose: () => void }) {
  const { workspace } = useScope();
  const key = useKey();
  const notes = useQuery({
    queryKey: key("milestones", project.id, milestone.id, "notes", milestone.version, timeZone()),
    // The "Released" line names the day in the reader's display zone, as the list does (A17-8).
    queryFn: async ({ signal }) => data(await api.GET("/workspaces/{workspace}/projects/{project}/milestones/{milestone}/release-notes", {
      params: { path: { workspace, project: project.id, milestone: milestone.id }, query: { timeZone: timeZone() } }, signal })).markdown,
  });
  return <Dialog title={`Release notes: ${fullName(milestone)}`} onClose={onClose}>
    {notes.data === undefined ? notes.error ? <LoadFailed inline what="The release notes" error={notes.error} busy={notes.isFetching} onRetry={() => notes.refetch()} />
      : <Loading>Loading release notes…</Loading> : <>
      <pre className="release-notes" tabIndex={0} aria-label="Release notes in Markdown">{notes.data}</pre>
      <DialogActions cancel="Close">
        <CopyButton text={notes.data}>Copy Markdown</CopyButton>
        <button type="button" onClick={() => {
          const url = URL.createObjectURL(new Blob([notes.data], { type: "text/markdown" }));
          const a = document.createElement("a");
          a.href = url;
          a.download = `${milestone.releaseName ?? milestone.name}.md`;
          a.click();
          URL.revokeObjectURL(url);
        }}>Download Markdown</button>
      </DialogActions>
    </>}
  </Dialog>;
}

/** What a milestone is called: its release name, once it has one, with its own name after it. */
const fullName = (m: Milestone) => m.releaseName && m.releaseName !== m.name ? `${m.releaseName} (${m.name})` : m.name;

/** How far a milestone's dates have run, in words and as a marker position (0–100) on its bar while it is under way. */
function schedule(m: Milestone, now: string): { text: string; late: boolean; at?: number } {
  if (m.startDate && m.startDate > now) {
    const days = daysBetween(now, m.startDate);
    return { text: days === 1 ? "Starts tomorrow" : `Starts in ${counted(days, "day")}`, late: false };
  }
  if (!m.targetDate) return { text: "No target date", late: false };
  const left = daysBetween(now, m.targetDate);
  if (left < 0) return { text: left === -1 ? "1 day overdue" : `${String(-left)} days overdue`, late: true };
  const text = left === 0 ? "Due today" : `${counted(left, "day")} left`;
  if (!m.startDate) return { text, late: false };
  const length = daysBetween(m.startDate, m.targetDate);
  return { text, late: false, at: length > 0 ? Math.round(daysBetween(m.startDate, now) / length * 100) : 100 };
}

/**
 * A project's milestones (ADR 0166), on its Milestones page (`page`, under the project header with New milestone) and in
 * Settings › Projects: a one-line summary, then Open milestones (by target date, each with a bar of done and canceled
 * issues, a marker at today and the days left) and Released and closed ones, quieter. A milestone's name opens its issues.
 */
export function Milestones({ project, page = false }: { project: Project; page?: boolean }) {
  const { workspace } = useScope();
  const refresh = useRefresh();
  const action = useAdminAction();
  const milestones = useMilestones(project.id);
  const [editing, setEditing] = useState<Milestone | "new">();
  const [releasing, setReleasing] = useState<Milestone>();
  const [notes, setNotes] = useState<Milestone>();
  const manage = project.capabilities.administer && !project.archivedAt;
  // The release dialog counts open issues from the milestone as the list has it now, so closing epics from the dialog updates it (A17-2).
  const releasingNow = releasing && (milestones.data?.find((m) => m.id === releasing.id) ?? releasing);
  // The project's Issues page filtered to the milestone, done and canceled issues included.
  const issuesOf = (m: Milestone): Route => ({ workspace, project: project.id, tab: "issues", filter: JSON.stringify({ kind: "milestone", id: m.id }) });
  const now = today();
  const all = milestones.data ?? [];
  const open = all.filter((m) => m.state === "open" && !m.releasedAt).sort((a, b) => (a.targetDate ?? "9999").localeCompare(b.targetDate ?? "9999"));
  const finished = all.filter((m) => !open.includes(m));
  const late = open.filter((m) => schedule(m, now).late).length;
  const create = () => { setEditing("new"); };
  const Head = page ? "h3" : "h4";
  const row = (m: Milestone) => {
    const { done, canceled, total } = m.progress;
    const live = m.state === "open" && !m.releasedAt;
    const when = live ? schedule(m, now) : undefined;
    const share = (count: number) => total > 0 ? `${String(count / total * 100)}%` : "0%";
    return <li key={m.id} data-milestone={m.id} className={live ? "milestone-row" : "milestone-row finished"}
      aria-label={fullName(m)}>
      <div className="milestone-head">
        <p className="milestone-name"><a href={href(issuesOf(m))} {...tip(`Show issues in ${m.releaseName ?? m.name}`)}
          onClick={(event) => { event.preventDefault(); navigate(issuesOf(m)); }}><span className="visually-hidden">Issues in </span>{m.releaseName ?? m.name}</a>
          {m.releaseName && m.releaseName !== m.name && <span className="muted"> ({m.name})</span>}
          {/* Finished work not yet released stays in view until it is (Zeigarnik effect); its row offers Release…. */}
          {live && total > 0 && done + canceled === total && <> <Marker tone="attention">Ready to release</Marker></>}</p>
        <p className="milestone-when">{m.releasedAt ? `Released ${formatDay(dayIn(m.releasedAt))}`
          : m.state === "closed" ? "Closed"
          : m.startDate && m.targetDate ? formatDayRange(m.startDate, m.targetDate, { month: "short", day: "numeric", year: "numeric" })
          : m.targetDate ? `Due ${formatDay(m.targetDate)}` : m.startDate ? `Starts ${formatDay(m.startDate)}` : "No dates"}</p>
      </div>
      <div className="milestone-progress">
        {/* How far it is (goal-gradient effect): done and canceled issues out of all, as a bar with its values, and in words beside it. */}
        {/* An empty milestone has no range to report (0 of 0): its bar is drawn only, and the words beside it say "No issues" (BUG-08). */}
        <div className="milestone-track" {...total > 0 ? { role: "progressbar", "aria-label": `Progress of ${m.releaseName ?? m.name}`, "aria-valuemin": 0, "aria-valuemax": total,
          "aria-valuenow": done + canceled, "aria-valuetext": `${String(done)} of ${String(total)} done${canceled > 0 ? `, ${String(canceled)} canceled` : ""}${when ? `; ${when.text}` : ""}` }
          : { "aria-hidden": true }}>
          <span className="milestone-parts">
            <span className="milestone-done" style={{ inlineSize: share(done) }} />
            <span className="milestone-canceled" style={{ inlineSize: share(canceled) }} />
          </span>
          {when?.at !== undefined && <span className="milestone-today" style={{ insetInlineStart: `${String(Math.min(100, Math.max(0, when.at)))}%` }} />}
        </div>
        <p><span>{total === 0 ? "No issues" : `${String(done)} of ${String(total)} done`}{canceled > 0 && `, ${String(canceled)} canceled`}</span>
          {when && <span className={when.late ? "milestone-left late" : "milestone-left"}>{when.late && <NavIcon name="clock" />}{when.text}</span>}</p>
      </div>
      <div className="actions milestone-actions">
        {/* Release… and Reopen share the first place, so the actions line up down both groups (P28-021). */}
        {manage && live && <button type="button" className={total > 0 && done + canceled === total ? "quiet milestone-release ready" : "quiet milestone-release"} onClick={() => { setReleasing(m); }}>Release…<span className="visually-hidden"> {m.name}</span></button>}
        {manage && m.state === "closed" && <button type="button" className="quiet milestone-reopen" disabled={action.busy} onClick={() => {
            action.run(async () => {
              data(await api.PUT("/workspaces/{workspace}/projects/{project}/milestones/{milestone}", {
                params: { path: { workspace, project: project.id, milestone: m.id }, header: { "If-Match": versionTag(m.version) } },
                body: { name: m.name, description: m.description, state: "open", ...(m.startDate && { startDate: m.startDate }), ...(m.targetDate && { targetDate: m.targetDate }) } }));
              await refresh();
              announce(`Reopened ${m.name}.`);
              focusAfter(() => document.querySelector(`[data-milestone="${m.id}"]:not(:has(.milestone-reopen)) .milestone-name a`));
            });
          }}>Reopen<span className="visually-hidden"> {m.name}</span></button>}
        <button type="button" className="quiet" onClick={() => { setNotes(m); }}>Release notes<span className="visually-hidden"> of {m.name}</span></button>
        {/* The rare ones behind "…", Delete last and apart (Hick's law, Fitts's law: it no longer stands next to Edit). */}
        {manage && <MoreMenu label={`More actions for ${m.name}`} className="quiet menu-button milestone-more" items={[
          { label: "Edit…", run: () => { setEditing(m); } },
          { label: "Delete…", danger: true, disabled: action.busy, run: () => {
            const next = nextRow(document.querySelector(`[data-milestone="${m.id}"] .milestone-more`) ?? undefined, "li", ".milestone-name a");
            // Not undoable (a deleted milestone cannot be restored), so it asks, naming what goes and for how many issues (cognitive bias).
            ask({ title: `Delete ${m.name}?`, object: fullName(m),
              detail: `${total === 0 ? "It has no issues." : `Its ${total === 1 ? "issue stays" : `${String(total)} issues stay`} and ${total === 1 ? "loses" : "lose"} the milestone.`} A deleted milestone can’t be restored.`, action: "Delete" }, () => {
              action.run(async () => {
                check(await api.DELETE("/workspaces/{workspace}/projects/{project}/milestones/{milestone}", {
                  params: { path: { workspace, project: project.id, milestone: m.id }, header: { "If-Match": versionTag(m.version) } } }));
                await refresh();
                announce(`Deleted ${m.name}.`);
                focusAfter(next, "milestones-title");
              });
            });
          } },
        ]} />}
      </div>
    </li>;
  };
  // On the project page the header sits inside the section, as on the Issues page, so both share one column, and `data-list` makes it
  // the Issues page's own, so the header stays in place from tab to tab (R05-11, lists.css).
  return <section className={page ? "milestones-page plan-page" : "panel"} data-list={page ? "table" : undefined} aria-labelledby="milestones-title">
    {page && <ProjectHeader project={project} current="milestones" actions={manage && <button type="button" className="primary head-primary" onClick={create}>New milestone</button>} />}
    {page && project.archivedAt && <ReadOnlyNote project={project} />}
    {action.dialog}
    {/* On the project's Milestones page the header names it: the heading stays for screen readers, one level under the project. */}
    {page ? <h2 id="milestones-title" className="visually-hidden">Milestones</h2> : <h3 id="milestones-title">Milestones</h3>}
    <Alert>{action.error}</Alert>
    {/* Shaped like the rows that come (Doherty threshold): no jump when they land. */}
    {milestones.isPending && <SkeletonList label="Loading milestones…" rows={page ? 4 : 2} tall />}
    {milestones.error && !milestones.data && <LoadFailed inline={!page} what="The milestones" error={milestones.error} busy={milestones.isFetching} onRetry={() => milestones.refetch()} />}
    {/* In Settings the panel has its own New milestone button, right under this. */}
    {milestones.data?.length === 0 && <EmptyState icon="milestones" title="No milestones yet."
      action={page && manage && <button type="button" className="secondary" onClick={create}>Create the first milestone</button>}>
      A milestone is a date the work aims for, such as a release or a sprint; it tracks how much of its work is done.
    </EmptyState>}
    {all.length > 0 && <p className="plan-summary">
      <span><strong>{open.length}</strong> open</span>
      {late > 0 && <span className="late"><NavIcon name="clock" /><strong>{late}</strong> overdue</span>}
      {finished.length > 0 && <span><strong>{finished.length}</strong> released or closed</span>}
    </p>}
    {open.length > 0 && <div className="plan-group">
      <Head className="plan-group-head">Open <span className="count">{open.length}</span></Head>
      <ul className="records milestone-list" aria-label="Open milestones">{open.map(row)}</ul>
    </div>}
    {finished.length > 0 && <div className="plan-group">
      <Head className="plan-group-head">Released and closed <span className="count">{finished.length}</span></Head>
      <ul className="records milestone-list" aria-label="Released and closed milestones">{finished.map(row)}</ul>
    </div>}
    {manage && !page && milestones.data && <button type="button" className="secondary" onClick={create}>New milestone</button>}
    {editing !== undefined && <MilestoneForm project={project} milestone={editing === "new" ? undefined : editing} onClose={() => { setEditing(undefined); }}
      onSaved={(saved, created) => {
        // A designed end (peak-end rule): what was saved, with its issues one press away; focus goes to its row's name.
        announce(created ? `Created ${saved.name}.` : `Saved ${saved.name}.`, { action: { label: "Show issues", run: () => { navigate(issuesOf(saved)); } } });
        focusAfter(() => document.querySelector(`[data-milestone="${saved.id}"] .milestone-name a`));
      }} />}
    {releasingNow && <ReleaseForm project={project} milestone={releasingNow} onClose={() => { setReleasing(undefined); }} />}
    {notes && <Notes project={project} milestone={notes} onClose={() => { setNotes(undefined); }} />}
  </section>;
}
