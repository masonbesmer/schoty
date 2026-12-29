import type { components } from "@schoty/sdk";
import { Conflict } from "./Conflict.tsx";
import { useLeaveGuard } from "./leave.ts";
import { sameDoc } from "./richtext.ts";
import { keepPreviousData, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef, useState, type CSSProperties, type PointerEvent, type ReactNode } from "react";
import { Dialog, DialogActions } from "./Dialog.tsx";
import { ScheduleFlags, markLabel } from "./Schedule.tsx";
import { DateText } from "./Badges.tsx";
import { ViewHead } from "./ProjectHeader.tsx";
import { NavIcon } from "@schoty/design-tokens";
import "./css/board.css";
import "./css/feeds.css";
import { APIError, api, check, data, pages, problemCode, versionTag } from "./api.ts";
import { announce } from "./announce.tsx";
import { focusAfter, focusSoon, pageHeading } from "./focus.ts";
import { adjust, freeSpot, landing, type Box } from "./grid.ts";
import { Alert, Form, FormError, useAction, val } from "./forms.tsx";
import { isWorkspaceAdmin, priorityLabel, useDirectory, useKey, usePeople, useRefresh, useScope, useTypesOf, useUnnamed, useViews, workflowStatus, type Issue } from "./issues.ts";
import { href, navigate, useRoute, follow } from "./route.ts";
import { formatDay, useTimeZone } from "./time.ts";
import { issueCount } from "./naming.ts";
import { agenda } from "./dates.ts";
import { firstEntries, viewGroups, narrowerThan, inLayoutOrder } from "./dashboards.ts";
import { EmptyState } from "./EmptyState.tsx";
import { useLookups } from "./settled.ts";
import { LoadFailed } from "./LoadFailed.tsx";
import { PageLoading } from "./loading.tsx";
import { FieldGroup, FormActions, SearchSelect, SkeletonList, fill } from "./ux/index.ts";

/** Rows a widget's placeholder draws at most (Miller's law). */
const CHUNK = 7;
import { useScrollEdges } from "./Table.tsx";
import { cut } from "./tooltip.ts";
import { useTitle } from "./title.ts";

type Dashboard = components["schemas"]["Dashboard"];
type Widget = components["schemas"]["DashboardWidget"];
type WidgetData = components["schemas"]["DashboardWidgetData"];
type Kind = components["schemas"]["DashboardWidgetKind"];
type DashboardScope = components["schemas"]["DashboardScope"];

const kindLabel: Record<Kind, string> = { view_list: "Issue list", view_count: "Issue count", calendar: "Upcoming dates", my_work: "My work" };
const sizes: Record<Kind, Pick<Widget, "w" | "h" | "limit" | "days">> = {
  view_list: { w: 6, h: 4, limit: 7 }, view_count: { w: 3, h: 2 }, calendar: { w: 6, h: 4, days: 14 }, my_work: { w: 6, h: 3 },
};
/** What each kind shows, under its name in the New widget field (paradox of the active user: guidance where it is chosen). */
const kindHint: Record<Kind, string> = { my_work: "Your overdue, due and upcoming issues and unread notifications, as counts.", view_list: "The first issues of a saved view.",
  view_count: "How many issues a saved view has, optionally by status, assignee or priority.", calendar: "Issues and milestones due in the days ahead, from a saved view." };
/** The kinds in the New widget field: the recommended first (My work needs no view), then those that show a saved view (chunking). */
const kindGroups: { label: string; kinds: Kind[] }[] = [{ label: "Yours", kinds: ["my_work"] }, { label: "From a saved view", kinds: ["view_list", "view_count", "calendar"] }];
const scopeLabel: Record<DashboardScope, string> = { personal: "Only me", project: "Everyone in a project", workspace: "Everyone in the workspace" };
const categoryLabel: Record<string, string> = { backlog: "Backlog", todo: "To do", active: "In progress", done: "Done", canceled: "Canceled" };
const place = (w: Box): CSSProperties => ({ "--x": w.x + 1, "--y": w.y + 1, "--w": w.w, "--h": w.h } as CSSProperties);
const where = (w: Box) => `column ${String(w.x + 1)}, row ${String(w.y + 1)}, ${String(w.w)} wide, ${String(w.h)} tall`;

export function Dashboards({ id }: { id?: string | undefined }) {
  return id ? <DashboardPage key={id} id={id} /> : <DashboardList />;
}

