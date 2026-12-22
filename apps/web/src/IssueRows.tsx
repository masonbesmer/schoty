import { NavIcon, PriorityIcon, StatusIcon } from "@schoty/design-tokens";
import { useEffect, useId, useRef, useState, type DragEvent, type KeyboardEvent, type ReactNode } from "react";
import { announce } from "./announce.tsx";
import { api, data, message, requestKey, versionTag } from "./api.ts";
import { Checklist, Form, FormError, useAction } from "./forms.tsx";
import { Avatars, BlockedBadge, DateText, IssueStatus, LabelChips, TypeLabel } from "./Badges.tsx";
import { useIssueMenu } from "./IssueMenu.tsx";
import { fieldValueText, shownFields, useNames, type Selection } from "./IssueTable.tsx";
import { groupIssues, type FieldDefinition, type Grouping } from "./grouping.ts";
import { rowColumns, type Column } from "./display.ts";
import { isLate, priorityLabel, useRefresh, useScope, workflowStatus, type Issue, type Project, type WorkflowStatus } from "./issues.ts";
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

const rank: Record<Category, number> = { backlog: 0, todo: 1, active: 2, done: 3, canceled: 4 };
export const categoryLabel: Record<Category, string> = { backlog: "Backlog", todo: "To do", active: "In progress", done: "Done", canceled: "Canceled" };

/** A status as its category icon, named for assistive tech and the tooltip: the group or column header names it (ADR 0084). */
export function StatusMark({ status }: { status: WorkflowStatus }) {
  return <span className={`row-status status-${status.category}`} {...tip(status.name)}><StatusIcon category={status.category} /><span className="visually-hidden">{status.name}</span></span>;
}

/**
 * One issue as two lines (ADR 0084, 0165): the priority, then the title over a quieter line of key, status, type, the
 * title's context and only the properties that are set, then dates and avatars on the right, and the actions menu.
 * Empty values draw nothing. Its label reads key, title and status.
 */
function Row({ issue, index, names, properties, fields, blocked, grouped, parents, selection, backlog }: {
  issue: Issue; index: number; names: Names; properties: Column[]; fields: FieldDefinition[]; blocked: boolean; grouped: boolean; parents: Map<string, string>;
  selection: Selection | undefined; backlog: BacklogRows | undefined;
}) {
  const route = useRoute();
  const move = backlog?.move;
  const reorder = backlog?.reorder;
  const menu = useIssueMenu(issue, move ? [{ label: "Move to board", run: () => { move(issue); } }] : []);
  const types = names.typesOf(issue.projectId);
  const status = workflowStatus(types, issue);
  const has = (column: Column) => properties.includes(column);
  const target = { ...route, issue: issue.key };
  const children = issue.childCounts;
  const parent = issue.parentId && parents.get(issue.parentId);
  const priority = priorityLabel[issue.priority] ?? issue.priority;
  const late = isLate(issue, status);
  const keyboard = (event: KeyboardEvent) => {
    if (!backlog || !event.altKey || (event.key !== "ArrowUp" && event.key !== "ArrowDown")) return;
    event.preventDefault();
    if (reorder) reorder(issue.id, index + (event.key === "ArrowUp" ? -1 : 1));
    else if (move) announce("The backlog can’t be reordered while it is sorted or filtered.");
  };
  const drag = reorder && {
    draggable: true,
    onDragStart: (event: DragEvent) => {
      // The portalled menu and dialogs bubble here through React; only the row itself drags.
      if (!event.currentTarget.contains(event.target as Node)) return;
      event.dataTransfer.setData("text/plain", issue.id);
      event.dataTransfer.effectAllowed = "move";
    },
    onDragOver: (event: DragEvent) => { event.preventDefault(); },
    onDrop: (event: DragEvent) => {
      event.preventDefault();
      const id = event.dataTransfer.getData("text/plain");
      if (id && id !== issue.id) reorder(id, index);
    },
  };
  return <li className="issue-row" data-issue={issue.id} aria-label={`${issue.key} ${issue.title}, ${names.status(issue)}`} {...menu.contextProps} {...drag}
    onClick={rowClick(() => { navigate(target); })}>
    {selection && <label className="row-check"><input type="checkbox" aria-label={`Select ${issue.key}`} checked={selection.selected.has(issue.id)}
      onChange={(event) => { selection.onSelect([issue.id], event.target.checked); }} /></label>}
    <span className="row-priority">{has("priority") && issue.priority !== "none" && <span className={`priority-${issue.priority}`} {...tip(`Priority: ${priority}`)}>
      <PriorityIcon priority={issue.priority} /><span className="visually-hidden">Priority: {priority}</span></span>}</span>
    {/* Two lines (ADR 0165): the title leads; under it, quieter, the key, status, type, the title's context, labels and fields. */}
    <span className="row-main">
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
        {parent && <span className="row-parent" {...tip("Parent issue")}><span className="visually-hidden">Parent: </span>{parent}</span>}
        {children && children.total > 0 && <span className="row-children" {...tip("Child issues done")}>
          {children.done}/{children.total}<span className="visually-hidden"> child issues done</span></span>}
        <Checklist checklist={issue.checklist} />
        {has("labels") && issue.labelIds.length > 0 && <span className="row-labels"><LabelChips names={issue.labelIds.map(names.label)} limit={3} /></span>}
        {fields.map((field) => {
          const text = fieldValueText(issue, field.id, names);
          return text && <span key={field.id} className="row-field" {...tip(field.definition.name)}><span className="visually-hidden">{field.definition.name}: </span>{text}</span>;
        })}
      </span>
    </span>
    {/* Each shown property keeps its slot, empty or not, so dates and avatars line up down the list (BRD-09); a row with none hides it. */}
    <span className="row-meta">
      {has("start-date") && <span className="row-start">{issue.startDate && <><span className="visually-hidden row-date-name">Start: </span><DateText value={issue.startDate} /></>}</span>}
      {has("due-date") && <span className={late ? "row-due overdue" : "row-due"}>{issue.dueDate && <>{late && <NavIcon name="clock" />}<span className="visually-hidden row-date-name">{late ? "Overdue, due: " : "Due: "}</span><DateText value={issue.dueDate} tooltip={late ? "Overdue, due" : undefined} /></>}</span>}
      {has("updated-at") && <span className="row-updated"><span className="visually-hidden row-date-name">Updated: </span><DateText value={issue.updatedAt} /></span>}
      {has("assignees") && (issue.assigneeIds.length > 0
        ? <Avatars names={issue.assigneeIds.map(names.person)} full={issue.assigneeIds.map(names.fullName)} /> : <span className="row-people" />)}
    </span>
    {move && <button type="button" className="quiet row-move" disabled={backlog.busy} onClick={() => { move(issue); }}>
      Move to board<span className="visually-hidden"> {issue.key}</span></button>}
    {menu.trigger}{menu.element}
  </li>;
}

