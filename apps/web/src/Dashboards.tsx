import type { components } from "@schoty/sdk";
import { Conflict } from "./Conflict.tsx";
import { useLeaveGuard } from "./leave.ts";
import { sameDoc } from "./richtext.ts";
import { useQuery } from "@tanstack/react-query";
import { useEffect, useRef, useState, type CSSProperties, type PointerEvent, type ReactNode } from "react";
import { Dialog, DialogActions } from "./Dialog.tsx";
import { ScheduleFlags } from "./Schedule.tsx";
import { APIError, api, check, data, message, pages, problemCode, versionTag } from "./api.ts";
import { announce } from "./announce.tsx";
import { focusAfter, focusSoon, pageHeading } from "./focus.ts";
import { adjust, freeSpot, type Box } from "./grid.ts";
import { Alert, Form, FormError, useAction, val } from "./forms.tsx";
import { isWorkspaceAdmin, priorityLabel, useKey, usePeople, useRefresh, useScope, useUnnamed, useViews } from "./issues.ts";
import { href, navigate, useRoute, follow } from "./route.ts";
import { useTimeZone } from "./time.ts";
import { issueCount } from "./naming.ts";
import { dateRange } from "./dates.ts";
import { Loading } from "./loading.tsx";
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
  view_list: { w: 6, h: 4, limit: 10 }, view_count: { w: 3, h: 2 }, calendar: { w: 6, h: 4, days: 14 }, my_work: { w: 6, h: 3 },
};
const scopeLabel: Record<DashboardScope, string> = { personal: "Only me", project: "Everyone in a project", workspace: "Everyone in the workspace" };
const categoryLabel: Record<string, string> = { backlog: "Backlog", todo: "To do", active: "In progress", done: "Done", canceled: "Canceled" };
const place = (w: Box): CSSProperties => ({ "--x": w.x + 1, "--y": w.y + 1, "--w": w.w, "--h": w.h } as CSSProperties);
const where = (w: Box) => `column ${String(w.x + 1)}, row ${String(w.y + 1)}, ${String(w.w)} wide, ${String(w.h)} tall`;

