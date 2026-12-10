import type { components } from "@schoty/sdk";
import { useInfiniteQuery, useQuery } from "@tanstack/react-query";
import { useState, type DragEvent, type KeyboardEvent } from "react";
import { APIError, api, data, message, pages, problemCode, requestKey, versionTag } from "./api.ts";
import { Alert, useAction } from "./forms.tsx";
import { blockedMessage } from "./rules.ts";
import { Board, NewBoard, TransitionChoice } from "./Board.tsx";
import { IssueStatus, PriorityLabel, TypeLabel } from "./Badges.tsx";
import { ProjectTabs, QuickCreate } from "./IssueList.tsx";
import { projectOfView, useKey, useProjectTypes, useRefresh, useScope, useViews, workflowStatus, type Issue, type Project } from "./issues.ts";
import { href, navigate, useRoute } from "./route.ts";
import type { IssueFilter } from "./filters.ts";

type Transition = components["schemas"]["AvailableTransition"];
type Pending = { issue: Issue; transitions?: Transition[] | undefined; warning?: boolean | undefined; transitionId?: string | undefined };
type IssuePage = components["schemas"]["IssueQueryPage"];
type Category = components["schemas"]["StatusCategory"];

/** A project's epics with their child counts (ADR 0083). */
function useEpics(project: string) {
  const { workspace } = useScope();
  const key = useKey();
  return useQuery({
    queryKey: key("epics", project),
    queryFn: async ({ signal }) => pages(async (cursor) => data(await api.POST("/workspaces/{workspace}/issues/query", {
      params: { path: { workspace }, query: { childCounts: true, limit: 100, ...(cursor && { cursor }) } },
      body: { filter: { kind: "and", children: [{ kind: "project", id: project }, { kind: "type", value: "epic" }] } }, signal,
    }))),
  });
}

/** The Epic filter of the Board and Backlog: one epic's descendants, kept in the URL. */
function EpicFilter({ project }: { project: string }) {
  const route = useRoute();
  const epics = useEpics(project);
  return <label className="switcher"><span>Epic</span>
    <select value={route.epic ?? ""} onChange={(event) => { navigate({ ...route, epic: event.target.value || undefined }, true); }}>
      <option value="">All epics</option>
      {epics.data?.map((epic) => <option key={epic.id} value={epic.id}>{epic.key} {epic.title}</option>)}
    </select>
  </label>;
}

/** Done child issues out of all, as a bar and as text. */
function Progress({ issue }: { issue: Issue }) {
  const { done = 0, total = 0 } = issue.childCounts ?? {};
  if (total === 0) return <span className="muted">No child issues</span>;
  return <span className="progress">
    <progress max={total} value={done} aria-label={`${issue.key} progress`} />
    <span>{done} of {total} done</span>
  </span>;
}

/** The Board tab: the project's default board with the Epic filter, then its other boards. */
export function ProjectBoard({ project }: { project: Project }) {
  const { workspace } = useScope();
  const route = useRoute();
  const views = useViews();
  const [creating, setCreating] = useState(false);
  const mine = views.data?.filter((view) => projectOfView(view) === project.id);
  const main = mine?.find((view) => view.projectDefault);
  const others = mine?.filter((view) => view !== main);
  const epic: IssueFilter | undefined = route.epic ? { kind: "epic", id: route.epic } : undefined;
  return <>
    <ProjectTabs project={project} current="board" />
    {views.error && <Alert>{message(views.error)}</Alert>}
    {!views.data ? !views.error && <p role="status">Loading board…</p> :
      main ? <Board key={main.id} view={main} extra={epic} tools={<EpicFilter project={project.id} />} /> : <p className="muted">This project has no board.</p>}
    <section aria-label="Boards">
      <h2>Other boards and views</h2>
      {others && (others.length === 0 ? <p className="muted">No other boards or views show this project.</p> :
        <ul className="records">{others.map((view) => <li key={view.id}>
          <a href={href({ workspace, view: view.id })} onClick={(event) => { event.preventDefault(); navigate({ workspace, view: view.id }); }}>{view.name}</a>
          <span className="muted"> · {view.display.layout === "list" ? "List" : "Board"} · {view.scope === "project" ? "Shared with the project" : "Only you"}</span>
        </li>)}</ul>)}
      <button className="secondary" onClick={() => { setCreating(true); }}>New project board</button>
      {creating && <NewBoard project={project.id} onClose={() => { setCreating(false); }} />}
    </section>
  </>;
}

