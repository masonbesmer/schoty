import type { components } from "@schoty/sdk";
import { infiniteQueryOptions, notifyManager, useInfiniteQuery, useQuery, useQueryClient, type InfiniteData } from "@tanstack/react-query";
import { useCallback, useEffect, useEffectEvent, useId, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore, type ComponentProps, type CSSProperties, type DragEvent, type KeyboardEvent, type ReactNode, type RefObject } from "react";
import { flushSync } from "react-dom";
import { NavIcon } from "@schoty/design-tokens";
import { Dialog, DialogActions } from "./Dialog.tsx";
import { LoadMore } from "./LoadMore.tsx";
import { QuickCreate } from "./QuickCreate.tsx";
import { LimitMeter, Progress } from "./ux/Progress.tsx";
import { SearchSelect } from "./ux/SearchSelect.tsx";
import { flashChanged } from "./ux/changed.ts";
import { APIError, api, data, message, pages, problemCode, requestKey, versionTag } from "./api.ts";
import { announce } from "./announce.tsx";
import { Alert, Checklist, Form, FormError, useAction } from "./forms.tsx";
import { blockedMessage, unmetNote } from "./rules.ts";
import { recommendedStep, statusSteps, useTransitions } from "./Transitions.tsx";
import { BoardSettings, ViewSharing, backgroundImageURL } from "./BoardSettings.tsx";
import { CreateIssue } from "./CreateIssue.tsx";
import { ViewMenu } from "./ViewList.tsx";
import { CardProperties, HideClosed, ProjectHeader, ReadOnlyNote, ViewHead, ViewOptions, hiddenNote, type ViewChrome } from "./ProjectHeader.tsx";
import { CardAssignee, CardButtons } from "./CardButtons.tsx";
import { Dot } from "./PropertyChip.tsx";
import { SubIssuesIcon } from "./icons/board.tsx";
import { ExportHint, SaveAsView, copyColumns } from "./SaveView.tsx";
import { categoryRank, isLate, projectOfView, useAssignableOf, useDirectory, useKey, useLabelsOf, useMilestonesOf, usePeople, useProjectTypes, useRefresh, useScope, useTypesOf, useUnnamed, statusName as nameOfStatus, workflowStatus, type Issue, type Project, type SavedView, type WorkflowStatus } from "./issues.ts";
import { BlockedBadge, TypeLabel } from "./Badges.tsx";
import { StatusIcon } from "@schoty/design-tokens";
import { StatusMark } from "./IssueRows.tsx";
import { href, navigate, uncovered, useRoute, follow } from "./route.ts";
import { useLookups, useStands } from "./settled.ts";
import { Stays, useOnScreen, useStill } from "./keep.tsx";
import { useIssueMenu } from "./IssueMenu.tsx";
import { FilterBar, SaveToView, useURLFilter, useViewProjects } from "./FilterBar.tsx";
import { combine, withFilter, type IssueFilter } from "./filters.ts";
import { cardFieldsOf, parseSort, sortLabel, sorts, type CardField, type IssueSort, type SortKey } from "./display.ts";
import { cut, tip } from "./tooltip.ts";
import { ColumnStrip, type ColumnHead } from "./ColumnStrip.tsx";
import { doneColumn } from "./boardDone.ts";
import { drawAnswer, limitNote, withHeld, type Held } from "./boardMoves.ts";
import { focusAfter, focusNext, nextRow } from "./focus.ts";
import { useMedia } from "./swipe.ts";
import { EmptyState } from "./EmptyState.tsx";
import { LoadFailed, NamesMissing } from "./LoadFailed.tsx";
import { useScrollEdges } from "./Table.tsx";
import { Loading, SkeletonBoard, SkeletonCards } from "./loading.tsx";

type Columns = components["schemas"]["BoardColumns"];
type Column = components["schemas"]["BoardColumn"];
type Transition = components["schemas"]["AvailableTransition"];
/**
 * `focus` keeps keyboard focus on the card after it moves (keyboard and dialog moves, not a pointer drag). `leaves` is for a
 * move that sends the card away and stays with the lane (Move to Done): it only says so if the board then hides the card.
 */
type Move = { issue: Issue; column: string; previousId?: string | undefined; nextId?: string | undefined; focus?: boolean | undefined; leaves?: boolean | undefined };
/** The card being dragged and the column it comes from: a drag over a column cannot read which card it carries. */
type Drag = { id: string; from: string };
type Pending = Move & { transitions?: Transition[] | undefined; warning?: boolean | undefined; transitionId?: string | undefined;
  /** The name of the chosen transition, for the message when it is refused. */
  via?: string | undefined };
type CardPage = components["schemas"]["BoardCardPage"];
type IssuePage = components["schemas"]["IssueQueryPage"];

const UNMAPPED = "unmapped";
/** One empty list for every empty column, so a column's effect sees the same array between renders. */
const NONE: Issue[] = [];

function useCardsRead() {
  const { workspace } = useScope();
  const key = useKey();
  return (view: string, column: string) => infiniteQueryOptions({
    queryKey: key("board", view, "cards", column),
    // What `useLanes` read is not read once more by the columns it was read for (Y3-C8). A change makes it old at once.
    staleTime: 2_000,
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (page: CardPage) => page.nextCursor,
    queryFn: async ({ pageParam, signal }): Promise<CardPage> => data(await api.GET("/workspaces/{workspace}/views/{view}/cards", {
      params: { path: { workspace, view }, query: { limit: 100, ...(column !== UNMAPPED && { column }), ...(pageParam && { cursor: pageParam }) } },
      signal,
    })),
  });
}

/**
 * Whether the cards of every lane have been read, or could not be. Those that are `wanted` and not here are asked for together:
 * a board that shows something else meanwhile (a filter that was cleared) then takes them all in one frame. No column stands
 * there to ask for them, so one whose read was dropped (a move cancels it, a column that goes too) is asked for again here (Y3-C1).
 */
function useLanes(view: string, columns: string[], wanted: boolean): boolean {
  const client = useQueryClient();
  const read = useCardsRead();
  const lanes = () => columns.map((column) => {
    const state = client.getQueryState(read(view, column).queryKey);
    return state && state.status !== "pending" ? "here" : state?.fetchStatus === undefined || state.fetchStatus === "idle" ? "nobody asks" : "on its way";
  });
  const state = useSyncExternalStore((changed) => client.getQueryCache().subscribe(notifyManager.batchCalls(changed)), () => lanes().join());
  const ask = useEffectEvent(() => { lanes().forEach((lane, at) => { if (lane === "nobody asks") client.infiniteQuery(read(view, columns[at] ?? "")).catch(() => undefined); }); });
  useEffect(() => { if (wanted) ask(); }, [wanted, state]);
  return !state.includes("nobody") && !state.includes("way");
}

/** Keeps the loaded card order of every column so keyboard moves can name neighbors. */
type Order = Record<string, Issue[]>;

/**
 * A board card (ADR 0091): a head with the status icon, the key (the card's link), "› parent" and the
 * assignee avatar; the title; a row of property buttons that open popups; label chips; and a footer with the
 * checklist and, on hover or focus, the "…" menu (which holds Move…). The card's label reads key, title and status.
 */