export function Dashboards({ id }: { id?: string | undefined }) {
  return id ? <DashboardPage id={id} /> : <DashboardList />;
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
    {scope === "project" && <label className="field"><span>Project</span><select value={project} onChange={(event) => { onProject(event.target.value); }}>
      {projects.filter((p) => p.id === project || managed.includes(p)).map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
    </select></label>}
  </>;
}

function DashboardList() {
  const { workspace } = useScope();
  const key = useKey();
  const action = useAction();
  const [scope, setScope] = useState<DashboardScope>("personal");
  const [project, setProject] = useState("");
  const list = useQuery({
    queryKey: key("dashboard", "list"),
    queryFn: async ({ signal }) => pages(async (cursor) => data(await api.GET("/workspaces/{workspace}/dashboards", {
      params: { path: { workspace }, query: cursor ? { cursor } : {} }, signal,
    }))),
  });
  return <>
    {list.error && <Alert>{message(list.error)}</Alert>}
    {list.isPending && <Loading>Loading dashboards…</Loading>}
    {list.data?.length === 0 && <p>No dashboards yet.</p>}
    {list.data && list.data.length > 0 && <ul className="records" aria-label="Dashboards">{list.data.map((d) => <li key={d.id}>
      <a href={href({ workspace, page: "dashboards", item: d.id })} onClick={(event) => { follow(event, { workspace, page: "dashboards", item: d.id }); }}>{d.name}</a>
      {" "}<span className="muted">{scopeLabel[d.scope]}</span>
    </li>)}</ul>}
    <section className="panel" aria-labelledby="new-dashboard">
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
        <label className="field"><span>Dashboard name</span><input name="name" required maxLength={200} /></label>
        <ScopeFields scope={scope} project={project} onScope={setScope} onProject={setProject} />
        <FormError />
        <button type="submit">Create dashboard</button>
      </Form>
    </section>
  </>;
}

function DashboardPage({ id }: { id: string }) {
  const { workspace } = useScope();
  const key = useKey();
  const views = useViews();
  const [editing, setEditing] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const dashboard = useQuery({
    queryKey: key("dashboard", id),
    queryFn: async ({ signal }) => data(await api.GET("/workspaces/{workspace}/dashboards/{dashboard}", { params: { path: { workspace, dashboard: id } }, signal })),
  });
  const d = dashboard.data;
  useTitle(d?.name ?? "Dashboard");
  // Relative date filters ("due this week") resolve in the display time zone (ADR 0095).
  const zone = useTimeZone();
  const result = useQuery({
    queryKey: key("dashboard", id, "data", d?.version, zone),
    enabled: Boolean(d),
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
  const back = <a className="back" href={href({ workspace, page: "dashboards" })} onClick={(event) => { follow(event, { workspace, page: "dashboards" }); }}>All dashboards</a>;
  if (dashboard.error) {
    return <>{back}<Alert>{dashboard.error instanceof APIError && (dashboard.error.status === 404 || dashboard.error.status === 400) ? "This dashboard is not available." : message(dashboard.error)}</Alert></>;
  }
  if (!d) return <Loading>Loading dashboard…</Loading>;
  const title = (w: Widget) => w.viewId ? `${kindLabel[w.kind]} · ${views.data?.find((v) => v.id === w.viewId)?.name ?? "Saved view"}` : kindLabel[w.kind];
  return <section aria-labelledby="dashboard-title">
    <div className="section-head">
      <h2 id="dashboard-title">{d.name}</h2>
      <span className="actions">
        {d.canEdit && !editing && <>
          <button id="edit-dashboard" className="secondary" onClick={() => { setEditing(true); focusSoon("dashboard-name"); }}>Edit dashboard</button>
          <button className="secondary danger" onClick={() => { setDeleting(true); }}>Delete dashboard</button>
        </>}
        {back}
      </span>
    </div>
    {editing ? <DashboardEditor dashboard={d} title={title} onDone={() => { setEditing(false); focusSoon("edit-dashboard"); }} /> : <>
      {result.error && <Alert>{message(result.error)}</Alert>}
      {views.error && <Alert>{`Saved view names could not be loaded: ${message(views.error)}`}</Alert>}
      {d.widgets.length === 0 && <p>This dashboard has no widgets yet.</p>}
      <div className="dash-grid" aria-busy={result.isFetching}>{d.widgets.map((w, at) => {
        const widget = result.data?.version === d.version ? result.data.widgets[at] : undefined;
        return <WidgetBox key={at} id={`widget-${String(at)}`} title={title(w)} style={place(w)}>
          {widget ? <WidgetBody widget={w} result={widget} /> : !result.error && <p role="status">{result.data ? "This dashboard changed; updating…" : "Loading…"}</p>}
        </WidgetBox>;
      })}</div>
    </>}
    {deleting && <DeleteDashboard dashboard={d} onClose={() => { setDeleting(false); }} />}
  </section>;
}

/** A widget scrolls inside its grid cell; its last lines fade while more is below (styles.css). */
function WidgetBox({ id, title, style, children }: { id: string; title: string; style: CSSProperties; children: ReactNode }) {
  const box = useRef<HTMLElement>(null);
  useScrollEdges(box);
  return <section ref={box} className="widget" style={style} tabIndex={0} aria-labelledby={id}><h3 id={id}>{title}</h3>{children}</section>;
}

function DeleteDashboard({ dashboard, onClose }: { dashboard: Dashboard; onClose: () => void }) {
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
        navigate({ workspace, page: "dashboards" });
        await refresh();
        announce(`Deleted ${dashboard.name}.`);
        focusAfter(pageHeading);
      })}>Delete</button>
    </DialogActions>
  </Dialog>;
}

type Linked = { id: string; key: string; title: string; startDate?: string | null | undefined; dueDate?: string | null | undefined };

