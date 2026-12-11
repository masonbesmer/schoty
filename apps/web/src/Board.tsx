import type { components } from "@schoty/sdk";
import { flushSync } from "react-dom";
import { useInfiniteQuery, useQuery, useQueryClient, type InfiniteData } from "@tanstack/react-query";
import { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties, type DragEvent, type KeyboardEvent } from "react";
import { Dialog } from "./Dialog.tsx";
import { APIError, api, data, message, problemCode, requestKey, versionTag } from "./api.ts";
import { Alert, Checklist, useAction, val } from "./forms.tsx";
import { blockedMessage } from "./rules.ts";
import { BoardSettings, ViewSharing, backgroundImageURL } from "./BoardSettings.tsx";
import { CreateIssue } from "./CreateIssue.tsx";
import { ViewMenu } from "./ViewList.tsx";
import { ViewOptions } from "./Popover.tsx";
import { priorityLabel, useKey, useLabelsOf, usePeople, useProjectTypes, useRefresh, useScope, useTypesOf, workflowStatus, type Issue, type SavedView } from "./issues.ts";
import { Avatars, BlockedBadge, DateText, LabelChips, StatusLozenge, TypeLabel } from "./Badges.tsx";
import { PriorityIcon } from "@schoty/design-tokens";
import { StatusMark } from "./IssueRows.tsx";
import { href, navigate, useRoute } from "./route.ts";
import { useIssueMenu } from "./IssueMenu.tsx";
import { FilterBar, SaveToView, useURLFilter, useViewProjects } from "./FilterBar.tsx";
import { combine, withFilter, type IssueFilter } from "./filters.ts";
import { cardFieldsOf, parseSort, sortLabel, sorts, type CardField, type IssueSort } from "./display.ts";

type Columns = components["schemas"]["BoardColumns"];
type Column = components["schemas"]["BoardColumn"];
type Transition = components["schemas"]["AvailableTransition"];
type Move = { issue: Issue; column: string; previousId?: string | undefined; nextId?: string | undefined };
type Pending = Move & { transitions?: Transition[] | undefined; warning?: boolean | undefined; transitionId?: string | undefined };
type CardPage = components["schemas"]["BoardCardPage"];
type IssuePage = components["schemas"]["IssueQueryPage"];

const UNMAPPED = "unmapped";
/** One empty list for every empty column, so a column's effect sees the same array between renders. */
const NONE: Issue[] = [];

function useCards(view: string, column: string) {
  const { workspace } = useScope();
  const key = useKey();
  return useInfiniteQuery({
    queryKey: key("board", view, "cards", column),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (page: CardPage) => page.nextCursor,
    queryFn: async ({ pageParam, signal }): Promise<CardPage> => data(await api.GET("/workspaces/{workspace}/views/{view}/cards", {
      params: { path: { workspace, view }, query: { limit: 100, ...(column !== UNMAPPED && { column }), ...(pageParam && { cursor: pageParam }) } },
      signal,
    })),
  });
}

/** Keeps the loaded card order of every column so keyboard moves can name neighbors. */
type Order = Record<string, Issue[]>;

/**
 * A card (ADR 0084): key and parent key on top, the title, then only the set properties as small chips, and counts and
 * actions in the foot. Its column names the status, so the status shows as an icon only when it differs from the
 * column's name; the card's label still reads key, title and status.
 */