/** Scopes the caller may create or move a dashboard to, as for saved views. */
function ScopeFields({ scope, project, onScope, onProject }: {
  scope: DashboardScope; project: string; onScope: (scope: DashboardScope) => void; onProject: (project: string) => void;
}) {
  const { role, projects } = useScope();
  const managed = projects.filter((p) => p.capabilities.administer && !p.archivedAt);
  const allowed = (["personal", "project", "workspace"] as const).filter((item) => item === scope || item === "personal" ||
    (item === "project" && managed.length > 0) || (item === "workspace" && isWorkspaceAdmin(role)));
  return <>
    <label className="field"><span>Visible to</span><select value={scope} onChange={(event) => {
      const next = allowed.find((item) => item === event.target.value) ?? "personal";
      onScope(next);
      if (next === "project" && !project) onProject(managed[0]?.id ?? "");
    }}>
      {allowed.map((item) => <option key={item} value={item}>{scopeLabel[item]}</option>)}
    </select></label>
    {/* The projects are data, possibly many: a searchable choice, the ones chosen lately first (choice overload). */}
    {scope === "project" && <SearchSelect label="Project" value={project} onChange={onProject} placeholder="Choose a project" recentKey="recent:dashboard-project"
      options={projects.filter((p) => p.id === project || managed.includes(p)).map((p) => ({ value: p.id, label: p.name }))} />}
  </>;
}

function DashboardList() {
  const { workspace } = useScope();
  const key = useKey();
  const action = useAction();
  const { projects, user } = useScope();
  const people = usePeople([]);
  const unnamed = useUnnamed("");
  const [scope, setScope] = useState<DashboardScope>("personal");
  const [project, setProject] = useState("");
  const list = useQuery({
    queryKey: key("dashboard", "list"),
    queryFn: async ({ signal }) => pages(async (cursor) => data(await api.GET("/workspaces/{workspace}/dashboards", {
      params: { path: { workspace }, query: cursor ? { cursor } : {} }, signal,
    }))),
  });
  // With the names of their owners, so none reads "Former member" first.
  const { settled: named } = useLookups([useDirectory()]);
  const shown = named ? list.data : undefined;
  return <>
    <ViewHead top title={<h1 className="view-project">Dashboards</h1>} />
    {list.error && <LoadFailed what="The dashboards" error={list.error} busy={list.isFetching} onRetry={list.refetch} />}
    {!shown && !list.error && <SkeletonList rows={4} label="Loading dashboards…" />}
    {/* What a dashboard is, and the one way to start it, right here (paradox of the active user, Flow). */}
    {shown?.length === 0 && <EmptyState icon="dashboards" title="No dashboards yet."
      action={<button type="button" className="secondary" onClick={() => { const field = document.getElementById("new-dashboard-name"); field?.scrollIntoView({ block: "center" }); field?.focus(); }}>Name your first dashboard</button>}>
      A dashboard shows lists, counts and dates from your saved views on one page. It opens with a recommended set of widgets you can change.</EmptyState>}
    {shown && shown.length > 0 && <ul className="records" aria-label="Dashboards">{shown.map((d) => <li key={d.id}>
      <a href={href({ workspace, page: "dashboards", item: d.id })} onClick={(event) => { follow(event, { workspace, page: "dashboards", item: d.id }); }}>{d.name}</a>
      <span className="muted"> · {d.scope === "project" ? `Everyone in ${projects.find((item) => item.id === d.scopeId)?.name ?? "a project"}` : scopeLabel[d.scope]}
        {d.ownerId !== user && ` · by ${people.get(d.ownerId) ?? unnamed("Former member")}`}</span>
    </li>)}</ul>}
    {shown && <section className="panel" aria-labelledby="new-dashboard">
      <h2 id="new-dashboard">New dashboard</h2>
      <Form action={action} submit={(fields) => {
        void action.run(async () => {
          const created = data(await api.POST("/workspaces/{workspace}/dashboards", {
            params: { path: { workspace } },
            body: { name: val(fields, "name").trim(), scope, ...(scope === "project" && { scopeId: project }), widgets: [] },
          }));
          navigate({ workspace, page: "dashboards", item: created.id });
          focusAfter("dashboard-title");
        });
      }}>
        <label className="field"><span>Dashboard name</span><input id="new-dashboard-name" name="name" required maxLength={200} {...fill.thingName()} /></label>
        <ScopeFields scope={scope} project={project} onScope={setScope} onProject={setProject} />
        <FormError />
        <FormActions><button type="submit" className="primary">Create dashboard</button></FormActions>
      </Form>
    </section>}
  </>;
}