function IssueLinks({ items, range = false }: { items: Linked[]; range?: boolean }) {
  const route = useRoute();
  return <ul className="widget-issues">{items.map((issue) => {
    const when = range ? dateRange(issue) : issue.dueDate;
    return <li key={issue.id}>
      <a href={href({ ...route, issue: issue.key })} onClick={(event) => { follow(event, { ...route, issue: issue.key }); }}>
        <code>{issue.key}</code> <span className="issue-title" {...cut(issue.title)}>{issue.title}</span></a>{when && <span className="muted"><span className="visually-hidden">, </span>{when}</span>}
    </li>;
  })}</ul>;
}

const redactedNote = <p className="muted">The view’s filter refers to things you can’t see; those conditions match nothing for you.</p>;

function WidgetBody({ widget, result }: { widget: Widget; result: WidgetData }) {
  const { workspace, user } = useScope();
  const people = usePeople([]);
  const unnamed = useUnnamed("");
  if (result.status === "forbidden") return <p className="notice">You don’t have access to this widget’s view.</p>;
  if (result.status === "error") {
    return <p className="notice error">{result.reason === "invalid_filter" ? "This widget can’t be shown: its view’s filter or sort is no longer valid." : "This widget can’t be shown: its settings are not valid."}</p>;
  }
  const { list, count, calendar, myWork } = result;
  if (list) return <>
    {list.items.length === 0 ? <p className="muted">No matching issues.</p> : <IssueLinks items={list.items} />}
    <p className="muted">{list.truncated ? `Showing ${String(list.items.length)} of ${String(list.total)} issues` : issueCount(list.total)}</p>
    {list.filterRedacted && redactedNote}
  </>;
  if (count) {
    const label = (key: string) => widget.groupBy === "status_category" ? categoryLabel[key] ?? key : widget.groupBy === "priority" ? priorityLabel[key] ?? key
      : key === "none" ? "Unassigned" : key === user ? "You" : people.get(key) ?? unnamed("Former member");
    // People a guest may not see the names of are one row: several of the same name would tell nothing apart.
    const rows = [...count.groups?.reduce((sum, g) => sum.set(label(g.key), (sum.get(label(g.key)) ?? 0) + g.count), new Map<string, number>()) ?? []];
    return <>
      <p className="widget-total">{count.total} <span className="muted">issues</span></p>
      {count.groups && <table className="issues"><tbody>{rows.map(([name, issues]) => <tr key={name}><th scope="row">{name}</th><td>{issues}</td></tr>)}</tbody></table>}
      {count.filterRedacted && redactedNote}
    </>;
  }
  if (calendar) {
    // As many issues as the widget has lines for (a grid row is about three); the view's calendar has them all.
    const shown = calendar.issues.slice(0, Math.max(5, widget.h * 3 - 3));
    const all = widget.viewId && { workspace, view: widget.viewId, as: "calendar" as const };
    return <>
      <ScheduleFlags schedule={calendar} />
      {calendar.issues.length === 0 ? <p className="muted">Nothing scheduled from {calendar.from} to {calendar.to}.</p> : <IssueLinks items={shown} range />}
      {shown.length < calendar.issues.length && <p className="muted">Showing {shown.length} of {issueCount(calendar.issues.length)}.{all && <>{" "}
        <a href={href(all)} onClick={(event) => { follow(event, all); }}>Open the calendar</a></>}</p>}
    </>;
  }
  if (myWork) return <dl className="facts">
    <dt>Overdue</dt><dd>{myWork.overdue.length}</dd>
    <dt>Due today</dt><dd>{myWork.dueToday.length}</dd>
    <dt>Next 7 days</dt><dd>{myWork.upcoming.length}</dd>
    <dt>Later or no due date</dt><dd>{myWork.later.length}</dd>
    <dt>Unread notifications</dt><dd>{myWork.unreadNotifications}</dd>
  </dl>;
  return <p className="notice error">This widget can’t be shown: the server returned no data for it.</p>;
}

type Drag = { index: number; edge: "move" | "resize"; x: number; y: number; dx: number; dy: number };

