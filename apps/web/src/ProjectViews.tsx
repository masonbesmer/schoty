import { useQuery } from "@tanstack/react-query";
import { api, data, message, pages } from "./api.ts";
import { Alert } from "./forms.tsx";
import { Board } from "./Board.tsx";
import { DateText, IssueStatus } from "./Badges.tsx";
import { NavIcon, StatusIcon } from "@schoty/design-tokens";
import { CreatedNotice, ProjectTabs, modeFilter } from "./IssueList.tsx";
import { combine } from "./filters.ts";
import { IssueRows } from "./IssueRows.tsx";
import { projectOfView, workflowStatus, useEpics, useKey, useProjectTypes, useScope, useViews, type Issue, type Project } from "./issues.ts";
import { href, useRoute, follow } from "./route.ts";
import { tip } from "./tooltip.ts";
import { Loading } from "./loading.tsx";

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

/** The Epics tab: the project's epics with their progress (ADR 0083). */
export function Epics({ project }: { project: Project }) {
  const { workspace } = useScope();
  const route = useRoute();
  const types = useProjectTypes(project.id).data;
  const epics = useEpics(project.id);
  return <>
    <ProjectTabs project={project} current="epics" />
    <section aria-labelledby="tab-epics">
      {epics.error && <Alert>{message(epics.error)}</Alert>}
      {epics.isPending && <Loading>Loading epics…</Loading>}
      {epics.data && epics.data.length === 0 && <p className="muted">This project has no epics yet. Create an issue of type Epic to start one.</p>}
      {/* Rows (ADR 0091, BRD-14): epic icon, key, title, status as icon and text, one progress bar with "done/total", then the date. */}
      {epics.data && epics.data.length > 0 && <ul className="epic-rows">{epics.data.map((epic) => {
        const status = workflowStatus(types, epic);
        const { done = 0, total = 0 } = epic.childCounts ?? {};
        const to = { ...route, tab: "epics" as const, item: epic.id, epic: undefined };
        return <li key={epic.id} className="epic-row" data-issue={epic.id}>
          <span className="epic-icon"><NavIcon name="epics" /></span>
          <span className="epic-key">{epic.key}</span>
          <a className="epic-title" href={href(to)} onClick={(event) => { follow(event, { workspace, project: project.id, tab: "epics", item: epic.id }); }}>{epic.title}</a>
          <span className="epic-status" {...tip(status?.name ?? epic.status)}>
            {status && <span className={`row-status status-${status.category}`}><StatusIcon category={status.category} /></span>}
            <span className="epic-status-name">{status?.name ?? epic.status}</span>
          </span>
          {total > 0
            ? <span className="epic-progress" title={`${String(done)} of ${String(total)} child issues done`}>
              <span className="epic-bar" aria-hidden="true"><span style={{ inlineSize: `${String(Math.round(done / total * 100))}%` }} /></span>{`${String(done)}/${String(total)}`}
            </span>
            : <span className="epic-progress-none">No child issues</span>}
          <span className="epic-date">{epic.dueDate && <DateText value={epic.dueDate} />}</span>
        </li>;
      })}</ul>}
    </section>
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
