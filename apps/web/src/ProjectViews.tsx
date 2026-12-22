import { useQuery } from "@tanstack/react-query";
import { api, data, message, pages } from "./api.ts";
import { Alert } from "./forms.tsx";
import { Board } from "./Board.tsx";
import { DateText, IssueStatus } from "./Badges.tsx";
import { NavIcon, StatusIcon } from "@schoty/design-tokens";
import { useState } from "react";
import { CreateIssue } from "./CreateIssue.tsx";
import { ProjectHeader, ReadOnlyNote } from "./ProjectHeader.tsx";
import { today } from "./time.ts";
import { CreatedNotice, ProjectTabs, modeFilter } from "./IssueList.tsx";
import { combine } from "./filters.ts";
import { IssueRows, categoryLabel } from "./IssueRows.tsx";
import { projectOfView, workflowStatus, useEpics, useKey, useProjectTypes, useScope, useViews, type Issue, type Project, type WorkflowStatus } from "./issues.ts";
import { href, useRoute, follow } from "./route.ts";
import { Loading } from "./loading.tsx";
import { cut } from "./tooltip.ts";

/** Done child issues out of all, as a bar and as text. */
function Progress({ issue }: { issue: Issue }) {
  const { done = 0, total = 0 } = issue.childCounts ?? {};
  if (total === 0) return <span className="muted">No child issues</span>;
  return <span className="progress">
    <progress max={total} value={done} aria-label={`${issue.key} progress`} />
    <span>{done} of {total} done</span>
  </span>;
}

/** The Board tab: the project's default board with the Epic chip; its saved views are under the project in the sidebar (ADR 0084). */
export function ProjectBoard({ project }: { project: Project }) {
  const views = useViews();
  const main = views.data?.find((view) => projectOfView(view) === project.id && view.projectDefault);
  // The board draws the project's header itself, with its tools (ADR 0091); until then the header stands alone.
  if (main) return <Board key={main.id} view={main} labelledBy="tab-board" project={project.id} notice={<CreatedNotice project={project} />}
    emptyNote={<BacklogPointer project={project} />} />;
  return <>
    <ProjectTabs project={project} current="board" />
    {views.error && <Alert>{message(views.error)}</Alert>}
    {!views.data ? !views.error && <Loading>Loading board…</Loading> : <p className="muted">This project has no board.</p>}
  </>;
}

/** An empty project board says how many issues wait in the backlog, which the board leaves out, and links to it (A17-10). */
function BacklogPointer({ project }: { project: Project }) {
  const { workspace } = useScope();
  const key = useKey();
  const backlog = useQuery({
    queryKey: key("issues", project.id, "count", "backlog"),
    queryFn: async ({ signal }) => data(await api.POST("/workspaces/{workspace}/issues/query", {
      params: { path: { workspace }, query: { limit: 1 } }, signal,
      body: { filter: combine({ kind: "project", id: project.id }, modeFilter.backlog) },
    })).total,
  });
  if (!backlog.data) return null;
  const to = { workspace, project: project.id, tab: "issues" as const, mode: "backlog" as const };
  return <p className="muted view-note">{backlog.data === 1 ? "1 issue is" : `${String(backlog.data)} issues are`} in the backlog, which this board leaves out.{" "}
    <a href={href(to)} onClick={(event) => { follow(event, to); }}>Open the backlog</a></p>;
}

type Category = WorkflowStatus["category"];
const epicOrder: Category[] = ["active", "todo", "backlog", "done", "canceled"];
const closedCategory = (category: Category) => category === "done" || category === "canceled";

/**
 * The Epics tab (ADR 0083, 0166): a one-line summary, then the epics grouped by status category, In progress first, each
 * group a bordered container like the Issues page's. A row is two lines (title over key, status and due date) with the
 * epic's progress at the right as a bar, "done/total" and a percentage. Done and Canceled start folded.
 */