function Card({ issue, column, columns, order, manual, fields, mark, saving, onDrag, onMove }: {
  issue: Issue; column: string; columns: Column[]; order: Order; manual: boolean; fields: CardField[]; onMove: (move: Move) => void;
  /** Its move is being sent: it waits where it was, marked, until the answer puts it in its new place (R04-9). */
  saving: boolean;
  /** While a card is dragged: this one is it, or the dragged card would land before or after this one. */
  mark: "dragging" | "drop-before" | "drop-after" | undefined; onDrag: (drag: Drag | undefined) => void;
}) {
  const { workspace, user, projects } = useScope();
  const route = useRoute();
  const types = useProjectTypes(issue.projectId).data;
  const people = usePeople([issue.projectId]);
  const nameless = useUnnamed(issue.projectId)("Person without access");
  const labels = useLabelsOf([issue.projectId])[0]?.data;
  const show = (field: CardField) => fields.includes(field);
  const [choosing, setChoosing] = useState(false);
  const editable = projects.find((item) => item.id === issue.projectId)?.capabilities.mutateIssues ?? false;
  // Read-only viewers get no move affordances: no drag, no Alt+arrows and no Move… (the server would refuse them).
  const movable = editable && column !== UNMAPPED;
  // Without a mouse to drag it, what a card is moved by stands at the head of its menu: done in one press, else Move… (R04-12).
  const touch = useMedia("(pointer: coarse), (max-width: 650px)");
  const done = movable && touch ? doneColumn(columns, types, issue) : undefined;
  const menu = useIssueMenu(issue, movable ? [
    ...(done ? [{ label: `Move to ${done.status.name}`, first: true, run: () => {
      const next = nextRow(self.current ?? undefined, "li", ".card-link");
      onMove({ issue, column: done.column, leaves: true });
      // The reader stays in the lane they are working through, on the card that comes up.
      focusAfter(next, `col-${column}`);
    } }] : []),
    { label: "Move…", first: touch, run: () => { setChoosing(true); } },
  ] : []);
  const self = useRef<HTMLLIElement>(null);
  // A card that changes under the reader (someone else's edit read live, or a value set from its buttons) is cued for a moment
  // (selective attention: change blindness); the first drawing never is.
  const seen = useRef(issue.version);
  useLayoutEffect(() => {
    if (seen.current === issue.version) return;
    seen.current = issue.version;
    flashChanged(self.current);
  }, [issue.version]);
  const siblings = order[column] ?? [];
  const index = siblings.findIndex((item) => item.id === issue.id);
  const columnIndex = columns.findIndex((item) => item.id === column);
  const status = workflowStatus(types, issue);
  const statusName = nameOfStatus(types, issue);
  // In a column of several statuses the icon alone does not tell them apart, so a card whose status is not the one the column
  // is named after says which it is in (P18-014).
  const own = columns.find((item) => item.id === column);
  const named = types !== undefined && statusName !== own?.name && new Set(own?.mappings.filter((item) => item.projectId === issue.projectId).map((item) => workflowStatus(types, item)?.name ?? item.status)).size > 1;
  const parent = issue.parentId ? Object.values(order).flat().find((item) => item.id === issue.parentId) : undefined;
  const children = issue.childCounts;
  const assignees = issue.assigneeIds.map((id) => people.get(id) ?? (id === user ? "You" : nameless));
  // A label the list does not hold (deleted meanwhile, or the list failed to load) is left out: a chip that only says "Label" tells nothing.
  const labelNames = [...new Set(issue.labelIds.flatMap((id) => labels?.find((item) => item.id === id)?.name ?? []))];

  function keyboard(event: KeyboardEvent) {
    if (!event.altKey || !movable || !/^Arrow(?:Up|Down|Left|Right)$/u.test(event.key)) return;
    event.preventDefault();
    // A key that cannot move the card says why, instead of leaving the last move's words standing (P06-019).
    if (event.key === "ArrowUp" || event.key === "ArrowDown") {
      if (!manual) announce("Cards can’t be reordered while the board is sorted or filtered.", { failure: true });
      else if (event.key === "ArrowUp" && index > 0) onMove({ issue, column, nextId: siblings[index - 1]?.id, previousId: siblings[index - 2]?.id, focus: true });
      else if (event.key === "ArrowDown" && index >= 0 && index < siblings.length - 1) onMove({ issue, column, previousId: siblings[index + 1]?.id, nextId: siblings[index + 2]?.id, focus: true });
      else announce(`${issue.key} is already the ${event.key === "ArrowUp" ? "first" : "last"} card in its column.`);
      return;
    }
    const target = columns[columnIndex + (event.key === "ArrowLeft" ? -1 : 1)];
    if (target) onMove({ issue, column: target.id, focus: true });
    else announce(`${issue.key} is already in the ${event.key === "ArrowLeft" ? "first" : "last"} column.`);
  }

  return <li ref={self} className={`card${movable ? "" : " fixed"}${mark ? ` ${mark}` : ""}${saving ? " saving" : ""}`} draggable={movable} onDragStart={(event) => {
    // The portalled menu and dialogs bubble here through React; only the card itself drags.
    if (!event.currentTarget.contains(event.target as Node)) return;
    event.dataTransfer.setData("text/plain", issue.id);
    event.dataTransfer.effectAllowed = "move";
    onDrag({ id: issue.id, from: column });
  }} onDragEnd={() => { onDrag(undefined); }} data-issue={issue.id} aria-label={`${issue.key} ${issue.title}, ${statusName}`} {...menu.contextProps} onClick={(event) => {
    // A click anywhere on the card opens the issue; its buttons, links and the portalled popups keep their own.
    const target = event.target as HTMLElement;
    if (!event.currentTarget.contains(target) || target.closest("a, button, input, select, textarea, label, [popover], dialog") || getSelection()?.isCollapsed === false) return;
    navigate({ ...route, issue: issue.key });
  }}>
    <div className="card-head">
      {show("status") && status && (named ? <span className="card-status"><StatusMark status={status} /><span {...cut(status.name)}>{status.name}</span></span> : <StatusMark status={status} />)}
      {/* The key is the card's link; its name reads the title too. It stands before the type icon, which many cards do not
          have, so the keys of a column start at one edge (R04b-18). */}
      <a className="card-link" href={href({ workspace, issue: issue.key })} onKeyDown={keyboard}
        {...movable && { "aria-keyshortcuts": "Alt+ArrowLeft Alt+ArrowRight Alt+ArrowUp Alt+ArrowDown", "aria-describedby": "board-help" }} draggable={false} onClick={(event) => { follow(event, { ...route, issue: issue.key }); }}>
        <span className="card-key">{issue.key}</span><span className="visually-hidden"> {issue.title}</span>
      </a>
      {show("type") && issue.type !== "task" && <TypeLabel types={types} type={issue.type} iconOnly />}
      {parent && <span className="card-parent" {...tip(`${parent.key} ${parent.title}`)}><span className="visually-hidden">Parent: </span>{parent.title}</span>}
      {show("assignees") && <CardAssignee issue={issue} editable={editable} names={assignees} />}
    </div>
    <span className="card-title" aria-hidden="true">{issue.title}</span>
    <CardButtons issue={issue} editable={editable} priority={show("priority")} milestone={show("milestone")} dates={show("dates")} late={isLate(issue, status)}>
      {show("blocked") && issue.blocked && <BlockedBadge />}
    </CardButtons>
    {show("labels") && labelNames.length > 0 && <span className="card-labels"><span className="visually-hidden">Labels: </span>
      {labelNames.map((label, at) => <span key={at} className="card-label"><Dot name={label} />{label}</span>)}</span>}
    {/* A parent's sub-issues as a bar and "3 of 8 done" (goal-gradient effect, Zeigarnik effect), last before the foot. */}
    {show("children") && children && children.total > 0 && <div className="card-progress"><SubIssuesIcon />
      <Progress compact done={children.done} total={children.total} label={`Sub-issues of ${issue.key}`} /></div>}
    <div className="card-foot">
      <Checklist checklist={issue.checklist} />
      <span className="card-actions">{menu.trigger}</span>
    </div>
    {menu.element}
    {choosing && <MoveDialog issue={issue} from={column} columns={columns} order={order} manual={manual}
      returnFocus={() => self.current?.querySelector("[data-issue-menu]")} onClose={() => { setChoosing(false); }} onMove={(move) => { setChoosing(false); onMove({ ...move, focus: true }); }} />}
  </li>;
}