function Card({ issue, column, name, columns, order, manual, fields, onMove }: {
  issue: Issue; column: string; name: string; columns: Column[]; order: Order; manual: boolean; fields: CardField[]; onMove: (move: Move) => void;
}) {
  const { workspace, user } = useScope();
  const route = useRoute();
  const types = useProjectTypes(issue.projectId).data;
  const people = usePeople([issue.projectId]);
  const labels = useLabelsOf([issue.projectId])[0]?.data;
  const show = (field: CardField) => fields.includes(field);
  const menu = useIssueMenu(issue);
  const [choosing, setChoosing] = useState(false);
  const siblings = order[column] ?? [];
  const index = siblings.findIndex((item) => item.id === issue.id);
  const columnIndex = columns.findIndex((item) => item.id === column);
  const status = workflowStatus(types, issue);
  const statusName = status?.name ?? issue.status;
  const parent = issue.parentId && Object.values(order).flat().find((item) => item.id === issue.parentId)?.key;
  const priority = priorityLabel[issue.priority] ?? issue.priority;
  const children = issue.childCounts;

  function keyboard(event: KeyboardEvent) {
    if (!event.altKey || column === UNMAPPED) return;
    if (event.key === "ArrowUp" && manual && index > 0) {
      onMove({ issue, column, nextId: siblings[index - 1]?.id, previousId: siblings[index - 2]?.id });
    } else if (event.key === "ArrowDown" && manual && index >= 0 && index < siblings.length - 1) {
      onMove({ issue, column, previousId: siblings[index + 1]?.id, nextId: siblings[index + 2]?.id });
    } else if ((event.key === "ArrowLeft" || event.key === "ArrowRight") && columnIndex >= 0) {
      const target = columns[columnIndex + (event.key === "ArrowLeft" ? -1 : 1)];
      if (target) onMove({ issue, column: target.id });
    } else return;
    event.preventDefault();
  }

  return <li className="card" draggable onDragStart={(event) => {
    // The portalled menu and dialogs bubble here through React; only the card itself drags.
    if (!event.currentTarget.contains(event.target as Node)) return;
    event.dataTransfer.setData("text/plain", issue.id);
    event.dataTransfer.effectAllowed = "move";
  }} data-issue={issue.id} aria-label={`${issue.key} ${issue.title}, ${statusName}`} {...menu.contextProps}>
    <a href={href({ workspace, issue: issue.key })} onKeyDown={keyboard} aria-keyshortcuts="Alt+ArrowLeft Alt+ArrowRight Alt+ArrowUp Alt+ArrowDown"
      aria-describedby="board-help" onClick={(event) => { event.preventDefault(); navigate({ ...route, issue: issue.key }); }}>
      <span className="card-key">{issue.key}</span>
      <span className="card-title">{issue.title}</span>
      {parent && <span className="card-parent" title="Parent issue"><span className="visually-hidden">Parent: </span>{parent}</span>}
    </a>
    <span className="card-meta">
      {show("status") && status && status.name !== name && <StatusMark status={status} />}
      {show("type") && issue.type !== "task" && <TypeLabel types={types} type={issue.type} iconOnly />}
      {show("priority") && issue.priority !== "none" && <span className={`card-priority priority-${issue.priority}`} title={`Priority: ${priority}`}>
        <PriorityIcon priority={issue.priority} /><span className="visually-hidden">Priority: {priority}</span></span>}
      {show("blocked") && issue.blocked && <BlockedBadge />}
      {show("labels") && <LabelChips limit={3} names={issue.labelIds.map((id) => labels?.find((item) => item.id === id)?.name ?? "Label")} />}
      {show("dates") && issue.startDate && <span className="card-date"><DateText prefix="Start " value={issue.startDate} /></span>}
      {show("dates") && issue.dueDate && <span className="card-date"><DateText prefix="Due " value={issue.dueDate} /></span>}
      {show("assignees") && <Avatars names={issue.assigneeIds.map((id) => people.get(id) ?? (id === user ? "You" : `Person ${id.slice(-4)}`))} />}
    </span>
    <span className="card-foot">
      <Checklist checklist={issue.checklist} />
      {children && children.total > 0 && <span title="Child issues done">{children.done}/{children.total}<span className="visually-hidden"> child issues done</span></span>}
    </span>
    <span className="card-actions">
      {column !== UNMAPPED && <button type="button" className="quiet card-move" aria-label={`Move ${issue.key}`} onClick={() => { setChoosing(true); }}>Move…</button>}
      {menu.trigger}
    </span>
    {menu.element}
    {choosing && <MoveDialog issue={issue} from={column} columns={columns} order={order} manual={manual}
      onClose={() => { setChoosing(false); }} onMove={(move) => { setChoosing(false); onMove(move); }} />}
  </li>;
}

