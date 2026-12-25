import { NavIcon, PriorityIcon, StatusIcon } from "@schoty/design-tokens";
import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState, type DragEvent, type FocusEvent, type KeyboardEvent, type PointerEvent, type ReactNode } from "react";
import { announce } from "./announce.tsx";
import { api, data, message, requestKey, versionTag } from "./api.ts";
import { Checklist, Form, FormError, useAction } from "./forms.tsx";
import { Avatars, BlockedBadge, DateText, IssueStatus, LabelChips, TypeLabel } from "./Badges.tsx";
import { useIssueMenu } from "./IssueMenu.tsx";
import { ListPlaces, type Place } from "./fieldSave.ts";
import { focusNext } from "./focus.ts";
import { CalendarIcon, NoPriorityIcon } from "./icons/issue-chrome.tsx";
import { useMay } from "./may.ts";
import type { Property } from "./PropertyPopup.tsx";
import { fieldValueText, groupsOf, shownFields, useNames, type Selection } from "./IssueTable.tsx";
import type { FieldDefinition, Grouping } from "./grouping.ts";
import { rowColumns, type Column } from "./display.ts";
import { categoryRank, docText, isLate, priorityLabel, statusName, statusUnread, useMilestonesOf, useProjectTypes, useRefresh, useScope, workflowStatus, type Issue, type Project, type WorkflowStatus } from "./issues.ts";
import { ruleReasons } from "./rules.ts";
import { usePreference } from "./prefs.ts";
import { href, navigate, rowClick, useRoute, follow } from "./route.ts";
import { cut, tip } from "./tooltip.ts";
import "./css/lists.css";

type Names = ReturnType<typeof useNames>;
type Category = WorkflowStatus["category"];
type RowGroup = { key: string; label: string; issues: Issue[]; status?: WorkflowStatus | undefined; category?: Category | undefined; order: number };
/**
 * The Issues page's Backlog mode (ADR 0084): one group in backlog rank. `status` is where its "+" adds; `reorder` puts
 * an issue at a position (drag, Alt+ArrowUp/Down), only offered while nothing is filtered or sorted; `move` is Move to board.
 */
export type BacklogRows = { status: WorkflowStatus | undefined; reorder?: ((id: string, to: number) => void) | undefined; move?: ((issue: Issue) => void) | undefined; busy: boolean };

const rank = categoryRank;

/** The backlog row being dragged, from its dragstart to its dragend: where it started says which way a drop moves it. */
let dragged: { id: string; index: number } | undefined;
/** Removes the drop line from every row. */
const clearDrop = () => { for (const row of document.querySelectorAll(".issue-row[data-drop]")) row.removeAttribute("data-drop"); };

/** The property columns of the table layout (ADR 0183) besides the fixed ones: a column no listed issue has a value for is left out. */
type TableColumn = "project" | "type" | "status" | "parent" | "labels" | "milestone";
const tableLabel: Record<TableColumn, string> = { project: "Project", type: "Type", status: "Status", parent: "Parent", labels: "Labels", milestone: "Milestone" };
type Table = { columns: TableColumn[]; milestone: (id: string | undefined) => string | undefined };

/**
 * Where a backlog row dragged from position `from` lands when dropped on the row at `over`, before or after it: its
 * position in the list once it is taken out. Without `from` (a drag this page did not start) it lands as it always did:
 * at the row's position.
 */
export function dropIndex(from: number | undefined, over: number, edge: "before" | "after"): number {
  if (from === undefined) return over;
  return (from < over ? over - 1 : over) + (edge === "after" ? 1 : 0);
}

/** How long ago, in the largest whole unit: "today", "3d", "5w", "4mo", "2y". */
export function age(value: string, now = Date.now()): string {
  const days = Math.max(0, Math.floor((now - Date.parse(value)) / 86_400_000));
  return days < 1 ? "today" : days < 14 ? `${String(days)}d` : days < 70 ? `${String(Math.floor(days / 7))}w` : days < 365 ? `${String(Math.floor(days / 30))}mo` : `${String(Math.floor(days / 365))}y`;
}
const ago = (value: string) => { const text = age(value); return text === "today" ? text : `${text} ago`; };
/** The first words of a description as one run of text (the row clamps it to two lines), "" when it has none. */
const excerptOf = (issue: Issue) => docText(issue.description).replace(/\s+/gu, " ").trim().slice(0, 400);
export const categoryLabel: Record<Category, string> = { backlog: "Backlog", todo: "To do", active: "In progress", done: "Done", canceled: "Canceled" };

/** Whether a saved list's Backlog starts folded: only where work to do or in progress stays in view without it. */
export const foldsBacklog = (categories: readonly (Category | undefined)[]) => categories.some((category) => category === "todo" || category === "active");