/** The Backlog tab: backlog issues in rank order. Drag or Alt+Arrow reorders; Move to board plans an issue (ADR 0083). */
export function Backlog({ project }: { project: Project }) {
  const { workspace } = useScope();
  const key = useKey();
  const refresh = useRefresh();
  const route = useRoute();
  const types = useProjectTypes(project.id).data;
  const action = useAction();
  const [pending, setPending] = useState<Pending>();
  const [dragged, setDragged] = useState<string>();
  const [announcement, setAnnouncement] = useState("");
  const [acknowledged, setAcknowledged] = useState(false);
  const backlog = useInfiniteQuery({
    queryKey: key("backlog", project.id, route.epic ?? ""),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (page: IssuePage) => page.nextCursor,
    queryFn: async ({ pageParam, signal }): Promise<IssuePage> => data(await api.GET("/workspaces/{workspace}/projects/{project}/backlog", {
      params: { path: { workspace, project: project.id }, query: { limit: 100, ...(route.epic && { epic: route.epic }), ...(pageParam && { cursor: pageParam }) } }, signal,
    })),
  });
  const items = backlog.data?.pages.flatMap((page) => page.items) ?? [];
  const total = backlog.data?.pages[0]?.total ?? 0;
  const editable = project.capabilities.mutateIssues;
  // Neighbours are only adjacent in the whole backlog when nothing is filtered out.
  const ordering = editable && !route.epic;

  /** Puts the issue at index `to` of the loaded list. */
  function reorder(issue: Issue, to: number) {
    const rest = items.filter((item) => item.id !== issue.id);
    const previous = rest[to - 1];
    const next = rest[to];
    void action.run(async () => {
      try {
        data(await api.POST("/workspaces/{workspace}/projects/{project}/backlog/reorder", {
          params: { path: { workspace, project: project.id }, header: { "If-Match": versionTag(issue.version), "Idempotency-Key": requestKey() } },
          body: { issueId: issue.id, ...(previous && { previousId: previous.id }), ...(next && { nextId: next.id }) },
        }));
        setAnnouncement(`Moved ${issue.key} to position ${String(to + 1)} of ${String(items.length)}.`);
      } catch (error) {
        const code = problemCode(error);
        if (code === "stale_board" || code === "stale_version") {
          throw new Error("The backlog changed while you were moving the issue. It has been refreshed; try again.", { cause: error });
        }
        throw error;
      } finally {
        await refresh();
      }
    });
  }

  function moveToBoard(next: Pending, warned = acknowledged) {
    void action.run(async () => {
      try {
        data(await api.POST("/workspaces/{workspace}/projects/{project}/backlog/move-to-board", {
          params: { path: { workspace, project: project.id }, header: { "If-Match": versionTag(next.issue.version), "Idempotency-Key": requestKey() } },
          body: { issueId: next.issue.id, ...(next.transitionId && { transitionId: next.transitionId }), ...(warned && { acknowledgedWarnings: ["blocked"] }) },
        }));
        setPending(undefined);
        setAcknowledged(false);
        setAnnouncement(`Moved ${next.issue.key} to the board.`);
      } catch (error) {
        const code = problemCode(error);
        if (code === "transition_choice_required" && error instanceof APIError) {
          setPending({ ...next, transitions: error.problem?.transitions ?? [] });
          return;
        }
        if (code === "transition_warning") { setPending({ ...next, warning: true }); return; }
        setPending(undefined);
        setAcknowledged(false);
        const blocked = blockedMessage(error);
        if (blocked) throw new Error(blocked, { cause: error });
        if (code === "transition_unavailable") {
          throw new Error(`${next.issue.key} can’t move to the board: its workflow has no transition from its status to the board’s first To do column.`, { cause: error });
        }
        if (code === "board_column_missing") {
          throw new Error(`${next.issue.key} can’t move to the board: no board column takes a To do status of its type. Edit the board’s columns first.`, { cause: error });
        }
        throw error;
      } finally {
        await refresh();
      }
    });
  }

  const keyboard = (issue: Issue, index: number) => (event: KeyboardEvent) => {
    if (!event.altKey || (event.key !== "ArrowUp" && event.key !== "ArrowDown")) return;
    event.preventDefault();
    if (!ordering) return;
    const to = index + (event.key === "ArrowUp" ? -1 : 1);
    if (to < 0 || to >= items.length) return;
    reorder(issue, to);
  };
  const drop = (index: number) => (event: DragEvent) => {
    event.preventDefault();
    const issue = items.find((item) => item.id === dragged);
    setDragged(undefined);
    if (issue && items[index]?.id !== issue.id) reorder(issue, index);
  };

  return <>
    <ProjectTabs project={project} current="backlog" />
    <section aria-labelledby="backlog-title">
      <div className="section-head">
        <h2 id="backlog-title">Backlog</h2>
        {backlog.data && <span className="muted">{total} {total === 1 ? "issue" : "issues"}</span>}
        {editable && route.epic && <span className="muted">Filtered by epic: clear the filter to reorder.</span>}
      </div>
      <div className="board-tools"><EpicFilter project={project.id} /></div>
      {editable && <QuickCreate project={project} />}
      <p id="backlog-help" className="visually-hidden">Press Alt with the up or down arrow key to move the focused issue in the backlog.</p>
      <p role="status" aria-live="polite" className="visually-hidden">{announcement}</p>
      <Alert>{action.error}</Alert>
      {backlog.error && <Alert>{message(backlog.error)}</Alert>}
      {backlog.isPending && <p role="status">Loading backlog…</p>}
      {backlog.data && items.length === 0 && <p className="muted">The backlog is empty.</p>}
      {items.length > 0 && <ol className="backlog" aria-label="Backlog issues" aria-busy={action.busy}>{items.map((issue, index) =>
        <li key={issue.id} data-issue={issue.id} draggable={ordering} data-dragging={dragged === issue.id || undefined}
          onDragStart={(event) => { event.dataTransfer.effectAllowed = "move"; setDragged(issue.id); }}
          onDragEnd={() => { setDragged(undefined); }}
          onDragOver={(event) => { if (dragged) event.preventDefault(); }} onDrop={drop(index)}>
          <TypeLabel types={types} type={issue.type} iconOnly />
          <a href={href({ workspace, issue: issue.key })} onKeyDown={keyboard(issue, index)} aria-describedby={ordering ? "backlog-help" : undefined}
            aria-keyshortcuts={ordering ? "Alt+ArrowUp Alt+ArrowDown" : undefined}
            onClick={(event) => { event.preventDefault(); navigate({ ...route, issue: issue.key }); }}><code>{issue.key}</code> {issue.title}</a>
          <PriorityLabel priority={issue.priority} />
          <IssueStatus types={types} issue={issue} />
          {editable && <button className="secondary" disabled={action.busy} onClick={() => { moveToBoard({ issue }, false); }}>
            Move to board<span className="visually-hidden"> {issue.key}</span></button>}
        </li>)}</ol>}
      {backlog.hasNextPage && <button className="secondary" disabled={backlog.isFetchingNextPage} onClick={() => void backlog.fetchNextPage()}>Load more</button>}
    </section>
    {pending && (pending.transitions || pending.warning) && <TransitionChoice pending={pending} target="the board" onClose={() => { setPending(undefined); }}
      onChoose={(next) => { const warned = acknowledged || Boolean(pending.warning); setAcknowledged(warned); moveToBoard(next, warned); }} />}
  </>;
}