/** Accessible alternative to dragging: choose a column and a position. */
function MoveDialog({ issue, from, columns, order, manual, onClose, onMove }: {
  issue: Issue; from: string; columns: Column[]; order: Order; manual: boolean; onClose: () => void; onMove: (move: Move) => void;
}) {
  const [column, setColumn] = useState(from);
  const others = (order[column] ?? []).filter((item) => item.id !== issue.id);
  const [position, setPosition] = useState("end");
  return <Dialog title={`Move ${issue.key}`} onClose={onClose}>
    <form onSubmit={(event) => {
      event.preventDefault();
      if (position === "end") { onMove({ issue, column, previousId: others.at(-1)?.id }); return; }
      const at = Number(position);
      onMove({ issue, column, previousId: others[at - 1]?.id, nextId: others[at]?.id });
    }}>
      <fieldset>
        <label className="field"><span>Column</span>
          <select value={column} onChange={(event) => { setColumn(event.target.value); setPosition("end"); }}>
            {columns.map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}
          </select>
        </label>
        {manual && <label className="field"><span>Position</span>
          <select value={position} onChange={(event) => { setPosition(event.target.value); }}>
            {others.map((item, at) => <option key={item.id} value={String(at)}>Before {item.key}</option>)}
            <option value="end">At the end</option>
          </select>
        </label>}
        <button type="submit">Move card</button>
      </fieldset>
    </form>
  </Dialog>;
}

/** The status a column's header shows: the one category and colour all its mapped statuses share, if they do. */
function useColumnStatus(mappings: Column["mappings"]) {
  const projects = [...new Set(mappings.map((item) => item.projectId))];
  const types = useTypesOf(projects);
  const statuses = mappings.map((item) => workflowStatus(types[projects.indexOf(item.projectId)]?.data, item));
  const [first] = statuses;
  return first && statuses.every((item) => item?.category === first.category && item.color === first.color) ? first : undefined;
}

/** A column's cards: one column's own pages, or its share of a filtered board. */
type Cards = { items: Issue[]; total: number | undefined; error: unknown; more?: (() => void) | undefined };

type ColumnProps = { column: string; columns: Column[]; name: string; order: Order; manual: boolean; fields: CardField[];
  onLoaded: (column: string, items: Issue[]) => void; onMove: (move: Move) => void };

function LiveColumn({ view, ...props }: ColumnProps & { view: string }) {
  const cards = useCards(view, props.column);
  const items = useMemo(() => cards.data?.pages.flatMap((page) => page.items) ?? [], [cards.data]);
  return <BoardColumn {...props} cards={{ items, total: cards.data?.pages[0]?.total, error: cards.error,
    more: cards.hasNextPage ? () => void cards.fetchNextPage() : undefined }} />;
}

function BoardColumn({ column, columns, name, order, manual, fields, onLoaded, onMove, cards }: ColumnProps & { cards: Cards }) {
  const { items, total } = cards;
  useEffect(() => { onLoaded(column, items); }, [column, items, onLoaded]);
  const [over, setOver] = useState(false);
  const droppable = column !== UNMAPPED;
  const status = useColumnStatus(columns.find((item) => item.id === column)?.mappings ?? []);

  function drop(event: DragEvent) {
    event.preventDefault();
    setOver(false);
    const id = event.dataTransfer.getData("text/plain");
    const issue = Object.values(order).flat().find((item) => item.id === id);
    if (!issue) return;
    const target = (event.target as HTMLElement).closest<HTMLElement>("[data-issue]")?.dataset.issue;
    const others = items.filter((item) => item.id !== issue.id);
    const at = target ? others.findIndex((item) => item.id === target) : -1;
    const move: Move = { issue, column };
    if (manual && at >= 0) {
      move.nextId = others[at]?.id;
      move.previousId = others[at - 1]?.id;
    } else if (manual) move.previousId = others.at(-1)?.id;
    onMove(move);
  }

  return <section className={`column${over ? " drop" : ""}${column === UNMAPPED ? " unmapped" : ""}`} aria-labelledby={`col-${column}`}
    onDragOver={(event) => { if (droppable) { event.preventDefault(); setOver(true); } }}
    onDragLeave={() => { setOver(false); }} onDrop={drop}>
    <h3 id={`col-${column}`}>{status ? <StatusLozenge status={status}>{name}</StatusLozenge> : name} <span className="count" aria-label={`${String(total ?? 0)} cards`}>{total ?? "…"}</span></h3>
    {column === UNMAPPED && <p className="instruction">These issues match the view but their status has no column.</p>}
    {cards.error ? <Alert>{message(cards.error)}</Alert> : null}
    <ol className="cards">{items.map((issue) => <Card key={issue.id} issue={issue} column={column} name={name} columns={columns} order={order}
      manual={manual} fields={fields} onMove={onMove} />)}</ol>
    {cards.more && <button className="secondary" onClick={cards.more}>Load more</button>}
  </section>;
}