function DashboardPage({ id }: { id: string }) {
  const { workspace } = useScope();
  const client = useQueryClient();
  const key = useKey();
  const views = useViews();
  const [editing, setEditing] = useState(false);
  const dashboard = useQuery({
    queryKey: key("dashboard", id),
    queryFn: async ({ signal }) => data(await api.GET("/workspaces/{workspace}/dashboards/{dashboard}", { params: { path: { workspace, dashboard: id } }, signal })),
  });
  const d = dashboard.data;
  useTitle(d?.name ?? "Dashboard");
  // Relative date filters ("due this week") resolve in the display time zone (ADR 0095).
  const zone = useTimeZone();
  const result = useQuery({
    // Asked for together with the dashboard itself, so not by its version: the answer says which version it is for, and
    // `behind` asks again when that is not the one shown (REV2-10). The frames stay while it is read, and each says that it is updating.
    queryKey: key("dashboard", id, "data", zone),
    enabled: !dashboard.error || Boolean(d),
    placeholderData: keepPreviousData,
    queryFn: async ({ signal }) => data(await api.GET("/workspaces/{workspace}/dashboards/{dashboard}/data", {
      params: { path: { workspace, dashboard: id }, query: { timeZone: zone } }, signal,
    })),
  });
  // Data for another version than the dashboard shown: fetch whichever side is older.
  const behind = d && result.data && !result.isFetching && !dashboard.isFetching && result.data.version !== d.version ? result.data.version > d.version ? "dashboard" : "data" : undefined;
  useEffect(() => {
    if (behind === "dashboard") void dashboard.refetch();
    else if (behind === "data") void result.refetch();
  }, [behind]); // eslint-disable-line react-hooks/exhaustive-deps
  // What the widgets draw besides their data: the views' names and people. The page waits for these too, so nothing in a widget
  // moves once drawn; only at first, as on My work. The statuses that mark an issue as late are a round of their own, known
  // only from the issues: they are not waited for, since the mark comes at the row's end and moves nothing (REV2-10).
  const directory = useDirectory();
  const { settled: named } = useLookups([views, directory], result.data !== undefined);
  const ready = result.data !== undefined && named;
  const head = (name: string, actions?: ReactNode) => <ViewHead top actions={actions} title={<>
    <a className="view-project dash-crumb" href={href({ workspace, page: "dashboards" })} onClick={(event) => { follow(event, { workspace, page: "dashboards" }); }}>Dashboards</a>
    <span className="view-sep" aria-hidden="true">›</span><h1 id="dashboard-title" className="view-page-name" {...cut(name)}>{name}</h1></>} />;
  const edit = () => { setEditing(true); focusSoon("dashboard-name"); };
  const heading = (item: Dashboard) => head(item.name, item.canEdit && !editing && <button id="edit-dashboard" className="secondary" disabled={!d} onClick={edit}>Edit dashboard</button>);
  const [listed] = useState(() => client.getQueryData<Dashboard[]>(key("dashboard", "list"))?.find((item) => item.id === id));
  // A failed refetch keeps the dashboard, and an edit of it, on screen; one that is gone goes.
  const gone = dashboard.error instanceof APIError && [400, 403, 404].includes(dashboard.error.status);
  const failed = dashboard.error && <LoadFailed what="This dashboard" error={dashboard.error} busy={dashboard.isFetching} onRetry={dashboard.refetch} />;
  if (gone) return <>{head("Dashboard")}<Alert>This dashboard is not available.</Alert></>;
  // The header waits for the dashboard, unless the list has already said its name: a name and an Edit button that arrive in a
  // drawn header give it a second line on a phone and push the page down. The widgets then come each in its own frame.
  const waiting = <PageLoading shape="grid" rows={4}>Loading dashboard…</PageLoading>;
  // In a box as large as the page with its header, so that the page does not start higher than its loader did.
  const alone = <div className="page-to-come">{waiting}</div>;
  if (!d) return failed ? <>{head("Dashboard")}{failed}</> : listed ? <>{heading(listed)}{waiting}</> : alone;
  const title = (w: Widget) => w.viewId ? `${kindLabel[w.kind]} · ${views.data?.find((v) => v.id === w.viewId)?.name ?? "Saved view"}` : kindLabel[w.kind];
  return <section aria-labelledby="dashboard-title">
    {heading(d)}
    {failed}
    {editing ? <DashboardEditor dashboard={d} title={title} onDone={() => { setEditing(false); focusSoon("edit-dashboard"); }} /> : <>
      {result.error && <LoadFailed what="This dashboard’s data" error={result.error} busy={result.isFetching} onRetry={result.refetch} />}
      {ready && views.error && <LoadFailed what="Saved view names" error={views.error} busy={views.isFetching} onRetry={views.refetch} />}
      {d.widgets.length === 0 ? <EmptyState icon="dashboards" title="This dashboard has no widgets yet."
        action={d.canEdit && <button type="button" className="secondary" onClick={edit}>Edit dashboard</button>}>Widgets show lists, counts and dates from saved views, and your own work.</EmptyState>
        // Every frame is drawn at once in its place and size, each with a placeholder shaped like its content until its data is
        // there (Doherty threshold): no widget holds the others back, and nothing moves when they fill.
        : (ready || !result.error) && <div className="dash-grid" aria-busy={!ready || result.isFetching}>{inLayoutOrder(d.widgets).map(({ widget: w, at }, order) => {
            const widget = ready && result.data.version === d.version ? result.data.widgets[at] : undefined;
            return <WidgetBox key={at} id={`widget-${String(at)}`} title={<WidgetTitle widget={w} name={w.viewId ? views.data?.find((v) => v.id === w.viewId)?.name : undefined} />} style={place(w)}>
              {widget && ready ? <WidgetBody widget={w} result={widget} today={result.data.today} />
                : ready ? <p role="status">This dashboard changed; updating…</p>
                  : <SkeletonList rows={Math.max(1, Math.min(CHUNK, w.h * 2 - 2))} label={order === 0 ? "Loading the widgets…" : ""} />}
            </WidgetBox>;
          })}</div>}
    </>}
  </section>;
}