/**
 * Creates an issue in the project and walks it to `target` through the workflow transitions the server offers. A step
 * in between moves forward to a To do or In progress status below the target's category; a Done or Canceled status is
 * only entered by the transition to the target itself, and a Canceled target takes no steps in between. Returns the
 * issue and whether it reached the target.
 */
async function createIn(workspace: string, project: Project, title: string, target: WorkflowStatus) {
  let issue = data(await api.POST("/workspaces/{workspace}/issues", {
    params: { path: { workspace }, header: { "Idempotency-Key": requestKey() } }, body: { projectId: project.id, title },
  }));
  try {
    for (let step = 0; step < 8 && issue.status !== target.id; step++) {
      const offered = data(await api.GET("/workspaces/{workspace}/issues/{issue}/transitions", { params: { path: { workspace, issue: issue.id } } }));
      // Open transitions (ADR 0093): a status no transition reaches is one direct move away.
      if (offered.directStatuses?.includes(target.id)) {
        issue = data(await api.POST("/workspaces/{workspace}/issues/{issue}/transition", {
          params: { path: { workspace, issue: issue.id }, header: { "If-Match": versionTag(issue.version), "Idempotency-Key": requestKey() } },
          body: { toStatus: target.id },
        }));
        break;
      }
      const category = (status: string) => offered.statuses.find((item) => item.id === status)?.category ?? "backlog";
      const level = (status: string) => rank[category(status)];
      const next = offered.items.find((item) => item.to === target.id) ?? (target.category === "canceled" ? undefined : offered.items
        .filter((item) => ["todo", "active"].includes(category(item.to)) && level(item.to) > level(issue.status) && level(item.to) < rank[target.category])
        .sort((a, b) => level(b.to) - level(a.to))[0]);
      if (!next) break;
      issue = data(await api.POST("/workspaces/{workspace}/issues/{issue}/transition", {
        params: { path: { workspace, issue: issue.id }, header: { "If-Match": versionTag(issue.version), "Idempotency-Key": requestKey() } },
        body: { transitionId: next.id, ...(offered.warnings.includes("blocked") && { acknowledgedWarnings: ["blocked"] }) },
      }));
    }
  } catch (error) {
    return { issue, reached: false, reason: message(error) };
  }
  return { issue, reached: issue.status === target.id, reason: "" };
}