/** A status as its category icon, named for assistive tech and the tooltip: the group or column header names it (ADR 0084). */
export function StatusMark({ status }: { status: WorkflowStatus }) {
  return <span className={`row-status status-${status.category}`} {...tip(status.name)}><StatusIcon category={status.category} /><span className="visually-hidden">{status.name}</span></span>;
}

/** What stands in the empty cell of a property while the row is under the pointer or has the focus: how to set it. */
const unset: Partial<Record<Property, { name: string; icon: ReactNode }>> = {
  priority: { name: "Set priority", icon: <NoPriorityIcon /> }, start: { name: "Add start date", icon: <CalendarIcon /> }, due: { name: "Add due date", icon: <CalendarIcon /> },
};

/**
 * One issue as two lines (ADR 0084, 0165): the priority, then the title over a quieter line of key, status, type, the
 * title's context and only the properties that are set, then dates and avatars on the right, and the actions menu.
 * Empty values draw nothing. Its label reads key, title and status.
 * In the table layout the status, priority and dates of an issue the reader may change are buttons that open the property's
 * popup at the cell (ADR 0198). They are reached with the arrow keys from the title (listKeys.ts) and are no Tab stops, so
 * a row keeps its three; the row's menu has the same popups.
 */
function Row({ issue: listed, index, names, properties, fields, blocked, grouped, parents, selection, backlog, table }: {
  issue: Issue; index: number; names: Names; properties: Column[]; fields: FieldDefinition[]; blocked: boolean; grouped: boolean; parents: Map<string, Issue>;
  selection: Selection | undefined; backlog: BacklogRows | undefined; table: Table | undefined;
}) {
  const route = useRoute();
  const move = backlog?.move;
  const reorder = backlog?.reorder;
  // In the table layout a narrow list draws no checkbox until something is selected (lists.css), so the menu starts a selection.
  const picked = selection?.selected.has(listed.id);
  const menu = useIssueMenu(listed, [
    ...(move ? [{ label: "Move to board", run: () => { move(listed); } }] : []),
    ...(table && selection ? [{ label: picked ? "Deselect" : "Select", run: () => { selection.onSelect([listed.id], !picked); } }] : []),
  ]);
  // With a value just chosen in it, until the list has read it.
  const issue = menu.shown ?? listed;
  const editable = useMay(issue.projectId).edit && table !== undefined;
  // Under a mouse, or with the focus in it: only then is there something to press where a value is not set.
  const [hovered, setHovered] = useState(false);
  const [focused, setFocused] = useState(false);
  const types = names.typesOf(issue.projectId);
  const status = workflowStatus(types, issue);
  const has = (column: Column) => properties.includes(column);
  const target = { ...route, issue: issue.key };
  const children = issue.childCounts;
  const parent = issue.parentId ? parents.get(issue.parentId) : undefined;
  const shows = (column: TableColumn) => table?.columns.includes(column);
  const excerpt = table ? excerptOf(issue) : "";
  const milestone = table?.milestone(issue.milestoneId);
  const creator = table && issue.creatorId ? names.person(issue.creatorId) : undefined;
  const fieldTexts = table ? fields.flatMap((field): [FieldDefinition, string][] => { const text = fieldValueText(issue, field.id, names); return text ? [[field, text]] : []; }) : [];
  const priority = priorityLabel[issue.priority] ?? issue.priority;
  const late = isLate(issue, status);
  /** A property's cell: its value, for those who may change it a button that opens the property's popup. */
  const cell = (property: Property, value: ReactNode, tooltip?: string) => {
    if (!editable) return value || null;
    const open = menu.editing === property;
    const empty = unset[property];
    if (!value && !(empty && (hovered || focused || open))) return null;
    // Pressed again while its popup is open it closes it, which the browser does for the popup's own button (popoverTarget).
    return <button type="button" className={value ? "cell-value" : "cell-value unset"} data-edit={property} tabIndex={-1} aria-haspopup="dialog" aria-expanded={open} popoverTarget={open ? menu.popup : undefined} draggable={false}
      {...tip(value ? tooltip : empty?.name)} onClick={(event) => {
        if (open) return;
        // The press that opens it must not also reach the popup by the button it now has, which would close it.
        event.preventDefault();
        menu.edit(property, event.currentTarget);
      }}>
      {value || <>{empty?.icon}<span className="visually-hidden">{empty?.name}</span></>}<span className="visually-hidden">, {issue.key}</span></button>;
  };
  const keyboard = (event: KeyboardEvent) => {
    if (!backlog || !event.altKey || (event.key !== "ArrowUp" && event.key !== "ArrowDown")) return;
    event.preventDefault();
    if (reorder) reorder(issue.id, index + (event.key === "ArrowUp" ? -1 : 1));
    else if (move) announce("The backlog can’t be reordered while it is sorted or filtered.", { failure: true });
  };
  // While a row is dragged it is dimmed, and the row under the pointer shows a line at the edge the drop goes to: above
  // it over its upper half, below it over its lower half (R02b-11). The attributes are set on the elements, not kept in state.
  const half = (event: DragEvent) => { const box = event.currentTarget.getBoundingClientRect(); return event.clientY < box.top + box.height / 2 ? "before" : "after"; };
  const drag = reorder && {
    draggable: true,
    onDragStart: (event: DragEvent) => {
      // The portalled menu and dialogs bubble here through React; only the row itself drags.
      if (!event.currentTarget.contains(event.target as Node)) return;
      event.dataTransfer.setData("text/plain", issue.id);
      event.dataTransfer.effectAllowed = "move";
      dragged = { id: issue.id, index };
      event.currentTarget.setAttribute("data-dragging", "");
    },
    onDragOver: (event: DragEvent) => {
      event.preventDefault();
      if (!dragged || dragged.id === issue.id) return;
      const edge = half(event);
      if (event.currentTarget.getAttribute("data-drop") === edge) return;
      clearDrop();
      event.currentTarget.setAttribute("data-drop", edge);
    },
    onDragLeave: (event: DragEvent) => { if (!event.currentTarget.contains(event.relatedTarget as Node | null)) event.currentTarget.removeAttribute("data-drop"); },
    onDragEnd: (event: DragEvent) => { dragged = undefined; event.currentTarget.removeAttribute("data-dragging"); clearDrop(); },
    onDrop: (event: DragEvent) => {
      event.preventDefault();
      clearDrop();
      const id = event.dataTransfer.getData("text/plain");
      if (!id || id === issue.id) return;
      const to = dropIndex(dragged?.id === id ? dragged.index : undefined, index, half(event));
      if (to !== dragged?.index) reorder(id, to);
    },
  };
  return <li className="issue-row" data-issue={issue.id} aria-label={`${issue.key} ${issue.title}, ${names.status(issue)}`} {...menu.contextProps} {...drag}
    {...editable && { onPointerEnter: (event: PointerEvent) => { if (event.pointerType === "mouse") setHovered(true); }, onPointerLeave: () => { setHovered(false); },
      onFocus: () => { setFocused(true); }, onBlur: (event: FocusEvent) => { if (!event.currentTarget.contains(event.relatedTarget)) setFocused(false); } }}
    onClick={rowClick(() => { navigate(target); })}>
    {selection ? <label className="row-check"><input type="checkbox" aria-label={`Select ${issue.key}`} checked={selection.selected.has(issue.id)}
      onChange={(event) => { selection.onSelect([issue.id], event.target.checked); }} /></label>
      // A table that selects nothing (a saved list view) keeps the gutter, so that its columns stand where the Issues page's do.
      : table && <span className="row-gutter" aria-hidden="true" />}
    <span className="row-priority">{has("priority") && cell("priority", issue.priority !== "none" && <span className={`priority-${issue.priority}`} {...tip(`Priority: ${priority}`)}>
      <PriorityIcon priority={issue.priority} /><span className="visually-hidden">Priority: {priority}</span></span>)}</span>
    {/* Table layout (ADR 0183): the key, the title over the description's first words, then one column a property. */}
    {table && <code className="row-key">{issue.key}</code>}
    {table && <span className="row-main">
      <span className="row-title">
        <a href={href(target)} {...cut(issue.title)} draggable={reorder ? false : undefined} onClick={(event) => { follow(event, target); }} onKeyDown={keyboard}
          aria-describedby={reorder ? "backlog-help" : undefined} aria-keyshortcuts={reorder ? "Alt+ArrowUp Alt+ArrowDown" : undefined}>{issue.title}</a>
        {blocked && issue.blocked && <BlockedBadge />}
        {children && children.total > 0 && <span className="row-children" {...tip("Sub-issues done")}>
          {children.done}/{children.total}<span className="visually-hidden"> sub-issues done</span></span>}
        <Checklist checklist={issue.checklist} />
      </span>
      {/* Where the list is too narrow for columns (lists.css), this line stands in for them: the key, then what is set. */}
      <span className="row-fold">
        <span className="row-sub">
        <code className="row-key">{issue.key}</code>
        {shows("status") && <span className="row-lozenge"><IssueStatus types={types} issue={issue} /></span>}
        {shows("type") && issue.type !== "task" && <span className="row-type"><TypeLabel types={types} type={issue.type} /></span>}
        {shows("project") && <span className="row-project"><span className="visually-hidden">Project: </span>{names.project(issue.projectId)}</span>}
        {parent && <span className="row-parent"><span className="visually-hidden">Parent: </span>{parent.key}</span>}
        {shows("labels") && issue.labelIds.length > 0 && <span className="row-labels"><LabelChips names={issue.labelIds.map(names.label)} limit={3} /></span>}
        {milestone && <span className="row-milestone"><NavIcon name="milestones" /><span className="visually-hidden">Milestone: </span>{milestone}</span>}
        <span className="row-touched">Updated {ago(issue.updatedAt)}</span>
        </span>
        {/* The dates and avatars of `.row-meta`, which a narrow list hides: at the line's end, never dropped. */}
        <span className="row-fold-meta">
          {has("start-date") && issue.startDate && <span><span className="row-date-name">Start </span><DateText value={issue.startDate} /></span>}
          {has("due-date") && issue.dueDate && <span className={late ? "row-due overdue" : undefined}>{late && <NavIcon name="clock" />}<span className="visually-hidden">{late ? "Overdue, due: " : "Due: "}</span><DateText value={issue.dueDate} tooltip={late ? "Overdue, due" : undefined} /></span>}
          {has("assignees") && issue.assigneeIds.length > 0 && <Avatars names={issue.assigneeIds.map(names.person)} full={issue.assigneeIds.map(names.fullName)} limit={2} beside />}
        </span>
      </span>
      {/* Custom fields shown as properties have columns only on a wide list (lists.css): where those are dropped, the ones
          this issue has a value for take the description's line, each with its name (R02b-10). */}
      {fieldTexts.length > 0 && <span className="row-fields">{fieldTexts.map(([field, text]) =>
        <span key={field.id} className="row-field"><span className="row-field-name">{field.definition.name}: </span>{text}</span>)}</span>}
      {excerpt && <span className="row-excerpt">{excerpt}</span>}
    </span>}
    {table && shows("project") && <span className="t-cell t-project" {...cut(names.project(issue.projectId))}><span className="visually-hidden">Project: </span>{names.project(issue.projectId)}</span>}
    {table && shows("type") && <span className="t-cell t-type">{issue.type !== "task" && <TypeLabel types={types} type={issue.type} />}</span>}
    {table && shows("status") && <span className="t-cell t-status row-lozenge">{cell("status", <><span className="visually-hidden">Status: </span><IssueStatus types={types} issue={issue} /></>, "Set status…")}</span>}
    {table && shows("parent") && <span className="t-cell t-parent" {...(parent ? tip(`Parent issue: ${parent.title}`) : {})}>{parent && <><span className="visually-hidden">Parent: </span>{parent.key}</>}</span>}
    {table && shows("labels") && <span className="t-cell t-labels row-labels">{issue.labelIds.length > 0 && <LabelChips names={issue.labelIds.map(names.label)} limit={2} />}</span>}
    {table && shows("milestone") && <span className="t-cell t-milestone" {...(milestone ? cut(milestone) : {})}>{milestone && <><span className="visually-hidden">Milestone: </span>{milestone}</>}</span>}
    {table && fields.map((field) => {
      const text = fieldTexts.find(([item]) => item.id === field.id)?.[1];
      return <span key={field.id} className="t-cell t-field" {...(text ? cut(text) : {})}>{text && <><span className="visually-hidden">{field.definition.name}: </span>{text}</>}</span>;
    })}
    {/* Two lines (ADR 0165): the title leads; under it, quieter, the key, status, type, the title's context, labels and fields. */}
    {!table && <span className="row-main">
      <span className="row-title">
        <a href={href(target)} {...cut(issue.title)} draggable={reorder ? false : undefined} onClick={(event) => { follow(event, target); }} onKeyDown={keyboard}
          aria-describedby={reorder ? "backlog-help" : undefined} aria-keyshortcuts={reorder ? "Alt+ArrowUp Alt+ArrowDown" : undefined}>{issue.title}</a>
        {blocked && issue.blocked && <BlockedBadge />}
      </span>
      <span className="row-sub">
        <code className="row-key">{issue.key}</code>
        {/* Inside a status group the header names the status, so the row draws none; the row's label still reads it. */}
        {has("status") && !(grouped && status) && <span className="row-lozenge"><IssueStatus types={types} issue={issue} /></span>}
        {has("type") && issue.type !== "task" && <span className="row-type"><TypeLabel types={types} type={issue.type} /></span>}
        {parent && <span className="row-parent" {...tip("Parent issue")}><span className="visually-hidden">Parent: </span>{parent.key}</span>}
        {children && children.total > 0 && <span className="row-children" {...tip("Sub-issues done")}>
          {children.done}/{children.total}<span className="visually-hidden"> sub-issues done</span></span>}
        <Checklist checklist={issue.checklist} />
        {has("labels") && issue.labelIds.length > 0 && <span className="row-labels"><LabelChips names={issue.labelIds.map(names.label)} limit={3} fit /></span>}
        {fields.map((field) => {
          const text = fieldValueText(issue, field.id, names);
          return text && <span key={field.id} className="row-field" {...tip(field.definition.name)}><span className="visually-hidden">{field.definition.name}: </span>{text}</span>;
        })}
      </span>
    </span>}
    {/* Each shown property keeps its slot, empty or not, so dates and avatars line up down the list (BRD-09); a row with none hides it. */}
    <span className="row-meta">
      {has("start-date") && <span className="row-start">{cell("start", issue.startDate && <><span className="visually-hidden row-date-name">Start: </span><DateText value={issue.startDate} /></>)}</span>}
      {has("due-date") && <span className={late ? "row-due overdue" : "row-due"}>{cell("due", issue.dueDate && <>{late && <NavIcon name="clock" />}<span className="visually-hidden row-date-name">{late ? "Overdue, due: " : "Due: "}</span><DateText value={issue.dueDate} tooltip={late ? "Overdue, due" : undefined} /></>)}</span>}
      {has("updated-at") && <span className="row-updated"><span className="visually-hidden row-date-name">Updated: </span><DateText value={issue.updatedAt} /></span>}
      {has("assignees") && (issue.assigneeIds.length > 0
        ? <Avatars names={issue.assigneeIds.map(names.person)} full={issue.assigneeIds.map(names.fullName)} /> : <span className="row-people" />)}
    </span>
    {table && <span className="t-cell t-age" {...tip(`Updated ${ago(issue.updatedAt)}`)}><span className="visually-hidden">Updated </span>{age(issue.updatedAt)}</span>}
    {table && <span className="t-cell t-age t-created" {...tip(`Created ${ago(issue.createdAt)}${creator ? ` by ${creator}` : ""}`)}><span className="visually-hidden">Created </span>{age(issue.createdAt)}</span>}
    {move && <button type="button" className="quiet row-move" disabled={backlog.busy} onClick={() => { move(issue); }}>
      Move to board<span className="visually-hidden"> {issue.key}</span></button>}
    {menu.trigger}{menu.element}
  </li>;
}