/** The Epics tab: the project's epics with their progress (ADR 0083). */
export function Epics({ project }: { project: Project }) {
  const { workspace } = useScope();
  const route = useRoute();
  const types = useProjectTypes(project.id).data;
  const epics = useEpics(project.id);
  return <>
    <ProjectTabs project={project} current="epics" />
    <section aria-labelledby="epics-title">
      <h2 id="epics-title">Epics</h2>
      {epics.error && <Alert>{message(epics.error)}</Alert>}
      {epics.isPending && <p role="status">Loading epics…</p>}
      {epics.data && epics.data.length === 0 && <p className="muted">This project has no epics yet. Create an issue of type Epic to start one.</p>}
      {epics.data && epics.data.length > 0 && <ul className="records epics">{epics.data.map((epic) => <li key={epic.id}>
        <a href={href({ ...route, tab: "epics", item: epic.id, epic: undefined })} onClick={(event) => { event.preventDefault(); navigate({ workspace, project: project.id, tab: "epics", item: epic.id }); }}>
          <code>{epic.key}</code> {epic.title}</a>
        <IssueStatus types={types} issue={epic} />
        <Progress issue={epic} />
      </li>)}</ul>}
    </section>
  </>;
}

const groups: { category: Category; label: string }[] = [
  { category: "backlog", label: "Backlog" }, { category: "todo", label: "To do" }, { category: "active", label: "In progress" },
  { category: "done", label: "Done" }, { category: "canceled", label: "Canceled" },
];

/** One epic: its progress and its direct child issues by status category. */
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
  const category = (issue: Issue) => workflowStatus(types, issue)?.category ?? "backlog";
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
        <a href={href({ ...route, issue: item.key })} onClick={(event) => { event.preventDefault(); navigate({ ...route, issue: item.key }); }}>Open {item.key}</a>
        <a href={href({ workspace, project: project.id, epic: item.id })} onClick={(event) => { event.preventDefault(); navigate({ workspace, project: project.id, epic: item.id }); }}>Show on the board</a>
      </div>
      {children.error && <Alert>{message(children.error)}</Alert>}
      {children.isPending && <p role="status">Loading child issues…</p>}
      {children.data && children.data.length === 0 && <p className="muted">This epic has no child issues yet.</p>}
      {children.data && groups.map(({ category: group, label }) => {
        const rows = children.data.filter((child) => category(child) === group);
        return rows.length > 0 && <section key={group} aria-labelledby={`epic-${group}`}>
          <h3 id={`epic-${group}`}>{label} <span className="muted">{rows.length}</span></h3>
          <ul className="records">{rows.map((child) => <li key={child.id} data-issue={child.id}>
            <TypeLabel types={types} type={child.type} iconOnly />{" "}
            <a href={href({ ...route, issue: child.key })} onClick={(event) => { event.preventDefault(); navigate({ ...route, issue: child.key }); }}><code>{child.key}</code> {child.title}</a>{" "}
            <IssueStatus types={types} issue={child} />
          </li>)}</ul>
        </section>;
      })}
    </section>}
  </>;
}