/**
 * Accessible alternative to dragging: choose a column and a position. The position is the top, the bottom or "after" one of
 * the column's cards, each named by key and title and found by typing (choice overload, working memory: VIEWS-02).
 */
function MoveDialog({ issue, from, columns, order, manual, returnFocus, onClose, onMove }: {
  issue: Issue; from: string; columns: Column[]; order: Order; manual: boolean; returnFocus: () => Element | null | undefined; onClose: () => void; onMove: (move: Move) => void;
}) {
  const [column, setColumn] = useState(from);
  const others = (order[column] ?? []).filter((item) => item.id !== issue.id);
  // It opens on the card's own place, so confirming it unchanged moves nothing (P06-005): the top, the bottom, or after the card before it.
  const own = (order[from] ?? []).findIndex((item) => item.id === issue.id);
  const at = own < 0 || own >= (order[from]?.length ?? 0) - 1 ? "end" : own === 0 ? "start" : String(own - 1);
  const [position, setPosition] = useState(at);
  const places = [{ value: "start", label: "At the top" }, { value: "end", label: "At the bottom" },
    ...others.map((item, index) => ({ value: String(index), label: `After ${item.key} ${item.title}`, group: "After a card" }))];
  return <Dialog title={`Move ${issue.key}`} context={issue.title} returnFocus={returnFocus} onClose={onClose}>
    <form onSubmit={(event) => {
      event.preventDefault();
      if (column === from && (!manual || position === at)) { announce(`${issue.key} stays where it is.`); onClose(); return; }
      if (position === "end" || !manual) { onMove({ issue, column, previousId: others.at(-1)?.id }); return; }
      if (position === "start") { onMove({ issue, column, nextId: others[0]?.id }); return; }
      const index = Number(position);
      onMove({ issue, column, previousId: others[index]?.id, nextId: others[index + 1]?.id });
    }}>
      <fieldset>
        <SearchSelect label="Column" value={column} onChange={(next) => { setColumn(next); setPosition(next === from ? at : "end"); }}
          options={columns.map((item) => ({ value: item.id, label: item.name }))} />
        {manual && <SearchSelect label="Position" value={position} onChange={setPosition} options={places} />}
        <DialogActions><button type="submit">Move card</button></DialogActions>
      </fieldset>
    </form>
  </Dialog>;
}

/**
 * Starts the reads a card's words come from (labels, milestones, people) and a column head's icon (issue types) for the
 * board's projects, together with the columns request and not when the first card is drawn, and says when they have
 * settled (`useLookups`): `types` for the column heads, `names` for the cards. Until then the board keeps its skeleton, so no
 * card is drawn with placeholder words and redrawn (R04-2, R04-3); after a failed read it shows without those names.
 */
function useBoardNames(board: string, projects: string[]) {
  const types = useTypesOf(projects);
  const directory = useDirectory();
  const assignable = useAssignableOf(projects);
  const words = [...types, ...useLabelsOf(projects), ...useMilestonesOf(projects), directory];
  // The directory names everyone to all but guests (ADR 0143): then no name is missing for want of the assignable people.
  const everyone = useScope().role !== "guest" && directory.data !== undefined;
  return { types: useLookups(types, true, board).settled, names: useLookups([...words, ...assignable], true, board).settled,
    missing: useLookups(everyone ? words : [...words, ...assignable], true, board).missing };
}

/** The status a column's header is coloured by: the one category all its mapped statuses share, if they do (ADR 0091). */
function useColumnStatus(mappings: Column["mappings"]) {
  const projects = [...new Set(mappings.map((item) => item.projectId))];
  const types = useTypesOf(projects);
  const statuses = mappings.map((item) => workflowStatus(types[projects.indexOf(item.projectId)]?.data, item));
  const [first] = statuses;
  return first && statuses.every((item) => item?.category === first.category) ? first : undefined;
}

/** What a column tells the phone board's column strip. */
type Head = Pick<ColumnHead, "total" | "category" | "failed">;

/** A column's cards: one column's own pages, or its share of a filtered board. */
type Cards = { items: Issue[]; total: number | undefined; more?: (() => Promise<unknown>) | undefined;
  /** Its request failed: why, and how to ask again. */
  failed?: { error: unknown; retry: () => unknown; busy: boolean } | undefined };

/** Where a card dropped at `y` lands among a column's other cards: the index of the card it goes before, or their count for the end. */
function dropIndex(column: Element, y: number, moving: string) {
  const cards = [...column.querySelectorAll<HTMLElement>("li[data-issue]")].filter((card) => card.dataset.issue !== moving);
  const at = cards.findIndex((card) => { const { top, height } = card.getBoundingClientRect(); return y <= top + height / 2 + 1; });
  return at < 0 ? cards.length : at;
}

type ColumnProps = { column: string; columns: Column[]; name: string; order: Order; manual: boolean; fields: CardField[];
  /** The names the cards show have settled (useBoardNames): until then the column keeps its placeholder cards. */
  ready: boolean;
  /** The card whose move is being sent, if any. */
  moving: Held<Issue> | undefined;
  drag: Drag | undefined; onDrag: (drag: Drag | undefined) => void;
  onLoaded: (column: string, items: Issue[]) => void; onMove: (move: Move) => void;
  /** Reports the column's count and category to the phone board's column strip (undefined once the column is gone). */
  onHead: (column: string, head: Head | undefined) => void;
  /** Where a new issue typed into a column goes (its project and the column's status), for those who may add one there. */
  adderOf?: ((column: string) => Adder | undefined) | undefined };
type Adder = { project: Project; target: WorkflowStatus };

function LiveColumn({ view, ...props }: ColumnProps & { view: string }) {
  const cards = useInfiniteQuery(useCardsRead()(view, props.column));
  const { column, moving } = props;
  const drawn = useMemo(() => cards.data && moving ? withHeld(cards.data, column, moving) : cards.data, [cards.data, column, moving]);
  const items = useMemo(() => drawn?.pages.flatMap((page) => page.items) ?? [], [drawn]);
  return <BoardColumn {...props} cards={{ items, total: drawn?.pages[0]?.total,
    failed: cards.error ? { error: cards.error, retry: cards.refetch, busy: cards.isFetching } : undefined,
    more: cards.hasNextPage ? () => cards.fetchNextPage() : undefined }} />;
}