/**
 * Creates an issue in the project and brings it to `target` by the route the server gives (ADR 0179): a direct move with
 * open transitions, else the shortest run of defined transitions whose rules pass, which enters Done and Canceled only at
 * its end. Without a route the issue stays where it was made. Returns the issue and, when it did not get there, why.
 */
async function createIn(workspace: string, project: Project, title: string, target: WorkflowStatus) {
  let issue = data(await api.POST("/workspaces/{workspace}/issues", {
    params: { path: { workspace }, header: { "Idempotency-Key": requestKey() } }, body: { projectId: project.id, title },
  }));
  const go = async (move: { toStatus: string } | { transitionId: string }) => {
    issue = data(await api.POST("/workspaces/{workspace}/issues/{issue}/transition", {
      params: { path: { workspace, issue: issue.id }, header: { "If-Match": versionTag(issue.version), "Idempotency-Key": requestKey() } }, body: move,
    }));
  };
  try {
    if (issue.status === target.id) return { issue, stopped: undefined };
    const offered = data(await api.GET("/workspaces/{workspace}/issues/{issue}/transitions", { params: { path: { workspace, issue: issue.id }, query: { to: target.id } } }));
    if (offered.directStatuses?.includes(target.id)) {
      await go({ toStatus: target.id });
      return { issue, stopped: undefined };
    }
    const { steps, unmetRules } = offered.route ?? { steps: [] };
    for (const step of steps) await go({ transitionId: step.id });
    if (steps.length > 0) return { issue, stopped: undefined };
    const reasons = ruleReasons({ ...(unmetRules && { unmetRules }) });
    return { issue, stopped: reasons ? `it can’t go on to ${target.name} yet: ${reasons}.` : `no transition of its workflow leads from there to ${target.name}.` };
  } catch (error) {
    return { issue, stopped: `it can’t go on to ${target.name}: ${message(error)}` };
  }
}