export function Epics({ project }: { project: Project }) {
  const { workspace } = useScope();
  const route = useRoute();
  const types = useProjectTypes(project.id).data;
  const epics = useEpics(project.id);
  const [creating, setCreating] = useState(false);
  const now = today();
  const canCreate = project.capabilities.mutateIssues && Boolean(types?.some((item) => item.type.key === "epic"));
  const rows = (types && epics.data ? epics.data : []).map((epic) => ({ epic, status: workflowStatus(types, epic) }));
  const groups = epicOrder.map((category) => ({ category, rows: rows.filter((row) => (row.status?.category ?? "todo") === category)
    .sort((a, b) => (a.epic.dueDate ?? "9999").localeCompare(b.epic.dueDate ?? "9999")) })).filter((group) => group.rows.length > 0);
  const done = rows.reduce((sum, row) => sum + (row.epic.childCounts?.done ?? 0), 0);
  const total = rows.reduce((sum, row) => sum + (row.epic.childCounts?.total ?? 0), 0);
  // The header sits inside the section, as on the Issues page, so both share one centred column (lists.css).
  return <>
    <section aria-labelledby="tab-epics" className="plan-page epics-page">
      <ProjectHeader project={project} current="epics"
        actions={canCreate && <button type="button" className="head-primary" onClick={() => { setCreating(true); }}>New epic</button>} />
      {project.archivedAt && <ReadOnlyNote project={project} />}
      {epics.error && <Alert>{message(epics.error)}</Alert>}
      {(epics.isPending || (!types && !epics.error)) && <Loading>Loading epics…</Loading>}
      {epics.data && types && epics.data.length === 0 && <div className="plan-empty">
        <span className="plan-empty-icon"><NavIcon name="epics" /></span>
        <p><strong>No epics yet.</strong> An epic gathers the issues behind one larger piece of work and shows how far along it is.</p>
        {canCreate && <button type="button" className="secondary" onClick={() => { setCreating(true); }}>Create the first epic</button>}
      </div>}
      {groups.length > 0 && <>
        <p className="plan-summary">
          <span><strong>{rows.length}</strong> {rows.length === 1 ? "epic" : "epics"}</span>
          {groups.filter((group) => !closedCategory(group.category)).map((group) => <span key={group.category}>
            <span className={`row-status status-${group.category}`}><StatusIcon category={group.category} /></span><strong>{group.rows.length}</strong> {categoryLabel[group.category].toLowerCase()}</span>)}
          {total > 0 && <span><strong>{done}</strong> of {total} child issues done</span>}
        </p>
        {groups.map((group) => <details key={group.category} className="plan-group" open={!closedCategory(group.category)}>
          <summary className="plan-group-head">
            <NavIcon name="expand" />
            <span className={`row-status status-${group.category}`}><StatusIcon category={group.category} /></span>
            <span>{categoryLabel[group.category]}</span> <span className="count">{group.rows.length}</span>
          </summary>
          <ul className="epic-rows" aria-label={categoryLabel[group.category]}>{group.rows.map(({ epic, status }) => {
            const { done: closed = 0, total: all = 0 } = epic.childCounts ?? {};
            const percent = all > 0 ? Math.round(closed / all * 100) : 0;
            const late = Boolean(epic.dueDate && epic.dueDate < now) && !closedCategory(group.category);
            const to = { ...route, tab: "epics" as const, item: epic.id, epic: undefined };
            return <li key={epic.id} className="epic-row" data-issue={epic.id}>
              <div className="epic-main">
                <a className="epic-title" {...cut(epic.title)} href={href(to)} onClick={(event) => { follow(event, { workspace, project: project.id, tab: "epics", item: epic.id }); }}>{epic.title}</a>
                <p className="epic-sub">
                  <span className="epic-key">{epic.key}</span>
                  {status && status.name !== categoryLabel[status.category] && <span>{status.name}</span>}
                  {epic.dueDate && <span className={late ? "epic-due late" : "epic-due"}>{late && <NavIcon name="clock" />}
                    <DateText value={epic.dueDate} prefix={late ? "Overdue, due " : "Due "} /></span>}
                </p>
              </div>
              {all > 0
                ? <div className="epic-measure" title={`${String(closed)} of ${String(all)} child issues done`}>
                  <span className="epic-percent">{percent}%</span>
                  <span className="epic-progress"><span className="epic-bar" aria-hidden="true"><span style={{ inlineSize: `${String(percent)}%` }} /></span>{`${String(closed)}/${String(all)}`}</span>
                </div>
                : <span className="epic-progress-none">No child issues</span>}
            </li>;
          })}</ul>
        </details>)}
      </>}
    </section>
    {creating && <CreateIssue project={project} type="epic" onClose={() => { setCreating(false); }} />}
  </>;
}

/** One epic: its progress and its direct child issues, as the shared rows grouped by status category (ADR 0084). */
export function EpicPage({ project, id }: { project: Project; id: string }) {
  const { workspace } = useScope();
  const key = useKey();
  const route = useRoute();
  const types = useProjectTypes(project.id).data;
  const epic = useEpics(project.id);
  const item = epic.data?.find((row) => row.id === id);
  const children = useQuery({
    queryKey: key("issue-children", id),
    queryFn: async ({ signal }) => pages(async (cursor) => {
      const page = data(await api.GET("/workspaces/{workspace}/issues/{issue}/children", {
        params: { path: { workspace, issue: id }, query: { limit: 100, ...(cursor && { cursor }) } }, signal,
      }));
      return page.nextCursor ? { items: page.items, nextCursor: page.nextCursor } : { items: page.items };
    }),
  });
  return <>
    <ProjectTabs project={project} current="epics" />
    {project.archivedAt && <ReadOnlyNote project={project} />}
    <nav className="crumbs" aria-label="Epic"><ol>
      <li><a href={href({ workspace, project: project.id, tab: "epics" })} onClick={(event) => { follow(event, { workspace, project: project.id, tab: "epics" }); }}>Epics</a></li>
      <li aria-current="page">{item?.key ?? "Epic"}</li>
    </ol></nav>
    {epic.error && <Alert>{message(epic.error)}</Alert>}
    {epic.data && !item && <Alert>This epic is not available.</Alert>}
    {item && <section aria-labelledby="epic-title">
      <div className="section-head">
        <h2 id="epic-title"><code>{item.key}</code> {item.title}</h2>
        <IssueStatus types={types} issue={item} />
        <Progress issue={item} />
        <span className="epic-links"><a href={href({ ...route, issue: item.key })} onClick={(event) => { follow(event, { ...route, issue: item.key }); }}>Open {item.key}</a>
        <a href={href({ workspace, project: project.id, epic: item.id })} onClick={(event) => { follow(event, { workspace, project: project.id, epic: item.id }); }}>Show on the board</a></span>
      </div>
      {children.error && <Alert>{message(children.error)}</Alert>}
      {children.isPending && <Loading>Loading child issues…</Loading>}
      {children.data && children.data.length === 0 && <p className="muted">This epic has no child issues yet.</p>}
      {children.data && children.data.length > 0 && <IssueRows issues={children.data} grouping="status" categories />}
    </section>}
  </>;
}