/** The inline title field of a group's "+" (ADR 0084): Enter creates the issue in the group's status, Escape closes. */
function QuickAdd({ project, group, names, onClose, onCreated }: {
  project: Project; group: RowGroup & { status: WorkflowStatus }; names: Names; onClose: () => void; onCreated?: ((issue: Issue) => void) | undefined;
}) {
  const { workspace } = useScope();
  const refresh = useRefresh();
  const action = useAction();
  const [title, setTitle] = useState("");
  return <Form className="row-add" action={action} fieldset={false} submit={() => {
    void action.run(async () => {
      const { issue, reached, reason } = await createIn(workspace, project, title.trim(), group.status);
      onCreated?.(issue);
      await refresh();
      const where = names.status(issue);
      announce(reached ? `Created ${issue.key} in ${where}.`
        : `Created ${issue.key} in ${where}: ${group.status.name} can’t be reached from there through the workflow.${reason ? ` ${reason}` : ""}`);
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

function Group({ group, count, loadedOnly = false, names, collapsed, onToggle, project, children, selection, onCreated, more, note }: {
  group: RowGroup; count: number; loadedOnly?: boolean | undefined; names: Names; collapsed: boolean; onToggle: () => void; project?: Project | undefined; children: ReactNode; selection: Selection | undefined;
  onCreated?: ((issue: Issue) => void) | undefined; more?: GroupMore | undefined; note?: string | undefined;
}) {
  const id = useId();
  const add = useRef<HTMLButtonElement>(null);
  const rows = useRef<HTMLUListElement>(null);
  const [adding, setAdding] = useState(false);
  // After Show more, focus moves to the first issue it loaded, since the button may be gone (nothing left to load).
  const focusFrom = useRef<number>(undefined);
  const loaded = group.issues.length;
  useEffect(() => {
    const from = focusFrom.current;
    if (from === undefined || loaded <= from) return;
    rows.current?.querySelectorAll<HTMLAnchorElement>(":scope > li .row-title > a")[from]?.focus();
    focusFrom.current = undefined;
  }, [loaded]);
  const all = selection !== undefined && group.issues.length > 0 && group.issues.every((issue) => selection.selected.has(issue.id));
  const status = group.status;
  const category = group.category;
  return <section className="view-group issue-group" aria-label={group.label}>
    <div className="group-head">
      {selection && group.issues.length > 0 && <label className="row-check"><input type="checkbox" aria-label={`Select all in ${group.label}`} checked={all}
        onChange={(event) => {
          // Nothing is selected out of sight: a folded group opens to show what was picked (P07-006).
          if (event.target.checked && collapsed) onToggle();
          selection.onSelect(group.issues.map((issue) => issue.id), event.target.checked);
        }} /></label>}
      {/* An empty group keeps the checkbox's slot, so every group's name starts at the same place (A17-10). */}
      {selection && group.issues.length === 0 && <span className="row-check" aria-hidden="true" />}
      <h3 aria-level={2}><button type="button" className="quiet group-toggle" aria-expanded={!collapsed} aria-controls={id} onClick={onToggle}>
        <NavIcon name="expand" />{category && <span className={`row-status status-${category}`}><StatusIcon category={category} /></span>}
        <span>{group.label}</span> {loadedOnly
          // Groups of a list still loading count only what has loaded: the header says so (A06-7).
          ? <span className="count" {...tip("Counts the loaded issues only. Load more to count the rest.")}>{count} loaded</span>
          : <span className="count">{count}</span>}
        {note && <> <span className="count">({note})</span></>}
      </button></h3>
      {project && status && !note && <button ref={add} type="button" className="quiet group-add" {...tip(`New issue in ${group.label}`)} aria-expanded={adding}
        onClick={() => { if (!adding && collapsed) onToggle(); setAdding(!adding); }}><NavIcon name="plus" /><span className="visually-hidden">New issue in {group.label}</span></button>}
    </div>
    {adding && project && status && <QuickAdd project={project} group={{ ...group, status }} names={names} onCreated={onCreated}
      onClose={() => { setAdding(false); add.current?.focus(); }} />}
    {!collapsed && <ul ref={rows} id={id} className="issue-rows">{children}</ul>}
    {!collapsed && more && more.remaining > 0 && <button type="button" className="quiet group-more" disabled={more.busy}
      onClick={() => { focusFrom.current = loaded; more.load(); }}>
      {more.busy ? "Loading…" : `Show ${String(Math.min(more.page, more.remaining))} more`}<span className="visually-hidden"> in {group.label}</span></button>}
  </section>;
}

/**
 * Issues as one-line rows (ADR 0084), shared by the project's Issues page, an epic's children, saved list views and
 * My work. Grouped client-side like the table; inside a status grouping a row draws no status (its header names it), with counted,
 * collapsible headers (collapsed state per device; the `closed` categories, Done and Canceled by default, collapsed at
 * first). `categories` groups a status grouping by status category. With `project`, each status group has a "+" that
 * adds an issue in its status, and `statuses` adds empty groups for them. `backlog` shows the Backlog mode's one group.
 * A header counts the group's loaded issues unless `counts` (by group key) has its full count; with `partial` (more pages to
 * load) such a loaded-only count reads "n loaded". `more` (by group key) gives a group its own "Show n more" at its foot.
 * `notes` (by group key) says something about a group after its count. `onCreated` hears of each issue a "+" adds.
 */
export function IssueRows({ issues, properties = rowColumns, fieldColumns, grouping = "none", groupFieldId, label, selection, blocked = true, project, statuses,
  closed = ["done", "canceled"], categories = false, backlog, counts, partial = false, more, notes, onCreated, onShown }: {
  issues: Issue[]; properties?: Column[] | undefined; fieldColumns?: string[] | undefined; grouping?: Grouping | undefined; groupFieldId?: string | undefined; label?: string | undefined;
  selection?: Selection | undefined; blocked?: boolean | undefined; project?: Project | undefined; statuses?: WorkflowStatus[] | undefined;
  closed?: Category[] | undefined; categories?: boolean | undefined; backlog?: BacklogRows | undefined; counts?: Record<string, number> | undefined;
  partial?: boolean | undefined; more?: Record<string, GroupMore> | undefined; notes?: Record<string, string> | undefined; onCreated?: ((issue: Issue) => void) | undefined;
  /** Hears which issues have a row on the page, whenever that changes: those in collapsed groups have none. */
  onShown?: ((ids: string[]) => void) | undefined;
}) {
  const names = useNames(issues);
  const fields = shownFields(fieldColumns, names);
  const [stored, setStored] = usePreference("issue-groups", "{}");
  const toggled = ((): Record<string, boolean> => { try { return JSON.parse(stored) as Record<string, boolean>; } catch { return {}; } })();
  const parents = new Map(issues.map((issue) => [issue.id, issue.key]));
  const position = (status: WorkflowStatus | undefined) => status ? rank[status.category] * 1000 + Math.max(0, statuses?.findIndex((item) => item.id === status.id) ?? 0) : 9999;
  const categoryOf = (issue: Issue) => workflowStatus(names.typesOf(issue.projectId), issue)?.category ?? "backlog";
  const groups: RowGroup[] = backlog ? [{ key: `backlog:${project?.id ?? ""}`, label: "Backlog", issues, status: backlog.status, category: "backlog", order: 0 }]
    : categories ? Object.entries(categoryLabel).map(([category, name], order) => ({ key: category, label: name, category: category as Category, order,
      issues: issues.filter((issue) => categoryOf(issue) === category) })).filter((group) => group.issues.length > 0)
    : groupIssues(issues, grouping, names, names.fields.find((field) => field.id === groupFieldId)).map((group, at) => {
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
    grouped={grouping === "status" || Boolean(backlog)} parents={parents} selection={selection} backlog={backlog} />;
  const selecting = selection && selection.selected.size > 0 ? "" : undefined;
  // Lists with more than one date fold their dates under the title much earlier (lists.css, P07-001).
  const dates = properties.includes("start-date") || properties.includes("updated-at") ? "" : undefined;
  const keyOf = (group: RowGroup) => backlog ? group.key : `${grouping}:${group.key}`;
  const folded = (group: RowGroup) => toggled[keyOf(group)] ?? (!backlog && group.category !== undefined && closed.includes(group.category));
  const flat = groups.length === 1 && !groups[0]?.label;
  const shown = [...new Set(groups.filter((group) => flat || !folded(group)).flatMap((group) => group.issues.map((issue) => issue.id)))].join(" ");
  useEffect(() => { onShown?.(shown ? shown.split(" ") : []); }, [shown, onShown]);
  if (flat) {
    return <div className="issue-list" data-selecting={selecting} data-dates={dates}><ul className="issue-rows" aria-label={label ?? "Issues"}>{groups[0]?.issues.map(row)}</ul></div>;
  }
  return <div className="issue-list" data-selecting={selecting} data-dates={dates}>
    {backlog?.reorder && <p id="backlog-help" className="visually-hidden">Press Alt with the up or down arrow key to move the focused issue in the backlog.</p>}
    {groups.map((group) => {
      const collapsed = folded(group);
      return <Group key={group.key} group={group} count={counts?.[group.key] ?? group.issues.length} loadedOnly={partial && counts?.[group.key] === undefined} names={names} collapsed={collapsed} project={project} selection={selection} onCreated={onCreated} more={more?.[group.key]} note={notes?.[group.key]}
        onToggle={() => { setStored(JSON.stringify({ ...toggled, [keyOf(group)]: !collapsed })); }}>{group.issues.map(row)}</Group>;
    })}
  </div>;
}