function BoardColumn({ column, columns, name, order, manual, fields, ready, moving, drag, onDrag, onLoaded, onMove, onHead, adderOf, cards }: ColumnProps & { cards: Cards }) {
  const { items, total } = cards;
  const failed = Boolean(cards.failed);
  // A new issue is typed where the attention is: under the column's head, or at the foot of a long column (Fitts's law). The
  // composer is title-only and stays open for the next one (Parkinson's law); Escape gives focus back to the button that opened it.
  const adder = adderOf?.(column);
  const [adding, setAdding] = useState<"head" | "foot">();
  const headAdd = useRef<HTMLButtonElement>(null);
  const footAdd = useRef<HTMLButtonElement>(null);
  const composer = adding && adder && <QuickCreate project={adder.project} target={adder.target} label={name} onClose={(escaped) => {
    const from = adding === "foot" ? footAdd : headAdd;
    flushSync(() => { setAdding(undefined); });
    if (escaped) from.current?.focus();
  }} />;
  const left = total === undefined ? 0 : Math.max(0, total - items.length);
  // The lane's "Show n more" says it is busy at once and takes no second press meanwhile (Doherty threshold, Zeigarnik effect).
  const [loadingMore, setLoadingMore] = useState(false);
  // Before the paint, so a key pressed as soon as a moved card stands here finds it among its new neighbours.
  useLayoutEffect(() => { onLoaded(column, items); }, [column, items, onLoaded]);
  // Where the dragged card would land, while it is over this column.
  const [over, setOver] = useState<number>();
  // On a sorted or filtered board a card has no place of its own to change, so its column takes no drop (P06-001).
  const droppable = column !== UNMAPPED && !(drag?.from === column && !manual);
  const status = useColumnStatus(columns.find((item) => item.id === column)?.mappings ?? []);
  const category = status?.category;
  // The column's work-in-progress limit (ADR 0209): the head counts towards it, and says plainly when the column is over it.
  const limit = columns.find((item) => item.id === column)?.wipLimit;
  // Before the paint, so the phone's strip is never drawn without its icons and then again with them (R04-3).
  useLayoutEffect(() => { onHead(column, { total, category, failed }); }, [column, total, category, failed, onHead]);
  useLayoutEffect(() => () => { onHead(column, undefined); }, [column, onHead]);

  function hover(event: DragEvent) {
    if (!droppable) return;
    event.preventDefault();
    setOver(dropIndex(event.currentTarget, event.clientY, drag?.id ?? ""));
  }

  function drop(event: DragEvent) {
    event.preventDefault();
    setOver(undefined);
    const id = event.dataTransfer.getData("text/plain");
    const issue = Object.values(order).flat().find((item) => item.id === id);
    // Someone else took it off the board while it was dragged: say so, since nothing moves.
    if (!issue && id && id === drag?.id) { announce("The card was not moved: it is no longer on this board.", { failure: true }); return; }
    if (!issue || !droppable) return;
    const others = items.filter((item) => item.id !== issue.id);
    const at = dropIndex(event.currentTarget, event.clientY, issue.id);
    // Dropped where it is: nothing moves.
    if (at === items.findIndex((item) => item.id === issue.id)) return;
    onMove({ issue, column, ...(manual && { previousId: others[at - 1]?.id, nextId: others[at]?.id }) });
  }

  // The line that shows where the card will land: none where it is already, or where the board's sort decides.
  const others = drag ? items.filter((item) => item.id !== drag.id) : [];
  const landing = drag && manual && over !== undefined && over !== items.findIndex((item) => item.id === drag.id) ? over : undefined;
  const markOf = (issue: Issue) => {
    // Drawn anew in another column (someone else moved it meanwhile), the browser never says that its drag ended.
    if (issue.id === drag?.id && column === drag.from) return "dragging" as const;
    if (landing === undefined) return undefined;
    if (issue === others[landing]) return "drop-before" as const;
    return landing === others.length && issue === others.at(-1) ? "drop-after" as const : undefined;
  };

  return <section className={`column${drag && over !== undefined ? " drop" : ""}${column === UNMAPPED ? " unmapped" : ""}`} aria-labelledby={`col-${column}`}
    onDragEnter={hover} onDragOver={hover}
    // Passing onto a card inside the column is not leaving it.
    onDragLeave={(event) => { if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setOver(undefined); }} onDrop={drop}>
    {/* The 40px header (ADR 0091; drawn as a quiet lane header by ADR 0133): icon, name, count, and the column's "+" beside it,
        outside the heading so that the column keeps its name. */}
    <div className="column-top">
      <h3 id={`col-${column}`} className="column-head" data-category={status?.category} tabIndex={-1}>
        {status && <StatusIcon category={status.category} />}<span className="column-name">{name}</span>
        {total === undefined && failed ? <span className="visually-hidden"> not loaded</span>
          : <span className="count"><span className="visually-hidden">{" "}</span>{total ?? "…"}{limit !== undefined && total !== undefined && ` of ${String(limit)}`}
            {total !== undefined && <span className="visually-hidden"> {total === 1 && limit === undefined ? "card" : "cards"}</span>}</span>}
      </h3>
      {adder && <button ref={headAdd} type="button" className="quiet icon-only column-add" data-opens-composer="" aria-expanded={adding === "head"} {...tip(`New issue in ${name}`)}
        onClick={() => { setAdding(adding === "head" ? undefined : "head"); }}><NavIcon name="plus" /><span className="visually-hidden">New issue in {name}</span></button>}
    </div>
    {/* "3 of 5" as a bar, full at the limit, and "Over limit by 2" with an icon past it (goal-gradient, Zeigarnik): advice only,
        cards still move in (Flow). */}
    {limit !== undefined && total !== undefined && <LimitMeter className="column-wip" count={total} limit={limit} label={`Work in progress in ${name}`} />}
    {adding === "head" && composer}
    {column === UNMAPPED && <p className="instruction">These issues match the view but their status has no column.</p>}
    {cards.failed && <LoadFailed inline what="These cards" error={cards.failed.error} onRetry={cards.failed.retry} busy={cards.failed.busy} />}
    <ol className="cards">{ready && items.map((issue) => <Card key={issue.id} issue={issue} column={column} columns={columns} order={order}
      manual={manual} fields={fields} mark={markOf(issue)} saving={issue.id === moving?.card.id} onDrag={onDrag} onMove={onMove} />)}</ol>
    {/* An empty lane says so, so an empty board reads as "nothing here yet", not as a page that failed to load (IA-05). */}
    {(total === undefined || (!ready && total > 0)) && !failed && <SkeletonCards count={5} />}
    {total === 0 && !failed && <p className="column-empty">No issues</p>}
    {/* Focus goes on to the first card it loaded, since the button may be gone by then. It says how many are left (Zeigarnik). */}
    {cards.more && <button type="button" className="secondary" data-load-more aria-busy={loadingMore || undefined} onClick={(event) => {
      if (loadingMore) return;
      const lane = event.currentTarget.closest(".column"), loaded = items.length;
      const next = focusNext(() => lane?.querySelectorAll(".cards .card-link")[loaded]);
      setLoadingMore(true);
      void cards.more?.().then(next).finally(() => { setLoadingMore(false); });
    }}>{left > 0 ? `Show ${String(Math.min(100, left))} more` : "Load more"}<span className="visually-hidden"> in {name}{left > 100 && `, ${String(left)} left`}</span></button>}
    {adder && (adding === "foot" ? composer : <button ref={footAdd} type="button" className="quiet column-foot-add" data-opens-composer=""
      onClick={() => { setAdding("foot"); }}><NavIcon name="plus" />Add issue<span className="visually-hidden"> to {name}</span></button>)}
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
  const hidden = view.display.hideClosedAfterDays;
  const released = view.display.hideReleased === true;
  return useInfiniteQuery({
    queryKey: key("board", view.id, "filtered", view.version, filter, sort, hidden, released),
    enabled: Boolean((filter || sort) && view.query),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (page: IssuePage) => page.nextCursor,
    queryFn: async ({ pageParam, signal }): Promise<IssuePage> => data(await api.POST("/workspaces/{workspace}/issues/query", {
      // The board's own display option holds while it is filtered or sorted too (ADR 0112).
      params: { path: { workspace }, query: { limit: 100, ...(pageParam && { cursor: pageParam }), ...(hidden && { hideClosedAfterDays: hidden }),
        ...(released && { hideReleased: true }) } }, signal,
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
    return { items: list, total: results.data ? list.length : undefined };
  };
  return <>
    {board.columns.map((column) => <BoardColumn key={column.id} {...props} column={column.id} columns={board.columns} name={column.name}
      manual={false} cards={cards(column.id)} />)}
    {buckets.has(UNMAPPED) && <BoardColumn {...props} column={UNMAPPED} columns={board.columns} name="Unmapped" manual={false} cards={cards(UNMAPPED)} />}
  </>;
}

/** The open issues that block an issue, so the reader can judge the move (P06-010). Blockers they cannot read are not in the answer. */
function OpenBlockers({ issue }: { issue: Issue }) {
  const { workspace } = useScope();
  const key = useKey();
  const route = useRoute();
  const blockers = useQuery({
    queryKey: key("issue", issue.id, "blockers"),
    queryFn: async ({ signal }) => {
      const relations = await pages(async (cursor) => data(await api.GET("/workspaces/{workspace}/issues/{issue}/relations", {
        params: { path: { workspace, issue: issue.id }, query: { limit: 100, ...(cursor && { cursor }) } }, signal })));
      return Promise.all(relations.filter((relation) => relation.kind === "blocked-by").map(async (relation) =>
        data(await api.GET("/workspaces/{workspace}/issues/{issue}", { params: { path: { workspace, issue: relation.issue.id } }, signal }))));
    },
  });
  const projects = [...new Set((blockers.data ?? []).map((item) => item.projectId))];
  const types = useTypesOf(projects);
  if (blockers.isPending) return <Loading>Loading blockers…</Loading>;
  const open = (blockers.data ?? []).map((item) => ({ item, status: workflowStatus(types[projects.indexOf(item.projectId)]?.data, item) }))
    .filter(({ status }) => status?.category !== "done" && status?.category !== "canceled");
  if (open.length === 0) return null;
  return <ul className="records blocker-list" aria-label="Open blockers">{open.map(({ item, status }) => <li key={item.id}>
    {status && <StatusMark status={status} />}
    <a className="key-title" href={href({ ...route, issue: item.key })}><code>{item.key}</code> {item.title}</a></li>)}</ul>;
}

/**
 * Asks which transition to take, or whether to move an issue with open blockers (board and backlog moves). A transition the
 * server would refuse now is off, with the reason, as in the Status popup (P18-015).
 */
export function TransitionChoice<T extends { issue: Issue; transitions?: Transition[] | undefined; warning?: boolean | undefined; transitionId?: string | undefined; via?: string | undefined }>(
  { pending, target = "this column", returnFocus, onChoose, onClose }: { pending: T; target?: string | undefined; returnFocus: () => Element | null; onChoose: (next: T) => void; onClose: () => void }) {
  const id = useId();
  const known = useTransitions(pending.issue).data;
  const types = useProjectTypes(pending.issue.projectId).data;
  const note = (edge: Transition) => {
    const offered = known?.items.find((item) => item.id === edge.id), refused = known?.unavailable?.find((item) => item.id === edge.id);
    const unmet = refused ?? (offered?.unmetRules?.length ? offered : undefined);
    return unmet && unmetNote(unmet);
  };
  // One of them is recommended and is the dialog's one filled button (Hick's law, Von Restorff): the step the issue view
  // recommends when it is one of these, else the first that can be taken now.
  const offered = (pending.transitions ?? []).filter((item) => !note(item));
  const step = known && recommendedStep(statusSteps(known, pending.issue.status), workflowStatus(types, pending.issue)?.category);
  const stepId = step?.move && "transitionId" in step.move ? step.move.transitionId : undefined;
  const recommended = offered.find((item) => item.id === stepId) ?? offered[0];
  if (pending.warning) {
    return <Dialog title="Open blockers" returnFocus={returnFocus} onClose={onClose}>
      <p>{pending.issue.key} has open blockers. Move it anyway?</p>
      <OpenBlockers issue={pending.issue} />
      <DialogActions safe><button type="button" onClick={() => { onChoose({ ...pending, warning: false }); }}>Move anyway</button></DialogActions>
    </Dialog>;
  }
  return <Dialog title="Choose a transition" returnFocus={returnFocus} onClose={onClose}>
    <p>More than one transition leads to {target} for {pending.issue.key}.</p>
    <div className="transitions"><ul className="actions" aria-label="Transitions">{(pending.transitions ?? []).map((item) => {
      const why = note(item);
      const best = item === recommended;
      return <li key={item.id}><button type="button" className={best ? "primary" : "secondary"} disabled={Boolean(why)} data-recommended={best || undefined}
        aria-describedby={[why && `${id}-${item.id}`, best && `${id}-best`].filter(Boolean).join(" ") || undefined}
        onClick={() => { onChoose({ ...pending, transitions: undefined, transitionId: item.id, via: item.name }); }}>{item.name}</button>
        {best && (pending.transitions?.length ?? 0) > 1 && <span id={`${id}-best`} className="hint">Recommended</span>}
        {why && <span id={`${id}-${item.id}`} className="hint">{why}</span>}</li>;
    })}</ul></div>
    <DialogActions />
  </Dialog>;
}

/**
 * A board. On a project's Board page the tab names it (`labelledBy`), its filter bar offers the project's Epic chip and
 * its View options "Save as view…" (`project`, ADR 0084).
 */
export function Board({ view, labelledBy, project, chrome, notice, emptyNote }: {
  view: SavedView; labelledBy?: string | undefined; project?: string | undefined; chrome?: ViewChrome | undefined;
  /** Shown under the header (the project Board page's note about a new issue in the backlog, A17-17). */
  notice?: ReactNode;
  /** Shown under the header while every column is loaded and empty (the project Board page's pointer to the backlog, A17-10). */
  emptyNote?: ReactNode;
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
  const [editing, setEditing] = useState<"columns" | "view" | "issue">();
  const closeEdit = () => { setEditing(undefined); };
  const action = useAction();
  const acknowledged = useRef(false);
  const loaded = useCallback((id: string, items: Issue[]) => { setOrder((current) => ({ ...current, [id]: items })); }, []);
  // Each column's count and category, for the column strip of the phone board (one column at a time, swiped sideways).
  const [heads, setHeads] = useState<Partial<Record<string, Head>>>({});
  const head = useCallback((id: string, value: Head | undefined) => {
    setHeads((current) => {
      const old = current[id];
      if (value && old && old.total === value.total && old.category === value.category && old.failed === value.failed) return current;
      if (!value) return old ? Object.fromEntries(Object.entries(current).filter(([key]) => key !== id)) : current;
      return { ...current, [id]: value };
    });
  }, []);
  // The strip is rendered only at the phone breakpoint (board.css), not hidden by CSS elsewhere: wider boards show every
  // column's head already, and a hidden second copy of the names would be one more match for find-in-page and tests.
  const narrow = useMedia("(max-width: 650px)");
  // A card moved by keyboard or a dialog is drawn anew in its new column; focus goes to it once it is there (A06-1),
  // unless the user has put focus somewhere else meanwhile.
  const refocus = useRef<string>(undefined);
  const [drag, setDrag] = useState<Drag>();
  // The card whose move is on its way to the server: it stays where it was, marked, and moves with the answer (R04-9).
  const [moving, setMoving] = useState<Held<Issue>>();
  // With the card, in the same frame: another key can follow at once, and nothing else takes the focus the old copy left.
  useLayoutEffect(() => {
    if (refocus.current && (!document.activeElement || document.activeElement === document.body)) area.current?.querySelector<HTMLElement>(`[data-issue="${refocus.current}"] .card-link`)?.focus();
  });
  const projects = useViewProjects(view);
  const settled = useBoardNames(view.id, projects);
  const { chips, usable, filter, setChips } = useURLFilter(projects, Boolean(project));
  const route = useRoute();
  const sortKey = parseSort(route.sort);
  const sort = sortKey && sorts[sortKey];
  const queried = Boolean((filter || sort) && view.query);
  const filtered = useFilteredCards(view, filter, sort);
  const shown = filtered.data?.pages.reduce((sum, page) => sum + page.items.length, 0) ?? 0;
  const fields = cardFieldsOf(view.display);
  const hidden = hiddenNote(view.display);
  // The board scrolls in its own area, which forgets its position while an open issue hides the page: put it back on close.
  const area = useRef<HTMLDivElement>(null);
  const scrolled = useRef({ left: 0, top: 0 });
  useLayoutEffect(() => {
    const back = () => { area.current?.scrollTo(scrolled.current); };
    uncovered.add(back);
    return () => { uncovered.delete(back); };
  }, []);

  /** The keyboard and dialog moves (name of the card, column, its name) whose cards the board has not been read again for. */
  const unread = useRef(new Map<string, { name: string; column: string; target: string }>());
  const reads = useRef(0);
  /** What a move has to wait for while the board is busy. */
  const waiting = useRef("");

  // Reads the board again after a move, while it already takes the next one. A card that it then no longer shows (ADR 0119
  // hides Done and Canceled cards of released milestones, or the board's filter leaves it out) cannot keep focus: its
  // column's heading gets it, and the announcement says the card is hidden (A06-1).
  async function reread() {
    const mine = ++reads.current;
    await refresh();
    const drawn = (id: string) => Boolean(area.current?.querySelector(`[data-issue="${id}"]`));
    // The columns may take a few frames to draw what was read, and until then show the copy from the move's answer.
    for (let frame = 0; frame < 10 && !(frame > 3 && [...unread.current.keys()].every(drawn)); frame++) await new Promise((resolve) => setTimeout(resolve, 16));
    // A later move dropped this read and started its own, which settles this move's card too.
    if (mine !== reads.current) return;
    refocus.current = undefined;
    const gone = [...unread.current].filter(([id]) => !drawn(id)).map(([, item]) => item);
    unread.current.clear();
    const last = gone.at(-1);
    if (!last || !area.current) return;
    setAnnouncement(`${gone.map((item) => `Moved ${item.name} to ${item.target}. It is no longer shown on this board.`).join(" ")}${hidden ? ` ${hidden}` : ""}`);
    if (!document.activeElement || document.activeElement === document.body) (document.getElementById(`col-${last.column}`) ?? area.current).focus();
  }

  /** Whether a column is a Done lane: its statuses are all of the done category. */
  const doneCategory = (id: string) => heads[id]?.category === "done";
  /** The toast of a move, with its Undo; the board's own status (below the header) is what screen readers hear. */
  const toast = (text: string, undo: () => void) => { announce(text, { undo, seen: true }); };
  /** This render's `move` and card order, for an Undo pressed later. */
  const latest = useRef<{ move: (next: Pending) => void; order: Order }>({ move: () => undefined, order: {} });
  useLayoutEffect(() => { latest.current = { move, order }; });

  function move(next: Pending) {
    const list = columns.data?.columns ?? [];
    const target = list.find((item) => item.id === next.column)?.name ?? "column";
    const from = Object.entries(order).find(([, items]) => items.some((item) => item.id === next.issue.id))?.[0];
    // Within its column a card only changes its place among the others, which a sorted or filtered board does not have. Sent
    // without neighbours the server would put it last in the shared order (P06-001).
    if (from === next.column && !next.previousId && !next.nextId) return;
    // One move at a time: a second one says that it was not made, instead of dropping the card without a word. The board is
    // busy only until the answer is drawn, not until the board has been read again (ADR 0190 §4).
    if (action.busy) { announce(`${next.issue.key} was not moved: ${waiting.current}. Try again.`, { failure: true }); return; }
    void action.run(async () => {
      waiting.current = "the last move is still being saved";
      const at = from ? (order[from] ?? []).findIndex((item) => item.id === next.issue.id) : -1;
      // Where it was, for Undo.
      const was = from ? { column: from, previousId: order[from]?.[at - 1]?.id, nextId: order[from]?.[at + 1]?.id } : undefined;
      // Optimistic (Doherty threshold): the card stands in its new place at once, marked as saving, and goes back if the move is
      // refused. A keyboard move keeps focus on it there.
      if (from) {
        refocus.current = next.focus ? next.issue.id : undefined;
        setMoving({ card: next.issue, column: next.column, place: { previousId: next.previousId, nextId: next.nextId } });
      }
      // A transition or blocker prompt changed nothing, so the board is not read again for it.
      let asked = false;
      let stale = false;
      try {
        const headers = { "If-Match": versionTag(next.issue.version), "Idempotency-Key": requestKey() };
        const anchors = { ...(next.previousId && { previousId: next.previousId }), ...(next.nextId && { nextId: next.nextId }) };
        const answer = from === next.column
          ? data(await api.POST("/workspaces/{workspace}/views/{view}/reorder", {
            params: { path: { workspace, view: view.id }, header: headers }, body: { issueId: next.issue.id, ...anchors },
          }))
          : data(await api.POST("/workspaces/{workspace}/views/{view}/move-card", {
            params: { path: { workspace, view: view.id }, header: headers },
            body: { issueId: next.issue.id, columnId: next.column, ...anchors, ...(next.transitionId && { transitionId: next.transitionId }),
              ...(acknowledged.current && { acknowledgedWarnings: ["blocked"] }) },
          }));
        // The card as the answer gives it; what only the cards request reads (sub-issue counts) stays as it was drawn.
        const card = { ...next.issue, ...answer.issue };
        // On the board in one pass: it never shows twice, is never missing while the board is read again (ADR 0176 §2,
        // R04-9), and the next move of the card starts from this answer's version and place.
        drawAnswer(client, key("board", view.id), card, answer.columnId, next);
        setMoving(undefined);
        setPending(undefined);
        acknowledged.current = false;
        // Within its column the card's new place is what changed, so that is what is said (R04-22).
        const lane = client.getQueryData<InfiniteData<CardPage>>(key("board", view.id, "cards", answer.columnId))?.pages ?? [];
        const place = lane.flatMap((page) => page.items).findIndex((item) => item.id === card.id) + 1;
        // A column past its work-in-progress limit still takes the card (ADR 0209); the message says how it stands now.
        const full = from === next.column ? "" : limitNote(target, answer.wipLimit, answer.columnCount);
        setAnnouncement(from === next.column && place > 0 ? `Moved ${next.issue.key} to position ${String(place)} of ${String(lane[0]?.total ?? place)} in ${target}.`
          : `Moved ${next.issue.key} to ${target}.${full && ` ${full}`}`);
        if (next.focus || next.leaves) unread.current.set(card.id, { name: card.key, column: answer.columnId, target });
        // Seen too, with Undo instead of a confirmation (Tesler's law, Flow); a move into a Done column is a completion, said
        // as one and cued on the card (peak-end rule). The board's own status above says it to screen readers.
        if (was && was.column !== answer.columnId) {
          const done = doneCategory(answer.columnId);
          // Run later, with the board as it is then: the card's place and version have changed since.
          const undo = () => {
            const now = latest.current.order;
            const issue = Object.values(now).flat().find((item) => item.id === card.id) ?? card;
            latest.current.move({ issue, column: was.column, previousId: was.previousId, nextId: was.nextId, focus: true });
          };
          toast(`${done ? `${card.key} is done.` : `Moved ${card.key} to ${target}.`}${full && ` ${full}`}`, undo);
          if (done) requestAnimationFrame(() => { flashChanged(area.current?.querySelector(`[data-issue="${card.id}"]`)); });
        }
      } catch (error) {
        setMoving(undefined);
        const code = problemCode(error);
        if (code === "transition_choice_required" && error instanceof APIError) {
          asked = true;
          setPending({ ...next, transitions: error.problem?.transitions ?? [] });
          return;
        }
        if (code === "transition_warning") { asked = true; setPending({ ...next, warning: true }); return; }
        setPending(undefined);
        acknowledged.current = false;
        const blocked = blockedMessage(error, `${next.issue.key} can’t move to ${target}${next.via ? ` by “${next.via}”` : ""}`);
        if (blocked) throw new Error(blocked, { cause: error });
        if (code === "transition_unavailable") {
          const source = list.find((item) => item.id === from)?.name;
          throw new Error(`${next.issue.key} can’t move ${source ? `from ${source} ` : ""}to ${target}: its workflow has no transition from its status `
            + "to a status in that column. Its Status menu lists where it can go next.", { cause: error });
        }
        if (code === "stale_board" || code === "stale_version" || code === "invalid_page") {
          stale = true;
          throw new Error(`${next.issue.key} was not moved: the board changed meanwhile. It has been refreshed; try again.`, { cause: error });
        }
        // Any other failure names the card and the column too: "Internal error" alone says nothing about what was tried (R04-10).
        throw new Error(`${next.issue.key} was not moved to ${target}: ${message(error)}`, { cause: error });
      } finally {
        if (!asked) {
          refocus.current = next.focus ? next.issue.id : undefined;
          const read = reread();
          // The same move would be refused again until the board shows what changed.
          if (stale) { waiting.current = "the board is being refreshed"; await read; }
        }
      }
    });
  }

  const board = columns.data;
  const firstProject = view.scope === "project" ? view.scopeId : undefined;
  const { projects: readable } = useScope();
  const projectForAdd = readable.find((item) => item.id === firstProject);
  // A personal or workspace board shows several projects: New issue then asks for one, unless only one of them takes issues (P06-014).
  const writable = readable.filter((item) => projects.includes(item.id) && item.capabilities.mutateIssues);
  const addTo = firstProject ? projectForAdd : writable.length === 1 ? writable[0] : undefined;
  /** Filtered or sorted, and the answer never came: there is nothing to draw in the columns. */
  const unanswered = queried && filtered.isLoadingError;
  // Filtered, sorted or neither, the cards that are there stay until all of the others are here (ADR 0188 §11).
  const lanes = useLanes(view.id, [...board?.columns.map((column) => column.id) ?? [], ...board && board.unmappedCount > 0 ? [UNMAPPED] : []], Boolean(board) && !queried);
  const cardsHere = settled.types && settled.names && (queried ? filtered.data !== undefined || filtered.isError : lanes);
  const stands = useStands(Boolean(board) && cardsHere && !unanswered, unanswered);
  const waits = stands && !cardsHere;
  // A board that gets ready off screen draws its cards once, with the last lane: with each one that lands all of them would be
  // drawn again, unseen. On screen each lane fills as it lands (the page has waited long enough for them, or the board changes).
  const on = useOnScreen();
  const ready = settled.names && (on || cardsHere);
  const canAdd = firstProject ? projectForAdd?.capabilities.mutateIssues : writable.length > 0;
  // A column's "+" and "Add issue" create in the column's own status of the board's project (its Task type's, else the first
  // its mapping names), so the new card lands where it was typed (Tesler's law). Boards of several projects keep New issue only.
  const addTypes = useProjectTypes(canAdd ? addTo?.id : undefined).data;
  const adderOf = (id: string): Adder | undefined => {
    if (!canAdd || !addTo || !addTypes || id === UNMAPPED) return undefined;
    const own = board?.columns.find((item) => item.id === id)?.mappings.filter((item) => item.projectId === addTo.id) ?? [];
    const mapping = own.find((item) => item.type === "task" && item.default) ?? own.find((item) => item.type === "task") ?? own[0];
    const target = mapping && workflowStatus(addTypes, mapping);
    return target ? { project: addTo, target } : undefined;
  };
  // Why cards cannot be reordered. A saved sort is part of the view, so it is said above the columns; what the reader
  // filters or sorts by now is said on the line under them, so that choosing a filter does not push the board down (R04b-7).
  // The view says it before the columns answer, so the line does not arrive late in front of the other note.
  const note = (board ? !board.manualRank : view.query?.sort) ? "Sorted view: manual ordering is off." : undefined;
  const queriedNote = board?.manualRank && queried
    ? filter && sort ? "Filtered and sorted: clear the filters and choose Board order to reorder cards." : filter ? "Filtered: clear the filters to reorder cards." : "Sorted: choose Board order to reorder cards."
    : undefined;
  const filters = <FilterBar chips={chips} onChange={setChips} base={view.query?.filter} saved={view.query?.filter} projects={projects} epics={project}
    sort={sortKey && view.query ? { label: sortLabel[sortKey], clear: () => { navigate({ ...route, sort: undefined }, true); } } : undefined}
    unavailable={view.query ? undefined : "This board refers to things you can’t see, so it can’t be filtered."}>
    {/* The Epic chip is the `epic=` link, not part of the view's filter, so it is never saved into the view. */}
    <SaveToView view={view} chips={usable.filter((chip) => chip.field !== "epic")} />
  </FilterBar>;
  const stored = view.query?.sort;
  const savedSort = stored && (Object.keys(sorts) as SortKey[]).find((item) => sorts[item].field === stored.field && sorts[item].direction === stored.direction);
  const savedSortName = stored && (savedSort ? sortLabel[savedSort] : `${stored.field}, ${stored.direction === "desc" ? "descending" : "ascending"}`);
  const tools = <>
      <ViewOptions>
        <label className="field"><span>Sort</span>
          <select value={view.query ? sortKey ?? "" : ""} disabled={!view.query} onChange={(event) => { navigate({ ...route, sort: event.target.value || undefined }, true); }}>
            {/* A view that stores its own sort is drawn in that order: the default choice says so (A06-6). */}
            <option value="">{savedSortName ? `View’s sort: ${savedSortName}` : "Board order"}</option>
            {Object.entries(sortLabel).map(([value, name]) => <option key={value} value={value}>{name}</option>)}
          </select>
        </label>
        {view.canEdit && view.query && <HideClosed view={view} />}
        {project && view.query && <ExportHint />}
        {/* A new board with this board's display and columns and the filter, Epic chip and sort shown now (V21-9). In the
            popover's foot, which stays in view (R02b-27). */}
        {project && view.query && <div className="view-options-foot"><SaveAsView project={project} save={async (target) => {
          const query = view.query ?? {};
          // The background image belongs to this view; another view may not name it.
          const display = { ...view.display };
          delete display.backgroundImage;
          const made = data(await api.POST("/workspaces/{workspace}/views", {
            params: { path: { workspace }, header: { "Idempotency-Key": requestKey() } },
            body: { ...target, display, query: { ...withFilter(query, combine(query.filter, filter)), ...(sort && { sort }) } },
          }));
          if (board) await copyColumns(workspace, board.columns, made);
          return made;
        }} /></div>}
      </ViewOptions>
      {view.canEdit && view.query && <CardProperties view={view} />}
  </>;
  const actions = <>
    {/* Before New issue, so every project page's header ends with its primary button, at one place (R10-3). */}
    <ViewMenu view={view} editColumns={board?.canEdit} onEdit={setEditing} />
    {/* The page's primary action, on every board and at every width (ADR 0133, RSP-01). On a project's default board a new
        issue starts in the backlog, which the board leaves out; the "Created … in …" note then offers Move to board (A17-17). */}
    {/* Only where the reader may create issues: a project viewer or guest commenter gets none (A03-1). */}
    {canAdd && <button type="button" className="primary head-primary" {...tip("Create an issue", "C")} onClick={() => { setEditing("issue"); }}>New issue</button>}
  </>;
  const projectPage = readable.find((item) => item.id === project);
  return <section aria-labelledby={labelledBy ?? "board-title"} className="board-wrap" {...useStill(waits)}>
    {projectPage ? <ProjectHeader project={projectPage} current="board" tools={tools} actions={actions}>{filters}</ProjectHeader>
      : <ViewHead top nav={chrome?.modes} tools={tools} actions={<>{chrome?.extra}{actions}</>} title={<h1 id="board-title" className="view-page-name">{view.name}</h1>}>{filters}</ViewHead>}
    <p id="board-help" className="visually-hidden">Press Alt with an arrow key to move the focused card between columns or within a column.</p>
    <p role="status" aria-live="polite" className="visually-hidden">{announcement}</p>
    {notice}
    {/* A project viewer's cards do not move, nor an archived project's; this says why and what to ask for (A17-3). */}
    {projectPage && <ReadOnlyNote project={projectPage} />}
    {board && board.columns.length > 0 && !queried && !waits && board.unmappedCount === 0 && board.columns.every((column) => heads[column.id]?.total === 0) && emptyNote}
    {board && settled.names && <NamesMissing missing={settled.missing} />}
    {(note ?? hidden) && <p className="muted view-note">{note && <span>{note}</span>} {hidden && <span>{hidden}</span>}</p>}
    {/* Over the columns, not above them: a refused move leaves the board where it was (P18-016). */}
    {action.error && <div className="board-alert"><div><Alert kept="The card stays where it was.">{action.error}</Alert><button type="button" className="quiet icon-only" aria-label="Dismiss the message about the move" {...tip("Dismiss")} onClick={action.clear}>×</button></div></div>}
    {columns.error && <LoadFailed what="This board" error={columns.error} onRetry={() => columns.refetch()} busy={columns.isFetching} />}
    {/* A filtered board is one request for all its columns: it fails once, not in every lane. */}
    {queried && filtered.error && <LoadFailed what="The matching issues" error={filtered.error} onRetry={() => filtered.refetch()} busy={filtered.isFetching} />}
    {(columns.isPending || (board && board.columns.length > 0 && !settled.types)) && <SkeletonBoard label="Loading board…" />}
    {board && board.columns.length === 0 && <EmptyBoard view={view} columns={board} />}
    {board && board.columns.length > 0 && <h2 className="visually-hidden">Columns</h2>}
    {waits && <Loading className="visually-hidden">Loading cards…</Loading>}
    <Stays ready={!waits}>
    {/* The columns scroll in their own area; it takes focus so the keyboard can scroll it too (WCAG 2.1.1, A00-1). */}
    {board && board.columns.length > 0 && settled.types && !unanswered && narrow && <ColumnStrip board={area} heads={[...board.columns, ...heads[UNMAPPED] ? [{ id: UNMAPPED, name: "Unmapped" }] : []]
      .map(({ id, name }) => ({ id, name, total: heads[id]?.total, category: heads[id]?.category, failed: heads[id]?.failed, limit: board.columns.find((item) => item.id === id)?.wipLimit }))} />}
    {board && board.columns.length > 0 && settled.types && !unanswered && <BoardArea area={area}
      onScroll={(event) => { if (event.currentTarget.checkVisibility()) scrolled.current = { left: event.currentTarget.scrollLeft, top: event.currentTarget.scrollTop }; }} aria-busy={action.busy} data-background={view.display.background}
      data-image={view.display.backgroundImage ? "" : undefined}
      style={view.display.backgroundImage ? { "--board-image": `url("${backgroundImageURL(workspace, view)}")` } as CSSProperties : undefined}>
      {queried ? <FilteredColumns board={board} results={filtered} order={order} fields={fields} ready={ready} moving={moving} drag={drag} onDrag={setDrag} onMove={move} onLoaded={loaded} onHead={head}
        adderOf={adderOf} /> : <>
        {board.columns.map((column) => <LiveColumn key={column.id} view={view.id} column={column.id} columns={board.columns} name={column.name}
          order={order} manual={board.manualRank} fields={fields} ready={ready} moving={moving} drag={drag} onDrag={setDrag} onMove={move}
          onLoaded={loaded} onHead={head} adderOf={adderOf} />)}
        {board.unmappedCount > 0 && <LiveColumn view={view.id} column={UNMAPPED} columns={board.columns} name="Unmapped" order={order}
          manual={false} fields={fields} ready={ready} moving={moving} drag={drag} onDrag={setDrag} onMove={move}
          onLoaded={loaded} onHead={head} />}
      </>}
    </BoardArea>}
    {queried && filtered.data && <p className="muted board-foot">
      <span role="status">Showing {shown} of {filtered.data.pages[0]?.total ?? shown} matching issues.</span>{" "}
      {queriedNote && <span>{queriedNote}</span>}{" "}
      <LoadMore query={filtered} rows=".board .card-link" left={Math.min(100, Math.max(0, (filtered.data.pages[0]?.total ?? shown) - shown))} />
    </p>}
    </Stays>
    {pending && (pending.transitions || pending.warning) && <TransitionChoice pending={pending} target={board?.columns.find((item) => item.id === pending.column)?.name} onClose={() => { setPending(undefined); }}
      returnFocus={() => document.querySelector(`.board [data-issue="${pending.issue.id}"] .card-link`)}
      onChoose={(next) => { if (pending.warning) acknowledged.current = true; move({ ...next, focus: true }); }} />}
    {editing === "columns" && board && <BoardSettings view={view} board={board} onClose={closeEdit} />}
    {editing === "view" && <ViewSharing view={view} onClose={closeEdit} />}
    {editing === "issue" && canAdd && <CreateIssue {...addTo && { project: addTo }} onClose={closeEdit} />}
  </section>;
}

/**
 * The columns' own scroll area. It takes focus so the keyboard can scroll it (WCAG 2.1.1, A00-1), and marks the sides that
 * have more columns past them (`data-more`), where board.css fades them out: many systems show no scrollbar (R04-22).
 */
function BoardArea({ area, ...rest }: { area: RefObject<HTMLDivElement | null> } & Omit<ComponentProps<"div">, "ref">) {
  useScrollEdges(area);
  return <div ref={area} className="board" role="region" aria-label="Board columns" tabIndex={0} {...rest} />;
}

/** Builds one column per workflow status of a project, mapping every issue type that has the status. */
function EmptyBoard({ view, columns }: { view: SavedView; columns: Columns }) {
  const { workspace, projects } = useScope();
  const refresh = useRefresh();
  const [project, setProject] = useState(projectOfView(view) ?? projects[0]?.id ?? "");
  const types = useProjectTypes(project || undefined);
  const action = useAction();
  // Issues that match a board without columns are still said, never dropped silently (docs/05).
  const unmapped = columns.unmappedCount > 0 && <p className="muted">{columns.unmappedCount === 1 ? "1 issue matches" : `${String(columns.unmappedCount)} issues match`} this board but no column shows {columns.unmappedCount === 1 ? "it" : "them"}.</p>;
  const title = "This board has no columns yet";
  if (!columns.canEdit) return <div className="board-empty"><EmptyState icon="boards" title={`${title}.`}>Ask its owner to add them.</EmptyState>{unmapped}</div>;
  return <Form className="board-empty" action={action} fieldset={false} submit={() => {
    void action.run(async () => {
      const result: { name: string; mappings: components["schemas"]["BoardColumnMapping"][] }[] = [];
      for (const type of (types.data ?? []).filter((item) => item.active)) {
        for (const status of type.statuses ?? []) {
          let column = result.find((item) => item.name === status.name);
          if (!column) { column = { name: status.name, mappings: [] }; result.push(column); }
          column.mappings.push({ projectId: project, type: type.type.key, status: status.id, default: false });
        }
      }
      // Types may share names in another order: the columns stand by category.
      const rank = (column: (typeof result)[number]) => Math.min(...column.mappings.map((item) => categoryRank[types.data?.find((type) => type.type.key === item.type)?.statuses?.find((status) => status.id === item.status)?.category ?? "canceled"]));
      result.sort((a, b) => rank(a) - rank(b));
      data(await api.PUT("/workspaces/{workspace}/views/{view}/columns", {
        params: { path: { workspace, view: view.id }, header: { "If-Match": versionTag(columns.viewVersion) } }, body: { columns: result },
      }));
      await refresh();
    });
  }}>
    <h2>{title}</h2>
    <p className="muted">Create one column for each workflow status of a project.</p>
    {unmapped}
    <fieldset disabled={action.busy || !types.data}>
      <SearchSelect label="Project" value={project} onChange={setProject} recentKey={`recent:projects:${workspace}`}
        options={projects.map((item) => ({ value: item.id, label: item.name }))} />
      <FormError />
      {/* Outlined, as an empty state's starting action is: the header's New issue stays the page's one filled button. */}
      <button type="submit" className="secondary">Add status columns</button>
    </fieldset>
  </Form>;
}