/**
 * A board with URL filter chips (docs/26, V12-2) or a URL sort (V12-3): the cards are one issues/query call
 * with the view's filter and the chips, placed in columns by the same (project, type, status) mappings the
 * server uses. The order is the URL sort or else the view's, so manual reordering is off meanwhile.
 */
function useFilteredCards(view: SavedView, filter: IssueFilter | undefined, sort: IssueSort | undefined) {
  const { workspace } = useScope();
  const key = useKey();
  const query = view.query ?? {};
  return useInfiniteQuery({
    queryKey: key("board", view.id, "filtered", view.version, filter, sort),
    enabled: Boolean((filter || sort) && view.query),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (page: IssuePage) => page.nextCursor,
    queryFn: async ({ pageParam, signal }): Promise<IssuePage> => data(await api.POST("/workspaces/{workspace}/issues/query", {
      params: { path: { workspace }, query: { limit: 100, ...(pageParam && { cursor: pageParam }) } }, signal,
      body: { ...withFilter(query, combine(query.filter, filter)), ...(sort && { sort }) },
    })),
  });
}

function FilteredColumns({ board, results, ...props }: Omit<ColumnProps, "column" | "columns" | "name" | "manual"> & {
  board: Columns; results: ReturnType<typeof useFilteredCards>;
}) {
  const buckets = useMemo(() => {
    const columnOf = new Map(board.columns.flatMap((column) => column.mappings.map((m) => [`${m.projectId}:${m.type}:${m.status}`, column.id] as const)));
    const result = new Map<string, Issue[]>();
    for (const issue of results.data?.pages.flatMap((page) => page.items) ?? []) {
      const id = columnOf.get(`${issue.projectId}:${issue.type}:${issue.status}`) ?? UNMAPPED;
      result.set(id, [...result.get(id) ?? [], issue]);
    }
    return result;
  }, [board.columns, results.data]);
  const cards = (id: string): Cards => {
    const list = buckets.get(id) ?? NONE;
    return { items: list, total: results.data ? list.length : undefined, error: results.error };
  };
  return <>
    {board.columns.map((column) => <BoardColumn key={column.id} {...props} column={column.id} columns={board.columns} name={column.name}
      manual={false} cards={cards(column.id)} />)}
    {buckets.has(UNMAPPED) && <BoardColumn {...props} column={UNMAPPED} columns={board.columns} name="Unmapped" manual={false} cards={cards(UNMAPPED)} />}
  </>;
}

/** Asks which transition to take, or whether to move an issue with open blockers (board and backlog moves). */
export function TransitionChoice<T extends { issue: Issue; transitions?: Transition[] | undefined; warning?: boolean | undefined; transitionId?: string | undefined }>(
  { pending, target = "this column", onChoose, onClose }: { pending: T; target?: string; onChoose: (next: T) => void; onClose: () => void }) {
  if (pending.warning) {
    return <Dialog title="Open blockers" onClose={onClose}>
      <p>{pending.issue.key} has open blockers. Move it anyway?</p>
      <div className="actions">
        <button onClick={() => { onChoose({ ...pending, warning: false }); }}>Move anyway</button>
        <button className="secondary" onClick={onClose}>Cancel</button>
      </div>
    </Dialog>;
  }
  return <Dialog title="Choose a transition" onClose={onClose}>
    <p>More than one transition leads to {target} for {pending.issue.key}.</p>
    <div className="actions">{(pending.transitions ?? []).map((item) =>
      <button key={item.id} onClick={() => { onChoose({ ...pending, transitions: undefined, transitionId: item.id }); }}>{item.name}</button>)}
      <button className="secondary" onClick={onClose}>Cancel</button>
    </div>
  </Dialog>;
}