/** A widget scrolls inside its grid cell; its last lines fade while more is below (styles.css). */
/** The view a widget shows, as a link to it, under what kind of widget it is (P05-020). */
function WidgetTitle({ widget: w, name }: { widget: Widget; name: string | undefined }) {
  const { workspace } = useScope();
  if (!w.viewId) {
    const to = { workspace, page: "home" as const };
    return <a href={href(to)} onClick={(event) => { follow(event, to); }}>{kindLabel[w.kind]}</a>;
  }
  const to = { workspace, view: w.viewId, ...(w.kind === "calendar" && { as: "calendar" as const }) };
  return <><span className="widget-kind">{kindLabel[w.kind]}<span className="visually-hidden"> ·{" "}</span></span>
    {name === undefined ? "Saved view" : <a href={href(to)} onClick={(event) => { follow(event, to); }}>{name}</a>}</>;
}

function WidgetBox({ id, title, style, children }: { id: string; title: ReactNode; style: CSSProperties; children: ReactNode }) {
  const box = useRef<HTMLElement>(null);
  useScrollEdges(box);
  return <section ref={box} className="widget" style={style} tabIndex={0} aria-labelledby={id}><h3 id={id} aria-level={2}>{title}</h3>{children}</section>;
}

function DeleteDashboard({ dashboard, onClose, onDeleted }: { dashboard: Dashboard; onClose: () => void; onDeleted: () => void }) {
  const { workspace } = useScope();
  // The version the person confirmed, not whatever a refetch brings in while the dialog is open.
  const [version] = useState(dashboard.version);
  const refresh = useRefresh();
  const action = useAction();
  return <Dialog title="Delete dashboard" onClose={onClose}>
    <p>Delete “{dashboard.name}” for everyone who can see it?</p>
    <Alert>{action.error}</Alert>
    <DialogActions safe>
      <button type="button" className="danger-fill" disabled={action.busy} onClick={() => void action.run(async () => {
        try {
          check(await api.DELETE("/workspaces/{workspace}/dashboards/{dashboard}", { params: { path: { workspace, dashboard: dashboard.id }, header: { "If-Match": versionTag(version) } } }));
        } catch (error) {
          if (problemCode(error) === "stale_version") { await refresh(); throw new Error("Someone changed this dashboard after you opened it. Review it and try again.", { cause: error }); }
          throw error;
        }
        onDeleted();
        navigate({ workspace, page: "dashboards" });
        await refresh();
        announce(`Deleted ${dashboard.name}.`);
        focusAfter(pageHeading);
      })}>Delete</button>
    </DialogActions>
  </Dialog>;
}

function IssueLink({ issue }: { issue: { key: string; title: string } }) {
  const route = useRoute();
  return <a href={href({ ...route, issue: issue.key })} onClick={(event) => { follow(event, { ...route, issue: issue.key }); }}>
    <code>{issue.key}</code> <span className="issue-title" {...cut(issue.title)}>{issue.title}</span></a>;
}

/** The issues of a view with their due dates, an open one past its date marked as on Projects (ADR 0163). */
function IssueLinks({ items, today }: { items: Issue[]; today: string }) {
  const projects = [...new Set(items.map((issue) => issue.projectId))];
  const types = useTypesOf(projects);
  return <ul className="widget-issues">{items.map((issue) => {
    const category = workflowStatus(types[projects.indexOf(issue.projectId)]?.data, issue)?.category;
    const late = Boolean(issue.dueDate) && (issue.dueDate ?? "") < today && category !== undefined && category !== "done" && category !== "canceled";
    return <li key={issue.id}>
      <IssueLink issue={issue} />{issue.dueDate && <span className={late ? "widget-due late" : "widget-due"}><span className="visually-hidden">, </span>
        {late && <NavIcon name="clock" />}{late ? "Overdue " : "Due "}<DateText value={issue.dueDate} /></span>}
    </li>;
  })}</ul>;
}

type ScheduleData = NonNullable<WidgetData["calendar"]>;