/** The inline title field of a group's "+" (ADR 0084): Enter creates the issue in the group's status, Escape closes. */
function QuickAdd({ project, group, onClose, onCreated }: {
  project: Project; group: RowGroup & { status: WorkflowStatus }; onClose: () => void; onCreated?: ((issue: Issue) => void) | undefined;
}) {
  const { workspace } = useScope();
  const refresh = useRefresh();
  const action = useAction();
  const [title, setTitle] = useState("");
  // The project's own, not the names of the issues shown: there are none in a new project.
  const types = useProjectTypes(project.id).data;
  return <Form className="row-add" action={action} fieldset={false} submit={() => {
    void action.run(async () => {
      const { issue, stopped } = await createIn(workspace, project, title.trim(), group.status);
      onCreated?.(issue);
      await refresh();
      const where = statusName(types, issue);
      announce(stopped ? `Created ${issue.key} in ${where}; ${stopped}` : `Created ${issue.key} in ${where}.`, { failure: Boolean(stopped) });
      onClose();
    });
  }}>
    <input aria-label={`New issue in ${group.label}`} placeholder="Issue title" value={title} required maxLength={500} autoFocus disabled={action.busy}
      onChange={(event) => { setTitle(event.target.value); }}
      onKeyDown={(event) => { if (event.key === "Escape") { event.preventDefault(); event.stopPropagation(); onClose(); } }} />
    <FormError />
  </Form>;
}