/** Edits name, scope and the widget layout. Every pointer operation has a button or field alternative. */
function DashboardEditor({ dashboard: live, title, onDone }: { dashboard: Dashboard; title: (w: Widget) => string; onDone: () => void }) {
  // Edits apply to the version the editor opened; a newer one on the server is a conflict (412).
  const [from, setFrom] = useState(live);
  return <DashboardForm key={from.version} dashboard={from} title={title} onLoad={setFrom} onDone={onDone} />;
}

function DashboardForm({ dashboard, title, onLoad, onDone }: { dashboard: Dashboard; title: (w: Widget) => string; onLoad: (latest: Dashboard) => void; onDone: () => void }) {
  const { workspace } = useScope();
  const refresh = useRefresh();
  const views = useViews();
  const action = useAction();
  const [name, setName] = useState(dashboard.name);
  const [scope, setScope] = useState(dashboard.scope);
  const [project, setProject] = useState(dashboard.scopeId ?? "");
  const [widgets, setWidgets] = useState<Widget[]>(dashboard.widgets);
  const [kind, setKind] = useState<Kind>("view_list");
  const [theirs, setTheirs] = useState<Dashboard>();
  const [announcement, setAnnouncement] = useState("");
  const [drag, setDrag] = useState<Drag>();
  const grid = useRef<HTMLDivElement>(null);

  const dirty = !sameDoc([name, scope, project, widgets], [dashboard.name, dashboard.scope, dashboard.scopeId ?? "", dashboard.widgets]);
  useLeaveGuard(dirty, { title: "Leave without saving?", detail: `Your changes to the dashboard ${dashboard.name} are not saved.` },
    (to) => to.workspace === workspace && to.page === "dashboards" && to.item === dashboard.id);

  const add = () => {
    const size = sizes[kind];
    const spot = freeSpot(widgets, size.w, size.h);
    const view = views.data?.[0]?.id;
    if (widgets.length >= 24) { setAnnouncement("A dashboard holds at most 24 widgets."); return; }
    if (!spot) { setAnnouncement("There is no free space for another widget of this size."); return; }
    if (kind !== "my_work" && !views.data) { setAnnouncement("Saved views are not loaded yet; try again."); return; }
    if (kind !== "my_work" && !view) { setAnnouncement("Create a saved view first; this widget shows one."); return; }
    setWidgets([...widgets, { ...size, ...spot, kind, ...(kind !== "my_work" && view ? { viewId: view } : {}) }]);
    setAnnouncement(`Added widget ${String(widgets.length + 1)}, ${kindLabel[kind]}, at ${where(spot)}.`);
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
  const remove = (at: number) => {
    setWidgets(widgets.filter((_, i) => i !== at));
    setAnnouncement(`Removed widget ${String(at + 1)}.`);
  };
  const drop = () => {
    if (!drag || !grid.current) return;
    setDrag(undefined);
    const style = getComputedStyle(grid.current);
    const column = (grid.current.getBoundingClientRect().width + parseFloat(style.columnGap)) / 12;
    const row = parseFloat(style.gridAutoRows) + parseFloat(style.rowGap);
    const dc = Math.round(drag.dx / column);
    const dr = Math.round(drag.dy / row);
    if (dc !== 0 || dr !== 0) change(drag.index, drag.edge === "move" ? { x: dc, y: dr } : { w: dc, h: dr });
  };
  const down = (event: PointerEvent<HTMLElement>, index: number) => {
    // Narrow screens show one column, so pointer positions do not map to the grid; the buttons still work.
    if (event.button !== 0 || matchMedia("(max-width: 650px)").matches) return;
    event.currentTarget.setPointerCapture(event.pointerId);
    setDrag({ index, edge: (event.target as HTMLElement).dataset.edge === "resize" ? "resize" : "move", x: event.clientX, y: event.clientY, dx: 0, dy: 0 });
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
  return <Form className="dashboard-editor" action={action} submit={() => { save(dashboard.version); }}>
    <label className="field"><span>Dashboard name</span><input id="dashboard-name" name="name" value={name} onChange={(event) => { setName(event.target.value); }} required maxLength={200} /></label>
    <ScopeFields scope={scope} project={project} onScope={setScope} onProject={setProject} />
    <div className="inline-form">
      <label className="field"><span>New widget</span><select value={kind} onChange={(event) => { setKind(event.target.value as Kind); }}>
        {(Object.keys(kindLabel) as Kind[]).map((k) => <option key={k} value={k}>{kindLabel[k]}</option>)}
      </select></label>
      <button type="button" className="secondary" onClick={add} aria-disabled={widgets.length >= 24}>Add widget</button>
    </div>
    <p role="status" className="instruction">{announcement}</p>
    {views.error && <Alert>{`Saved views could not be loaded: ${message(views.error)}`}</Alert>}
    <p className="instruction">Drag a widget to move it or its corner to resize it, or use the buttons for each widget below.</p>
    <div className="dash-grid editing" ref={grid} aria-label="Layout preview">{widgets.map((w, at) =>
      <div key={at} className="tile" style={{ ...place(w), ...(drag?.index === at && drag.edge === "move" && { transform: `translate(${String(drag.dx)}px, ${String(drag.dy)}px)` }) }}
        onPointerDown={(event) => { down(event, at); }} onPointerUp={drop} onPointerCancel={() => { setDrag(undefined); }}
        onPointerMove={(event) => { if (drag?.index === at) setDrag({ ...drag, dx: event.clientX - drag.x, dy: event.clientY - drag.y }); }}>
        <span>{at + 1}. {title(w)}</span>
        <span className="resize" data-edge="resize" aria-hidden="true" />
      </div>)}</div>
    {widgets.map((w, at) => {
      const n = String(at + 1);
      const can = (delta: Partial<Box>) => adjust(widgets, at, delta) !== undefined;
      const button = (label: string, visible: string, delta: Partial<Box>) =>
        <button type="button" className="secondary" aria-label={label} aria-disabled={!can(delta)} onClick={() => { change(at, delta); }}>{visible}</button>;
      const hidden = views.data !== undefined && !views.data.some((v) => v.id === w.viewId);
      return <fieldset key={at} className="widget-settings">
        <legend>Widget {n}: {kindLabel[w.kind]}</legend>
        {w.kind !== "my_work" && <label className="field"><span>Saved view</span><select value={w.viewId ?? ""} onChange={(event) => { set(at, { viewId: event.target.value }); }}>
          {(hidden || !views.data) && <option value={w.viewId ?? ""}>{hidden ? "A view you can’t see (kept)" : "Loading views…"}</option>}
          {views.data?.map((v) => <option key={v.id} value={v.id}>{v.name}</option>)}
        </select></label>}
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
        <div className="actions">
          {button(`Move widget ${n} left`, "Left", { x: -1 })}{button(`Move widget ${n} right`, "Right", { x: 1 })}
          {button(`Move widget ${n} up`, "Up", { y: -1 })}{button(`Move widget ${n} down`, "Down", { y: 1 })}
          {button(`Make widget ${n} narrower`, "Narrower", { w: -1 })}{button(`Make widget ${n} wider`, "Wider", { w: 1 })}
          {button(`Make widget ${n} shorter`, "Shorter", { h: -1 })}{button(`Make widget ${n} taller`, "Taller", { h: 1 })}
          <button type="button" className="secondary danger" aria-label={`Remove widget ${n}`} onClick={() => { remove(at); }}>Remove</button>
        </div>
      </fieldset>;
    })}
    {theirs && <Conflict what="This dashboard" onOverwrite={() => { setTheirs(undefined); save(theirs.version); }} onLoad={() => { onLoad(theirs); void refresh(); }} />}
    <FormError />
    <div className="actions">
      <button type="submit" disabled={theirs !== undefined}>Save dashboard</button>
      <button type="button" className="secondary" onClick={onDone}>Cancel</button>
    </div>
  </Form>;
}