/** The period as an agenda, like the narrow calendar: its days, today always, with their milestones and at most `limit` issues. */
function Agenda({ schedule: s, today, limit }: { schedule: ScheduleData; today: string; limit: number }) {
  const milestones = s.milestones.flatMap((m) => { const day = m.targetDate ?? m.startDate; return day ? [{ id: m.id, name: m.name, day }] : []; });
  const days = firstEntries(agenda(s.issues, s, today, milestones.map((m) => m.day)), limit);
  return <ol className="widget-agenda">{days.map(({ day, entries: shown }) => ({ day, shown, names: milestones.filter((m) => m.day === day) })).map(({ day, shown, names }) => <li key={day}>
    <p className="widget-day">{formatDay(day, { weekday: "short", month: "short", day: "numeric" })}{day === today && <span className="agenda-today">Today</span>}</p>
    <ul className="widget-issues">
      {names.map((m) => <li key={m.id}><span className="agenda-diamond" aria-hidden="true">◆</span>Milestone: {m.name}</li>)}
      {shown.map(({ item, mark }) => <li key={item.id}><IssueLink issue={item} /><span className="widget-due"><span className="visually-hidden">, </span>{markLabel[mark]}</span></li>)}
      {shown.length === 0 && names.length === 0 && <li className="muted">Nothing on this day.</li>}
    </ul>
  </li>)}</ol>;
}

const redactedNote = <p className="muted">The view’s filter refers to things you can’t see; those conditions match nothing for you.</p>;

function WidgetBody({ widget, result, today }: { widget: Widget; result: WidgetData; today: string }) {
  const { workspace, user } = useScope();
  const people = usePeople([]);
  const unnamed = useUnnamed("");
  if (result.status === "forbidden") return <p className="notice">You don’t have access to this widget’s view.</p>;
  if (result.status === "error") {
    return <p className="notice error">{result.reason === "invalid_filter" ? "This widget can’t be shown: its view’s filter or sort is no longer valid." : "This widget can’t be shown: its settings are not valid."}</p>;
  }
  const { list, count, calendar, myWork } = result;
  if (list) return <>
    {list.items.length === 0 ? <p className="muted">No matching issues.</p> : <IssueLinks items={list.items} today={today} />}
    {/* A list that goes on says so and leads to the rest (Zeigarnik effect). */}
    <p className="muted">{list.truncated && widget.viewId ? <>Showing {list.items.length} of {list.total}.{" "}
      <a href={href({ workspace, view: widget.viewId })} onClick={(event) => { if (widget.viewId) follow(event, { workspace, view: widget.viewId }); }}>Show all {list.total} issues</a></>
      : list.truncated ? `Showing ${String(list.items.length)} of ${String(list.total)} issues` : issueCount(list.total)}</p>
    {list.filterRedacted && redactedNote}
  </>;
  if (count) {
    const label = (key: string) => widget.groupBy === "status_category" ? categoryLabel[key] ?? key : widget.groupBy === "priority" ? priorityLabel[key] ?? key
      : key === "none" ? "Unassigned" : key === user ? "You" : people.get(key) ?? unnamed("Former member");
    // People a guest may not see the names of are one row: several of the same name would tell nothing apart.
    const rows = [...count.groups?.reduce((sum, g) => sum.set(label(g.key), (sum.get(label(g.key)) ?? 0) + g.count), new Map<string, number>()) ?? []];
    return <>
      <p className="widget-total">{count.total} <span className="muted">{count.total === 1 ? "issue" : "issues"}</span></p>
      {count.groups && <table className="issues"><tbody>{rows.map(([name, issues]) => <tr key={name}><th scope="row">{name}</th><td>{issues}</td></tr>)}</tbody></table>}
      {count.filterRedacted && redactedNote}
    </>;
  }
  if (calendar) {
    // As many issues as the widget has lines for (a grid row is about three); the view's calendar has them all.
    const limit = Math.max(5, widget.h * 3 - 3);
    const all = widget.viewId && { workspace, view: widget.viewId, as: "calendar" as const };
    return <>
      <ScheduleFlags schedule={calendar} />
      {calendar.issues.length + calendar.milestones.length === 0 ? <p className="muted">Nothing scheduled from <DateText value={calendar.from} /> to <DateText value={calendar.to} />.</p>
        : <Agenda schedule={calendar} today={today} limit={limit} />}
      {calendar.issues.length > 0 && <p className="muted">{issueCount(calendar.issues.length)} in this period.{all && <>{" "}
        <a href={href(all)} onClick={(event) => { follow(event, all); }}>Open the calendar</a></>}</p>}
    </>;
  }
  if (myWork) {
    // The link is the count; its hit area is the whole row (styles.css).
    const fact = (name: string, count: number, page: "home" | "inbox" = "home") => <div className="fact"><dt>{name}</dt><dd>
      <a href={href({ workspace, page })} aria-label={`${name}: ${String(count)}`} onClick={(event) => { follow(event, { workspace, page }); }}>{count}</a></dd></div>;
    return <dl className="facts">
      {fact("Overdue", myWork.overdue.length)}
      {fact("Due today", myWork.dueToday.length)}
      {fact("Next 7 days", myWork.upcoming.length)}
      {fact("Later or no due date", myWork.later.length)}
      {fact("Unread notifications", myWork.unreadNotifications, "inbox")}
    </dl>;
  }
  return <p className="notice error">This widget can’t be shown: the server returned no data for it.</p>;
}