/** A status group's own next page (the Issues page): how many issues it has not loaded yet, and how to load them. */
export type GroupMore = { remaining: number; page: number; busy: boolean; load: () => void };

function Group({ group, grouping, count, loadedOnly = false, collapsed, onToggle, project, children, selection, gutter, onCreated, more, note }: {
  /** The slot of the checkboxes is there although nothing can be selected (the table layout). */
  gutter: boolean;
  group: RowGroup; grouping: Grouping; count: number; loadedOnly?: boolean | undefined; collapsed: boolean; onToggle: () => void; project?: Project | undefined; children: ReactNode; selection: Selection | undefined;
  onCreated?: ((issue: Issue) => void) | undefined; more?: GroupMore | undefined; note?: string | undefined;
}) {
  const id = useId();
  const add = useRef<HTMLButtonElement>(null);
  const rows = useRef<HTMLUListElement>(null);
  const [adding, setAdding] = useState(false);
  // After Show more, focus moves to the first issue it loaded, since the button may be gone (nothing left to load).
  const next = useRef<{ from: number; focus: () => void }>(undefined);
  const loaded = group.issues.length;
  useEffect(() => {
    if (!next.current || loaded <= next.current.from) return;
    next.current.focus();
    next.current = undefined;
  }, [loaded]);
  const all = selection !== undefined && group.issues.length > 0 && group.issues.every((issue) => selection.selected.has(issue.id));
  const status = group.status;
  const category = group.category;
  const byStatus = grouping === "status";
  const priority = grouping === "priority" ? group.key as Issue["priority"] : undefined;
  return <section className="view-group issue-group" aria-label={group.label} data-folded={collapsed && count > 0 ? "" : undefined}>
    <div className="group-head">
      {selection && group.issues.length > 0 && <label className="row-check"><input type="checkbox" aria-label={`Select all in ${group.label}`} checked={all}
        onChange={(event) => {
          // Nothing is selected out of sight: a folded group opens to show what was picked (P07-006).
          if (event.target.checked && collapsed) onToggle();
          selection.onSelect(group.issues.map((issue) => issue.id), event.target.checked);
        }} /></label>}
      {/* An empty group keeps the checkbox's slot, so every group's name starts at the same place (A17-10). */}
      {(selection ? group.issues.length === 0 : gutter) && <span className={selection ? "row-check" : "row-gutter"} aria-hidden="true" />}
      <h3><button type="button" className="quiet group-toggle" aria-expanded={!collapsed} aria-controls={id} onClick={onToggle}>
        {/* The mark of what the group is: its status or its priority. A status group without one keeps the slot, so the names of a
            list's groups start at one edge; the groups of a grouping that has no marks have no slot either (REV2-3). */}
        <NavIcon name="expand" />{category ? <span className={`row-status status-${category}`}><StatusIcon category={category} /></span>
          : priority ? <span className={`group-mark priority-${priority}`}><PriorityIcon priority={priority} /></span>
          : byStatus && <span className="group-mark" />}
        <span>{group.label}</span> {loadedOnly
          // Groups of a list still loading count only what has loaded: the header says so (A06-7).
          ? <span className="count" {...tip("Counts the loaded issues only. Load more to count the rest.")}>{count} loaded</span>
          : <span className="count">{count}</span>}
        {note && <> <span className="count">({note})</span></>}
      </button></h3>
      {project && status && !note && <button ref={add} type="button" className="quiet group-add" {...tip(`New issue in ${group.label}`)} aria-expanded={adding}
        onClick={() => { if (!adding && collapsed) onToggle(); setAdding(!adding); }}><NavIcon name="plus" /><span className="visually-hidden">New issue in {group.label}</span></button>}
    </div>
    {adding && project && status && <QuickAdd project={project} group={{ ...group, status }} onCreated={onCreated}
      onClose={() => { setAdding(false); add.current?.focus(); }} />}
    {!collapsed && <ul ref={rows} id={id} className="issue-rows">{children}</ul>}
    {!collapsed && more && more.remaining > 0 && <button type="button" className="quiet group-more" disabled={more.busy}
      onClick={() => {
        next.current = { from: loaded, focus: focusNext(() => rows.current?.querySelectorAll(":scope > li .row-title > a")[loaded]) };
        more.load();
      }}>
      {more.busy ? "Loading…" : `Show ${String(Math.min(more.page, more.remaining))} more`}<span className="visually-hidden"> in {group.label}</span></button>}
  </section>;
}

