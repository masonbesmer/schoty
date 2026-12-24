import { useQuery } from "@tanstack/react-query";
import { api, data, message, pages } from "./api.ts";
import { Alert } from "./forms.tsx";
import { Board } from "./Board.tsx";
import { DateText, IssueStatus } from "./Badges.tsx";
import { NavIcon, StatusIcon } from "@schoty/design-tokens";
import { useState } from "react";
import { CreateIssue } from "./CreateIssue.tsx";
import { ProjectHeader, ReadOnlyNote } from "./ProjectHeader.tsx";
import { CreatedNotice, ProjectTabs, modeFilter } from "./IssueList.tsx";
import { combine } from "./filters.ts";
import { IssueRows, categoryLabel } from "./IssueRows.tsx";
import { isLate, projectOfView, workflowStatus, useEpics, useKey, useProjectTypes, useScope, useViews, type Issue, type Project, type WorkflowStatus } from "./issues.ts";
import { href, useRoute, follow } from "./route.ts";
import { Loading, PageLoading, SkeletonBoard } from "./loading.tsx";
import { cut } from "./tooltip.ts";

/** An epic's progress at the right of its row and of its own page: a percentage, a bar and done/total sub-issues. */
function EpicMeasure({ issue }: { issue: Issue }) {
  const { done = 0, total = 0 } = issue.childCounts ?? {};
  if (total === 0) return <span className="epic-progress-none">No sub-issues</span>;
  const percent = Math.round(done / total * 100);
  return <div className="epic-measure" title={`${String(done)} of ${String(total)} sub-issues done`}>
    <span className="epic-percent">{percent}%</span>
    <span className="epic-progress"><span className="epic-bar" aria-hidden="true"><span style={{ inlineSize: `${String(percent)}%` }} /></span>{`${String(done)}/${String(total)}`}</span>
  </div>;
}

/** An epic's due date, marked while it is overdue. */
function EpicDue({ epic, status }: { epic: Issue; status: WorkflowStatus | undefined }) {
  if (!epic.dueDate) return null;
  const late = isLate(epic, status);
  return <span className={late ? "epic-due late" : "epic-due"}>{late && <NavIcon name="clock" />}<DateText value={epic.dueDate} prefix={late ? "Overdue, due " : "Due "} /></span>;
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
    {!views.data ? !views.error && <SkeletonBoard label="Loading board…" /> : <p className="muted">This project has no board.</p>}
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
      {(epics.isPending || (!types && !epics.error)) && <PageLoading>Loading epics…</PageLoading>}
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
          {total > 0 && <span><strong>{done}</strong> of {total} sub-issues done</span>}
        </p>
        {groups.map((group) => <details key={group.category} className="plan-group" open={!closedCategory(group.category)}>
          <summary className="plan-group-head">
            <NavIcon name="expand" />
            <span className={`row-status status-${group.category}`}><StatusIcon category={group.category} /></span>
            <span>{categoryLabel[group.category]}</span> <span className="count">{group.rows.length}</span>
          </summary>
          <ul className="epic-rows" aria-label={categoryLabel[group.category]}>{group.rows.map(({ epic, status }) => {
            const to = { ...route, tab: "epics" as const, item: epic.id, epic: undefined };
            return <li key={epic.id} className="epic-row" data-issue={epic.id}>
              <div className="epic-main">
                <a className="epic-title" {...cut(epic.title)} href={href(to)} onClick={(event) => { follow(event, { workspace, project: project.id, tab: "epics", item: epic.id }); }}>{epic.title}</a>
                <p className="epic-sub">
                  <span className="epic-key">{epic.key}</span>
                  {status && status.name !== categoryLabel[status.category] && <span>{status.name}</span>}
                  <EpicDue epic={epic} status={status} />
                </p>
              </div>
              <EpicMeasure issue={epic} />
            </li>;
          })}</ul>
        </details>)}
      </>}
    </section>
    {creating && <CreateIssue project={project} type="epic" onClose={() => { setCreating(false); }} />}
  </>;
}

/**
 * One epic, in the Epics page's column and terms (P10-006): its key, status, due date and progress, then its direct child
 * issues as the shared rows in a bordered group per status category (ADR 0084).
 */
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
  const [creating, setCreating] = useState(false);
  const status = item && workflowStatus(types, item);
  const list = { workspace, project: project.id, tab: "epics" as const };
  const board = { workspace, project: project.id, epic: id };
  const canCreate = item && project.capabilities.mutateIssues;
  // The rows are the header's siblings, as on the Issues page, so they share its column and bordered groups (lists.css).
  return <section aria-labelledby={item ? "epic-key epic-title" : "tab-epics"} className="plan-page epics-page">
    <ProjectHeader project={project} current="epics"
      actions={canCreate && <button type="button" className="head-primary" onClick={() => { setCreating(true); }}>New sub-issue</button>} />
    {project.archivedAt && <ReadOnlyNote project={project} />}
    <p className="epic-back"><a href={href(list)} onClick={(event) => { follow(event, list); }}><NavIcon name="expand" />All epics</a></p>
    {epic.error && <Alert>{message(epic.error)}</Alert>}
    {epic.isPending && <PageLoading>Loading epic…</PageLoading>}
    {epic.data && !item && <Alert>This epic is not available.</Alert>}
    {item && <div className="epic-head">
      <div className="epic-main">
        <h2 id="epic-title">{item.title}</h2>
        <div className="epic-sub">
          <span id="epic-key" className="epic-key">{item.key}</span>
          <IssueStatus types={types} issue={item} />
          <EpicDue epic={item} status={status} />
          <span className="epic-links"><a href={href({ ...route, issue: item.key })} onClick={(event) => { follow(event, { ...route, issue: item.key }); }}>Open {item.key}</a>
            <a href={href(board)} onClick={(event) => { follow(event, board); }}>Show on the board</a></span>
        </div>
      </div>
      <EpicMeasure issue={item} />
    </div>}
    {item && children.error && <Alert>{message(children.error)}</Alert>}
    {item && children.isPending && <Loading>Loading sub-issues…</Loading>}
    {item && children.data && children.data.length === 0 && <p className="muted">This epic has no sub-issues yet.</p>}
    {item && children.data && children.data.length > 0 && <IssueRows issues={children.data} grouping="status" categories />}
    {creating && canCreate && <CreateIssue project={project} parent={item} onClose={() => { setCreating(false); }} />}
  </section>;
}