/**
 * A board. On a project's Board page the tab names it (`labelledBy`), its "…" menu offers New project board (`newBoard`)
 * and its filter bar the project's Epic chip (`epics`, ADR 0084).
 */
export function Board({ view, labelledBy, newBoard, epics }: {
  view: SavedView; labelledBy?: string | undefined; newBoard?: string | undefined; epics?: string | undefined;
}) {
  const { workspace } = useScope();
  const key = useKey();
  const refresh = useRefresh();
  const columns = useQuery({
    queryKey: key("board", view.id, "columns"),
    queryFn: async ({ signal }) => data(await api.GET("/workspaces/{workspace}/views/{view}/columns", { params: { path: { workspace, view: view.id } }, signal })),
  });
  const [order, setOrder] = useState<Order>({});
  const client = useQueryClient();
  const [pending, setPending] = useState<Pending>();
  const [announcement, setAnnouncement] = useState("");
  const [editing, setEditing] = useState<"columns" | "view" | "board" | "issue">();
  // A dialog opened from the "…" menu or New issue gives focus back to that button when it closes.
  const opener = useRef<HTMLElement | null>(null);
  const edit = (what: typeof editing) => { opener.current = document.activeElement instanceof HTMLElement ? document.activeElement : null; setEditing(what); };
  const closeEdit = () => { flushSync(() => { setEditing(undefined); }); if (opener.current?.isConnected) opener.current.focus(); };
  const action = useAction();
  const acknowledged = useRef(false);
  const loaded = useCallback((id: string, items: Issue[]) => { setOrder((current) => ({ ...current, [id]: items })); }, []);
  const { chips, filter, setChips } = useURLFilter(Boolean(epics));
  const route = useRoute();
  const sortKey = parseSort(route.sort);
  const sort = sortKey && sorts[sortKey];
  const queried = Boolean((filter || sort) && view.query);
  const projects = useViewProjects(view);
  const filtered = useFilteredCards(view, filter, sort);
  const shown = filtered.data?.pages.reduce((sum, page) => sum + page.items.length, 0) ?? 0;
  const fields = cardFieldsOf(view.display);

  function move(next: Pending) {
    const list = columns.data?.columns ?? [];
    const target = list.find((item) => item.id === next.column)?.name ?? "column";
    const from = Object.entries(order).find(([, items]) => items.some((item) => item.id === next.issue.id))?.[0];
    void action.run(async () => {
      try {
        const headers = { "If-Match": versionTag(next.issue.version), "Idempotency-Key": requestKey() };
        const anchors = { ...(next.previousId && { previousId: next.previousId }), ...(next.nextId && { nextId: next.nextId }) };
        if (from === next.column) {
          data(await api.POST("/workspaces/{workspace}/views/{view}/reorder", {
            params: { path: { workspace, view: view.id }, header: headers }, body: { issueId: next.issue.id, ...anchors },
          }));
        } else {
          data(await api.POST("/workspaces/{workspace}/views/{view}/move-card", {
            params: { path: { workspace, view: view.id }, header: headers },
            body: { issueId: next.issue.id, columnId: next.column, ...anchors, ...(next.transitionId && { transitionId: next.transitionId }),
              ...(acknowledged.current && { acknowledgedWarnings: ["blocked"] }) },
          }));
        }
        setPending(undefined);
        acknowledged.current = false;
        setAnnouncement(`Moved ${next.issue.key} to ${target}.`);
        // Columns refetch independently; drop the card from its old column now so it
        // never shows twice (and keyboard moves never act on the stale copy).
        if (from && from !== next.column) {
          client.setQueryData<InfiniteData<CardPage>>(key("board", view.id, "cards", from), (old) => old && {
            ...old, pages: old.pages.map((page) => ({ ...page, items: page.items.filter((item) => item.id !== next.issue.id) })),
          });
          setOrder((current) => ({ ...current, [from]: (current[from] ?? []).filter((item) => item.id !== next.issue.id) }));
        }
      } catch (error) {
        const code = problemCode(error);
        if (code === "transition_choice_required" && error instanceof APIError) {
          setPending({ ...next, transitions: error.problem?.transitions ?? [] });
          return;
        }
        if (code === "transition_warning") { setPending({ ...next, warning: true }); return; }
        setPending(undefined);
        acknowledged.current = false;
        const blocked = blockedMessage(error);
        if (blocked) throw new Error(blocked, { cause: error });
        if (code === "stale_board" || code === "stale_version" || code === "invalid_page") {
          throw new Error("The board changed while you were moving the card. It has been refreshed; try again.", { cause: error });
        }
        throw error;
      } finally {
        await refresh();
      }
    });
  }

  const board = columns.data;
  const firstProject = view.scope === "project" ? view.scopeId : undefined;
  const projectForAdd = useScope().projects.find((item) => item.id === firstProject);
  const note = board && !board.manualRank ? "Sorted view: manual ordering is off." : board?.manualRank && queried
    ? filter && sort ? "Filtered and sorted: clear the filters and choose Board order to reorder cards." : filter ? "Filtered: clear the filters to reorder cards." : "Sorted: choose Board order to reorder cards."
    : undefined;
  return <section aria-labelledby={labelledBy ?? "board-title"} className="board-wrap">
    {!labelledBy && <h2 id="board-title">{view.name}</h2>}
    <p id="board-help" className="visually-hidden">Press Alt with an arrow key to move the focused card between columns or within a column.</p>
    <p role="status" aria-live="polite" className="visually-hidden">{announcement}</p>
    <div className="view-toolbar">
      <FilterBar chips={chips} onChange={setChips} base={view.query?.filter} projects={projects} epics={epics}
        unavailable={view.query ? undefined : "This board refers to things you can’t see, so it can’t be filtered."}>
        {/* The Epic chip is the `epic=` link, not part of the view's filter, so it is never saved into the view. */}
        <SaveToView view={view} chips={chips.filter((chip) => chip.field !== "epic")} />
      </FilterBar>
      <ViewOptions>
        <label className="field"><span>Sort</span>
          <select value={view.query ? sortKey ?? "" : ""} disabled={!view.query} onChange={(event) => { navigate({ ...route, sort: event.target.value || undefined }, true); }}>
            <option value="">Board order</option>
            {Object.entries(sortLabel).map(([value, name]) => <option key={value} value={value}>{name}</option>)}
          </select>
        </label>
      </ViewOptions>
      <ViewMenu view={view} editColumns={board?.canEdit} onEdit={edit} onNewBoard={newBoard ? () => { edit("board"); } : undefined} />
      {/* New issues start in the backlog, which a project's default board leaves out. */}
      {projectForAdd && !view.projectDefault && <button type="button" onClick={() => { edit("issue"); }}>New issue</button>}
    </div>
    {note && <p className="muted view-note">{note}</p>}
    <Alert>{action.error}</Alert>
    {columns.error && <Alert>{message(columns.error)}</Alert>}
    {columns.isPending && <p role="status">Loading board…</p>}
    {board && board.columns.length === 0 && <EmptyBoard view={view} columns={board} />}
    {board && board.columns.length > 0 && <div className="board" aria-busy={action.busy} data-background={view.display.background}
      data-image={view.display.backgroundImage ? "" : undefined}
      style={view.display.backgroundImage ? { "--board-image": `url("${backgroundImageURL(workspace, view)}")` } as CSSProperties : undefined}>
      {queried ? <FilteredColumns board={board} results={filtered} order={order} fields={fields} onMove={move} onLoaded={loaded} /> : <>
        {board.columns.map((column) => <LiveColumn key={column.id} view={view.id} column={column.id} columns={board.columns} name={column.name}
          order={order} manual={board.manualRank} fields={fields} onMove={move}
          onLoaded={loaded} />)}
        {board.unmappedCount > 0 && <LiveColumn view={view.id} column={UNMAPPED} columns={board.columns} name="Unmapped" order={order}
          manual={false} fields={fields} onMove={move}
          onLoaded={loaded} />}
      </>}
    </div>}
    {queried && filtered.data && <p className="muted">
      <span role="status">Showing {shown} of {filtered.data.pages[0]?.total ?? shown} matching issues.</span>{" "}
      {filtered.hasNextPage && <button className="secondary" disabled={filtered.isFetchingNextPage} onClick={() => void filtered.fetchNextPage()}>Load more</button>}
    </p>}
    {pending && (pending.transitions || pending.warning) && <TransitionChoice pending={pending} onClose={() => { setPending(undefined); }}
      onChoose={(next) => { if (pending.warning) acknowledged.current = true; move(next); }} />}
    {editing === "columns" && board && <BoardSettings view={view} board={board} onClose={closeEdit} />}
    {editing === "view" && <ViewSharing view={view} onClose={closeEdit} />}
    {editing === "board" && <NewBoard project={newBoard} onClose={closeEdit} />}
    {editing === "issue" && projectForAdd && <CreateIssue project={projectForAdd} onClose={closeEdit} />}
  </section>;
}