/** The issues by status category; those whose category could not be read come last, or stand in no group when that is all of them. */
export function inCategories(issues: Issue[], categoryOf: (issue: Issue) => Category | undefined): RowGroup[] {
  const groups: RowGroup[] = Object.entries(categoryLabel).map(([category, name], order) => ({ key: category, label: name, category: category as Category, order,
    issues: issues.filter((issue) => categoryOf(issue) === category) })).filter((group) => group.issues.length > 0);
  const unread = issues.filter((issue) => !categoryOf(issue));
  return unread.length === 0 ? groups : [...groups, { key: "unread", label: groups.length > 0 ? statusUnread : "", order: 9999, issues: unread }];
}

/**
 * Issues as rows (ADR 0084), shared by the project's Issues page, saved list views, My issues and All issues (as a table), and
 * by an epic's children and My work (as two-line rows). Grouped client-side like the table; inside a status grouping a row draws no status (its header names it), with counted,
 * collapsible headers (collapsed state per device; the `closed` categories, Done and Canceled by default, collapsed at
 * first). `categories` groups a status grouping by status category. With `project`, each status group has a "+" that
 * adds an issue in its status, and `statuses` adds empty groups for them. `backlog` shows the Backlog mode's one group.
 * A header counts the group's loaded issues unless `counts` (by group key) has its full count; with `partial` (more pages to
 * load) such a loaded-only count reads "n loaded". `more` (by group key) gives a group its own "Show n more" at its foot.
 * `notes` (by group key) says something about a group after its count. `onCreated` hears of each issue a "+" adds.
 */