/** `dc` and `dr` are the pointer's way in whole columns and rows. */
type Drag = { index: number; edge: "move" | "resize"; x: number; y: number; dx: number; dy: number; dc: number; dr: number };

/** Edits name, scope and the widget layout. Every pointer operation has a button or field alternative. */
function DashboardEditor({ dashboard: live, title, onDone }: { dashboard: Dashboard; title: (w: Widget) => string; onDone: () => void }) {
  // Edits apply to the version the editor opened; a newer one on the server is a conflict (412).
  const [from, setFrom] = useState(live);
  return <DashboardForm key={from.version} dashboard={from} live={live} title={title} onLoad={setFrom} onDone={onDone} />;
}

function DashboardForm({ dashboard, live, title, onLoad, onDone }: { dashboard: Dashboard; live: Dashboard; title: (w: Widget) => string; onLoad: (latest: Dashboard) => void; onDone: () => void }) {
  const { workspace } = useScope();
  const refresh = useRefresh();
  const views = useViews();
  const { projects } = useScope();
  const action = useAction();
  const [name, setName] = useState(dashboard.name);
  const [scope, setScope] = useState(dashboard.scope);
  const [project, setProject] = useState(dashboard.scopeId ?? "");
  const [widgets, setWidgets] = useState<Widget[]>(dashboard.widgets);
  const [kind, setKind] = useState<Kind>("view_list");
  const [theirs, setTheirs] = useState<Dashboard>();
  const [announcement, setAnnouncement] = useState("");
  const [drag, setDrag] = useState<Drag>();
  const [deleting, setDeleting] = useState(false);
  const deleted = useRef(false);
  const grid = useRef<HTMLDivElement>(null);

  const dirty = !sameDoc([name, scope, project, widgets], [dashboard.name, dashboard.scope, dashboard.scopeId ?? "", dashboard.widgets]);
  useLeaveGuard(dirty, { title: "Leave without saving?", detail: `Your changes to the dashboard ${dashboard.name} are not saved.` },
    (to) => deleted.current || to.workspace === workspace && to.page === "dashboards" && to.item === dashboard.id);

  const add = () => {
    const size = sizes[kind];
    const spot = freeSpot(widgets, size.w, size.h);
    // A view of the dashboard's own project where there is one; else the person chooses (P05-001).
    const view = scope === "project" ? views.data?.find((v) => v.scope === "project" && v.scopeId === project)?.id : undefined;
    if (widgets.length >= 24) { setAnnouncement("A dashboard holds at most 24 widgets."); return; }
    if (!spot) { setAnnouncement("There is no free space for another widget of this size."); return; }
    if (kind !== "my_work" && !views.data) { setAnnouncement("Saved views are not loaded yet; try again."); return; }
    if (kind !== "my_work" && views.data?.length === 0) { setAnnouncement("Create a saved view first; this widget shows one."); return; }
    setWidgets([...widgets, { ...size, ...spot, kind, ...(kind !== "my_work" && view ? { viewId: view } : {}) }]);
    setAnnouncement(`Added widget ${String(widgets.length + 1)}, ${kindLabel[kind]}, at ${where(spot)}.${kind !== "my_work" && !view ? " Choose its saved view below." : ""}`);
  };
  /** A start that works without choosing (Hick's law, Tesler's law): My work, and a list and upcoming dates of a view where there is one. */
  const starter = () => {
    const view = (scope === "project" ? views.data?.find((v) => v.scope === "project" && v.scopeId === project) : undefined) ?? views.data?.find((v) => v.scope === "personal") ?? views.data?.[0];
    const set: Widget[] = [{ ...sizes.my_work, x: 0, y: 0, kind: "my_work" }];
    if (view) set.push({ ...sizes.calendar, x: 6, y: 0, kind: "calendar", viewId: view.id }, { ...sizes.view_list, x: 0, y: 4, kind: "view_list", viewId: view.id });
    setWidgets(set);
    setAnnouncement(view ? `Added ${String(set.length)} widgets: My work, and the upcoming dates and issues of ${view.name}. Change or remove any of them below.`
      : "Added My work. Create a saved view to add lists, counts and dates from it.");
  };
  const change = (at: number, delta: Partial<Box>) => {
    const next = adjust(widgets, at, delta);
    const moved = next?.[at];
    if (!next || !moved) { setAnnouncement(`Widget ${String(at + 1)} can’t go there: another widget is in the way or it would leave the grid.`); return; }
    setWidgets(next);
    setAnnouncement(`Widget ${String(at + 1)} at ${where(moved)}.`);
  };
  const set = (at: number, patch: Partial<Widget>) => {
    const current = widgets[at];
    if (current) setWidgets(widgets.with(at, { ...current, ...patch }));
  };
  // Nothing is saved until Save, and a removed widget can be put back at once (Tesler's law: undo rather than a question).
  const remove = (at: number) => {
    const before = widgets;
    setWidgets(widgets.filter((_, i) => i !== at));
    setAnnouncement(`Removed widget ${String(at + 1)}.`);
    announce(`Removed widget ${String(at + 1)}, ${kindLabel[before[at]?.kind ?? "view_list"]}.`, { undo: () => { setWidgets(before); setAnnouncement(`Put widget ${String(at + 1)} back.`); } });
  };
  const delta = ({ edge, dc, dr }: Drag): Partial<Box> => edge === "move" ? { x: dc, y: dr } : { w: dc, h: dr };
  const drop = () => {
    if (!drag) return;
    setDrag(undefined);
    if (drag.dc !== 0 || drag.dr !== 0) change(drag.index, delta(drag));
  };
  const drags = (event: PointerEvent<HTMLElement>, index: number) => {
    if (drag?.index !== index || !grid.current) return;
    const style = getComputedStyle(grid.current);
    const column = (grid.current.getBoundingClientRect().width + parseFloat(style.columnGap)) / 12;
    const row = parseFloat(style.gridAutoRows) + parseFloat(style.rowGap);
    const dx = event.clientX - drag.x;
    const dy = event.clientY - drag.y;
    setDrag({ ...drag, dx, dy, dc: Math.round(dx / column), dr: Math.round(dy / row) });
  };
  const target = drag && landing(widgets, drag.index, delta(drag));
  const down = (event: PointerEvent<HTMLElement>, index: number) => {
    // Narrow screens show one column, so pointer positions do not map to the grid; the buttons still work.
    if (event.button !== 0 || matchMedia("(max-width: 650px)").matches) return;
    event.currentTarget.setPointerCapture(event.pointerId);
    setDrag({ index, edge: (event.target as HTMLElement).dataset.edge === "resize" ? "resize" : "move", x: event.clientX, y: event.clientY, dx: 0, dy: 0, dc: 0, dr: 0 });
  };

  const save = (version: number) => {
    void action.run(async () => {
      const path = { workspace, dashboard: dashboard.id };
      const result = await api.PUT("/workspaces/{workspace}/dashboards/{dashboard}", {
        params: { path, header: { "If-Match": versionTag(version) } },
        body: { name: name.trim(), scope, ...(scope === "project" && { scopeId: project }), widgets },
      });
      if (result.response.status === 412) { setTheirs(data(await api.GET("/workspaces/{workspace}/dashboards/{dashboard}", { params: { path } }))); return; }
      data(result);
      await refresh();
      onDone();
    });
  };
  // Two titled groups (chunking): what the dashboard is and who sees it, then its widgets, each widget a group of its own.
  return <><Form className="dashboard-editor" action={action} submit={() => { save(dashboard.version); }}>
    <FieldGroup legend="Dashboard">
      <label className="field"><span>Dashboard name</span><input id="dashboard-name" name="name" value={name} onChange={(event) => { setName(event.target.value); }} required maxLength={200} {...fill.thingName()} /></label>
      <ScopeFields scope={scope} project={project} onScope={setScope} onProject={setProject} />
    </FieldGroup>
    <FieldGroup legend="Widgets">
    <div className="inline-form">
      <label className="field"><span>New widget</span><select value={kind} aria-describedby="new-widget-hint" onChange={(event) => { setKind(event.target.value as Kind); }}>
        {kindGroups.map((group) => <optgroup key={group.label} label={group.label}>
          {group.kinds.map((k) => <option key={k} value={k}>{kindLabel[k]}{k === "my_work" ? " (recommended)" : ""}</option>)}</optgroup>)}
      </select></label>
      <button type="button" className="secondary" onClick={add} aria-disabled={widgets.length >= 24}>Add widget</button>
      {widgets.length === 0 && <button type="button" className="secondary" onClick={starter}>Add the recommended set</button>}
    </div>
    <p id="new-widget-hint" className="hint">{kindHint[kind]}{widgets.length === 0 && " The recommended set is My work, a list of your saved view and its upcoming dates."}</p>
    <p role="status" className="instruction">{announcement}</p>
    {views.error && <LoadFailed inline what="Saved views" error={views.error} busy={views.isFetching} onRetry={views.refetch} />}
    <p className="instruction dash-wide">Drag a widget to move it or its corner to resize it, or use the buttons for each widget below.</p>
    <p className="instruction dash-narrow">The layout on a wide screen. Use the buttons for each widget below to move and resize it.</p>
    <div className="dash-grid editing" ref={grid} aria-label="Layout preview">{widgets.map((w, at) =>
      <div key={at} className={drag?.index === at ? drag.edge === "move" ? "tile dragging" : "tile resizing" : "tile"} style={{ ...place(w), ...(drag?.index === at && drag.edge === "move" && { transform: `translate(${String(drag.dx)}px, ${String(drag.dy)}px)` }) }}
        onPointerDown={(event) => { down(event, at); }} onPointerUp={drop} onPointerCancel={() => { setDrag(undefined); }}
        onPointerMove={(event) => { drags(event, at); }}>
        <span>{at + 1}<span className="tile-title">. {title(w)}</span></span>
        <span className="resize" data-edge="resize" aria-hidden="true" />
      </div>)}
      {target && <div className={target.free ? "tile-target" : "tile-target refused"} style={place(target.box)} aria-hidden="true" />}</div>
    {widgets.map((w, at) => {
      const n = String(at + 1);
      const can = (delta: Partial<Box>) => adjust(widgets, at, delta) !== undefined;
      const button = (label: string, visible: string, delta: Partial<Box>) =>
        <button type="button" className="secondary" aria-label={label} aria-disabled={!can(delta)} onClick={() => { change(at, delta); }}>{visible}</button>;
      const hidden = views.data !== undefined && !views.data.some((v) => v.id === w.viewId);
      return <fieldset key={at} className="widget-settings">
        <legend>Widget {n}: {kindLabel[w.kind]}</legend>
        {/* Every saved view the person can see: a searchable choice in the views' groups, the ones used lately first (choice overload). */}
        {w.kind !== "my_work" && <SearchSelect label="Saved view" name={`widget-${n}-view`} required value={w.viewId ?? ""} disabled={!views.data}
          placeholder={views.data ? "Choose a view…" : "Loading views…"} recentKey="recent:dashboard-view" onChange={(value) => { set(at, { viewId: value }); }}
          options={[...hidden && w.viewId ? [{ value: w.viewId, label: "A view you can’t see (kept)" }] : [],
            ...viewGroups(views.data ?? [], projects).flatMap((group) => group.views.map((v) => ({ value: v.id, label: v.label, group: group.name })))]} />}
        {narrowerThan(views.data?.find((v) => v.id === w.viewId), scope, project) && <p className="notice" role="note">Not everyone who sees this dashboard can see this view.
          The others read “You don’t have access to this widget’s view.” Choose a view shared as widely, or share this one.</p>}
        {w.kind === "view_list" && <label className="field"><span>Issues shown</span>
          <input type="number" min={1} max={50} required value={w.limit ?? ""} onChange={(event) => { set(at, { limit: Number(event.target.value) }); }} /></label>}
        {w.kind === "calendar" && <label className="field"><span>Days ahead</span>
          <input type="number" min={1} max={60} required value={w.days ?? ""} onChange={(event) => { set(at, { days: Number(event.target.value) }); }} /></label>}
        {w.kind === "view_count" && <label className="field"><span>Group by</span><select value={w.groupBy ?? ""} onChange={(event) => {
          const groupBy = (["status_category", "assignee", "priority"] as const).find((g) => g === event.target.value);
          const next = { ...w };
          if (groupBy) next.groupBy = groupBy; else delete next.groupBy;
          setWidgets(widgets.with(at, next));
        }}>
          <option value="">No grouping</option><option value="status_category">Status category</option><option value="assignee">Assignee</option><option value="priority">Priority</option>
        </select></label>}
        <p className="muted">Place: {where(w)}</p>
        {/* Two framed groups of four, then Remove apart at the end (chunking, Fitts's law: the destructive one is not among the others). */}
        <div className="widget-tools">
          <div className="segmented" role="group" aria-label={`Move widget ${n}`}><span className="widget-tools-label" aria-hidden="true">Move</span>
            {button(`Move widget ${n} left`, "Left", { x: -1 })}{button(`Move widget ${n} right`, "Right", { x: 1 })}
            {button(`Move widget ${n} up`, "Up", { y: -1 })}{button(`Move widget ${n} down`, "Down", { y: 1 })}</div>
          <div className="segmented" role="group" aria-label={`Resize widget ${n}`}><span className="widget-tools-label" aria-hidden="true">Size</span>
            {button(`Make widget ${n} narrower`, "Narrower", { w: -1 })}{button(`Make widget ${n} wider`, "Wider", { w: 1 })}
            {button(`Make widget ${n} shorter`, "Shorter", { h: -1 })}{button(`Make widget ${n} taller`, "Taller", { h: 1 })}</div>
          <button type="button" className="quiet danger widget-remove" aria-label={`Remove widget ${n}`} onClick={() => { remove(at); }}>Remove</button>
        </div>
      </fieldset>;
    })}
    </FieldGroup>
    {theirs && <Conflict what="This dashboard" onOverwrite={() => { setTheirs(undefined); save(theirs.version); }} onLoad={() => { onLoad(theirs); void refresh(); }} />}
    <FormError />
    {/* The footer every form has (Jakob's law): Delete apart at the start, then Cancel, then Save, the one primary, at the end. */}
    <FormActions onCancel={onDone} apart={<button type="button" className="quiet danger" onClick={() => { setDeleting(true); }}>Delete dashboard</button>}>
      <button type="submit" className="primary" disabled={theirs !== undefined}>Save dashboard</button>
    </FormActions>
  </Form>
    {deleting && <DeleteDashboard dashboard={live} onClose={() => { setDeleting(false); }} onDeleted={() => { deleted.current = true; }} />}</>;
}