/** Builds one column per workflow status of a project, mapping every issue type that has the status. */
function EmptyBoard({ view, columns }: { view: SavedView; columns: Columns }) {
  const { workspace, projects } = useScope();
  const refresh = useRefresh();
  const [project, setProject] = useState(view.scope === "project" ? view.scopeId ?? "" : projects[0]?.id ?? "");
  const types = useProjectTypes(project || undefined);
  const action = useAction();
  if (!columns.canEdit) return <p>This board has no columns yet. Ask its owner to add them.</p>;
  return <form className="panel" onSubmit={(event) => {
    event.preventDefault();
    void action.run(async () => {
      const result: { name: string; mappings: components["schemas"]["BoardColumnMapping"][] }[] = [];
      for (const type of (types.data ?? []).filter((item) => item.active)) {
        for (const status of type.statuses ?? []) {
          let column = result.find((item) => item.name === status.name);
          if (!column) { column = { name: status.name, mappings: [] }; result.push(column); }
          column.mappings.push({ projectId: project, type: type.type.key, status: status.id, default: false });
        }
      }
      data(await api.PUT("/workspaces/{workspace}/views/{view}/columns", {
        params: { path: { workspace, view: view.id }, header: { "If-Match": versionTag(columns.viewVersion) } }, body: { columns: result },
      }));
      await refresh();
    });
  }}>
    <h3>Add columns</h3>
    <p>Create one column for each workflow status of a project.</p>
    <fieldset disabled={action.busy || !types.data}>
      <label className="field"><span>Project</span>
        <select value={project} onChange={(event) => { setProject(event.target.value); }}>
          {projects.map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}
        </select>
      </label>
      <Alert>{action.error}</Alert>
      <button type="submit">Add status columns</button>
    </fieldset>
  </form>;
}

