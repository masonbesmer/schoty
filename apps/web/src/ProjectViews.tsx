import { useQuery } from "@tanstack/react-query";
import { api, data, message, pages } from "./api.ts";
import { Alert } from "./forms.tsx";
import { Board } from "./Board.tsx";
import { DateText, IssueStatus } from "./Badges.tsx";
import { NavIcon } from "@schoty/design-tokens";
import { ProjectTabs } from "./IssueList.tsx";
import { IssueRows, StatusMark } from "./IssueRows.tsx";
import { projectOfView, workflowStatus, useEpics, useKey, useProjectTypes, useScope, useViews, type Issue, type Project } from "./issues.ts";
import { href, navigate, useRoute } from "./route.ts";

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
  if (main) return <Board key={main.id} view={main} labelledBy="tab-board" project={project.id} />;
  return <>
    <ProjectTabs project={project} current="board" />
    {views.error && <Alert>{message(views.error)}</Alert>}
    {!views.data ? !views.error && <p role="status">Loading board…</p> : <p className="muted">This project has no board.</p>}
  </>;
}

/** Huly's sub-issue progress ring: a circle filled clockwise by the share of done children. Decoration only. */
function Ring({ done, total }: { done: number; total: number }) {
  const length = 2 * Math.PI * 5.5;
  return <svg className="icon" width="16" height="16" viewBox="0 0 16 16" aria-hidden="true" focusable="false">
    <circle cx="8" cy="8" r="5.5" fill="none" stroke="currentColor" strokeOpacity=".3" strokeWidth="2" />
    {total > 0 && done > 0 && <circle cx="8" cy="8" r="5.5" fill="none" stroke="currentColor" strokeWidth="2" strokeDasharray={`${String(length * done / total)} ${String(length)}`} transform="rotate(-90 8 8)" />}
  </svg>;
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
      {epics.isPending && <p role="status">Loading epics…</p>}
      {epics.data && epics.data.length === 0 && <p className="muted">This project has no epics yet. Create an issue of type Epic to start one.</p>}
      {/* Huly-style rows (ADR 0091): epic icon, key, status icon, title, then a progress ring with "done/total", a bar and the date. */}
      {epics.data && epics.data.length > 0 && <ul className="epic-rows">{epics.data.map((epic) => {
        const status = workflowStatus(types, epic);
        const { done = 0, total = 0 } = epic.childCounts ?? {};
        const to = { ...route, tab: "epics" as const, item: epic.id, epic: undefined };
        return <li key={epic.id} className="epic-row" data-issue={epic.id}>
          <span className="epic-icon"><NavIcon name="epics" /></span>
          <span className="epic-key">{epic.key}</span>
          {status && <StatusMark status={status} />}
          <a className="epic-title" href={href(to)} onClick={(event) => { event.preventDefault(); navigate({ workspace, project: project.id, tab: "epics", item: epic.id }); }}>{epic.title}</a>
          <span className="epic-progress" title={total ? `${String(done)} of ${String(total)} child issues done` : "No child issues"}>
            <Ring done={done} total={total} />{total ? `${String(done)}/${String(total)}` : "0"}
          </span>
          <span className="epic-bar" aria-hidden="true"><span style={{ inlineSize: `${String(total ? Math.round(done / total * 100) : 0)}%` }} /></span>
          <span className="epic-status">{status?.name ?? epic.status}</span>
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
      <li><a href={href({ workspace, project: project.id, tab: "epics" })} onClick={(event) => { event.preventDefault(); navigate({ workspace, project: project.id, tab: "epics" }); }}>Epics</a></li>
      <li aria-current="page">{item?.key ?? "Epic"}</li>
    </ol></nav>
    {epic.error && <Alert>{message(epic.error)}</Alert>}
    {epic.data && !item && <Alert>This epic is not available.</Alert>}
    {item && <section aria-labelledby="epic-title">
      <div className="section-head">
        <h2 id="epic-title"><code>{item.key}</code> {item.title}</h2>
        <IssueStatus types={types} issue={item} />
        <Progress issue={item} />
        <span className="epic-links"><a href={href({ ...route, issue: item.key })} onClick={(event) => { event.preventDefault(); navigate({ ...route, issue: item.key }); }}>Open {item.key}</a>
        <a href={href({ workspace, project: project.id, epic: item.id })} onClick={(event) => { event.preventDefault(); navigate({ workspace, project: project.id, epic: item.id }); }}>Show on the board</a></span>
      </div>
      {children.error && <Alert>{message(children.error)}</Alert>}
      {children.isPending && <p role="status">Loading child issues…</p>}
      {children.data && children.data.length === 0 && <p className="muted">This epic has no child issues yet.</p>}
      {children.data && children.data.length > 0 && <IssueRows issues={children.data} grouping="status" categories />}
    </section>}
  </>;
}