export function IssueRows({ issues, properties = rowColumns, fieldColumns, grouping = "none", groupFieldId, label, selection, blocked = true, project, statuses,
  closed = ["done", "canceled"], categories = false, backlog, counts, partial = false, more, notes, onCreated, onShown, severalProjects = false, layout = "rows" }: {
  issues: Issue[]; properties?: Column[] | undefined; fieldColumns?: string[] | undefined; grouping?: Grouping | undefined; groupFieldId?: string | undefined; label?: string | undefined;
  selection?: Selection | undefined; blocked?: boolean | undefined; project?: Project | undefined; statuses?: WorkflowStatus[] | undefined;
  closed?: Category[] | undefined; categories?: boolean | undefined; backlog?: BacklogRows | undefined; counts?: Record<string, number> | undefined;
  partial?: boolean | undefined; more?: Record<string, GroupMore> | undefined; notes?: Record<string, string> | undefined; onCreated?: ((issue: Issue) => void) | undefined;
  /** The issues come from several projects: the table then has a Project column, unless it is grouped by it. */
  severalProjects?: boolean | undefined;
  /** Hears which issues have a row on the page, whenever that changes: those in collapsed groups have none. */
  onShown?: ((ids: string[]) => void) | undefined;
  /** "table" (ADR 0183; the project's Issues page, saved list views, My issues and All issues, ADR 0198): one column a property under a header row, the description under the title. */
  layout?: "rows" | "table" | undefined;
}) {
  const names = useNames(issues);
  const fields = shownFields(fieldColumns, names);
  const [stored, setStored] = usePreference("issue-groups", "{}");
  const toggled = ((): Record<string, boolean> => { try { return JSON.parse(stored) as Record<string, boolean>; } catch { return {}; } })();
  const parents = new Map(issues.map((issue) => [issue.id, issue]));
  const tabled = layout === "table";
  const milestoneNames = new Map(useMilestonesOf(tabled ? [...new Set(issues.map((issue) => issue.projectId))] : []).flatMap((query) => query.data ?? []).map((item) => [item.id, item.name]));
  const byStatus = grouping === "status" || Boolean(backlog);
  // A column is drawn when its property is shown and some listed issue has a value for it, so a project that uses no labels or milestones gets no empty columns.
  const used: Record<TableColumn, boolean> = {
    project: severalProjects && grouping !== "project",
    type: properties.includes("type") && issues.some((issue) => issue.type !== "task"),
    status: properties.includes("status") && !byStatus,
    parent: issues.some((issue) => issue.parentId && parents.has(issue.parentId)),
    labels: properties.includes("labels") && issues.some((issue) => issue.labelIds.length > 0),
    // From the issues alone: the names come later, and a column that appeared with them would push the others aside (R02-8).
    milestone: issues.some((issue) => issue.milestoneId),
  };
  const table: Table | undefined = tabled ? { columns: (Object.keys(tableLabel) as TableColumn[]).filter((column) => used[column]), milestone: (id) => id ? milestoneNames.get(id) : undefined } : undefined;
  const showing = (column: Column) => properties.includes(column);
  // The header row names the columns for sighted readers; each cell already carries its property's name for assistive tech.
  const head = table && issues.length > 0 && <div className="issue-row row-table-head" aria-hidden="true">
    <span className={selection ? "row-check" : "row-gutter"} /><span className="row-priority" /><span className="row-key">Key</span><span className="row-main">Title</span>
    {table.columns.map((column) => <span key={column} className={`t-cell t-${column}`}>{tableLabel[column]}</span>)}
    {fields.map((field) => <span key={field.id} className="t-cell t-field">{field.definition.name}</span>)}
    <span className="row-meta">
      {showing("start-date") && <span className="row-start">Start</span>}{showing("due-date") && <span className="row-due">Due</span>}
      {showing("updated-at") && <span className="row-updated">Updated on</span>}{showing("assignees") && <span className="row-people">Assignees</span>}
    </span>
    <span className="t-cell t-age">Updated</span><span className="t-cell t-age t-created">Created</span>
    {backlog?.move && <span className="row-move-slot" />}<span className="t-menu" />
  </div>;
  const position = (status: WorkflowStatus | undefined) => status ? rank[status.category] * 1000 + Math.max(0, statuses?.findIndex((item) => item.id === status.id) ?? 0) : 9999;
  // Without the project's workflows nothing says which category a status is in: such issues are not called backlog (REV1-3).
  const categoryOf = (issue: Issue) => names.typesOf(issue.projectId) ? workflowStatus(names.typesOf(issue.projectId), issue)?.category ?? "backlog" : undefined;
  const groups: RowGroup[] = backlog ? [{ key: `backlog:${project?.id ?? ""}`, label: "Backlog", issues, status: backlog.status, category: "backlog", order: 0 }]
    : categories ? inCategories(issues, categoryOf)
    : groupsOf(issues, grouping, names, names.fields.find((field) => field.id === groupFieldId)).map((group, at) => {
      const first = group.issues[0];
      const status = grouping === "status" && first ? workflowStatus(names.typesOf(first.projectId), first) : undefined;
      return { ...group, status, category: status?.category, order: grouping === "status" ? position(status) : at };
    });
  if (grouping === "status" && project && !backlog) {
    for (const status of statuses ?? []) {
      const key = `${project.id}:${status.id}`;
      if (!groups.some((group) => group.key === key)) groups.push({ key, label: status.name, issues: [], status, category: status.category, order: position(status) });
    }
  }
  groups.sort((a, b) => a.order - b.order);
  const row = (issue: Issue, index: number) => <Row key={issue.id} issue={issue} index={index} names={names} properties={properties} fields={fields} blocked={blocked}
    grouped={byStatus} parents={parents} selection={selection} backlog={backlog} table={table} />;
  const selecting = selection && selection.selected.size > 0 ? "" : undefined;
  // Lists with more than one date fold their dates under the title much earlier (lists.css, P07-001).
  const dates = properties.includes("start-date") || properties.includes("updated-at") ? "" : undefined;
  const moves = backlog?.move ? "" : undefined;
  // The table's Updated age gives way to the Updated date while that property is shown (R02-19).
  const updated = table && properties.includes("updated-at") ? "" : undefined;
  const keyOf = (group: RowGroup) => backlog ? group.key : `${grouping}:${group.key}`;
  const folded = (group: RowGroup) => toggled[keyOf(group)] ?? (!backlog && group.category !== undefined && closed.includes(group.category));
  const flat = groups.length === 1 && !groups[0]?.label;
  const shown = [...new Set(groups.filter((group) => flat || !folded(group)).flatMap((group) => group.issues.map((issue) => issue.id)))].join(" ");
  useEffect(() => { onShown?.(shown ? shown.split(" ") : []); }, [shown, onShown]);
  // Where each issue stands now, for what is said after a change made in its row.
  const standing = useRef<{ place: Place; ids: Set<string> }[]>([]);
  useLayoutEffect(() => { standing.current = groups.map((group) => ({ place: { group: group.label, folded: !flat && folded(group) }, ids: new Set(group.issues.map((issue) => issue.id)) })); });
  useLayoutEffect(() => () => { standing.current = []; }, []);
  const places = useCallback((id: string) => standing.current.flatMap(({ place, ids }) => ids.has(id) ? [place] : []), []);
  const attributes = { className: "issue-list", "data-layout": table && "table", "data-selecting": selecting, "data-dates": dates, "data-moves": moves, "data-updated": updated, "data-projects": used.project && table ? "" : undefined };
  if (flat) {
    return <ListPlaces value={places}><div {...attributes}>{head}<ul className="issue-rows" aria-label={label ?? "Issues"}>{groups[0]?.issues.map(row)}</ul></div></ListPlaces>;
  }
  return <ListPlaces value={places}><div {...attributes}>
    {head}
    {groups.map((group) => {
      const collapsed = folded(group);
      return <Group key={group.key} group={group} grouping={backlog ? "status" : grouping} count={counts?.[group.key] ?? group.issues.length} loadedOnly={partial && counts?.[group.key] === undefined} collapsed={collapsed} project={project} selection={selection} gutter={table !== undefined} onCreated={onCreated} more={more?.[group.key]} note={notes?.[group.key]}
        onToggle={() => { setStored(JSON.stringify({ ...toggled, [keyOf(group)]: !collapsed })); }}>{group.issues.map(row)}</Group>;
    })}
  </div></ListPlaces>;
}