export function NewBoard({ project: chosen, onClose }: { project?: string | undefined; onClose: () => void }) {
  const { workspace, projects } = useScope();
  const refresh = useRefresh();
  const action = useAction();
  return <Dialog title="New board" onClose={onClose}>
    <form onSubmit={(event) => {
      event.preventDefault();
      const fields = new FormData(event.currentTarget);
      void action.run(async () => {
        const project = val(fields, "project");
        const shared = fields.get("visibility") === "project";
        const view = data(await api.POST("/workspaces/{workspace}/views", {
          params: { path: { workspace }, header: { "Idempotency-Key": requestKey() } },
          body: { name: val(fields, "name").trim(), scope: shared ? "project" : "personal", ...(shared && { scopeId: project }),
            query: { filter: { kind: "project", id: project } } },
        }));
        await refresh();
        onClose();
        navigate({ workspace, view: view.id });
      });
    }}>
      <fieldset disabled={action.busy}>
        <label className="field"><span>Board name</span><input name="name" required maxLength={200} data-autofocus /></label>
        <label className="field"><span>Project</span><select name="project" defaultValue={chosen}>
          {projects.map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}
        </select></label>
        <label className="field"><span>Visible to</span><select name="visibility" defaultValue="personal">
          <option value="personal">Only me</option><option value="project">Everyone in the project</option>
        </select></label>
        <Alert>{action.error}</Alert>
        <button type="submit">Create board</button>
      </fieldset>
    </form>
  </Dialog>;
}
