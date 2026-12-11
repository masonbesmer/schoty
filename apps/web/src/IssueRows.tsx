import { NavIcon, PriorityIcon, StatusIcon } from "@schoty/design-tokens";
import { useId, useRef, useState, type ReactNode } from "react";
import { announce } from "./announce.tsx";
import { api, data, message, requestKey, versionTag } from "./api.ts";
import { Alert, Checklist, useAction } from "./forms.tsx";
import { Avatars, BlockedBadge, DateText, IssueStatus, LabelChips, TypeLabel } from "./Badges.tsx";
import { useIssueMenu } from "./IssueMenu.tsx";
import { useNames, type Selection } from "./IssueTable.tsx";
import { groupIssues, type Grouping } from "./grouping.ts";
import { rowColumns, type Column } from "./display.ts";
import { priorityLabel, useRefresh, useScope, workflowStatus, type Issue, type Project, type WorkflowStatus } from "./issues.ts";
import { usePreference } from "./prefs.ts";
import { href, navigate, useRoute } from "./route.ts";

type Names = ReturnType<typeof useNames>;
type RowGroup = { key: string; label: string; issues: Issue[]; status?: WorkflowStatus | undefined; order: number };

const rank: Record<WorkflowStatus["category"], number> = { backlog: 0, todo: 1, active: 2, done: 3, canceled: 4 };

/** A status as its category icon, named for assistive tech and the tooltip: the group header names it (ADR 0084). */
function StatusMark({ status }: { status: WorkflowStatus }) {
  return <span className={`row-status status-${status.category}`} title={status.name}><StatusIcon category={status.category} /><span className="visually-hidden">{status.name}</span></span>;
}

/**
 * One issue on one line (ADR 0084): priority, key, status, title, then only the properties that are set, then dates and
 * avatars on the right, and the actions menu. Empty values draw nothing. Its label reads key, title and status.
 */
function Row({ issue, names, properties, blocked, grouped, parents, selection }: {
  issue: Issue; names: Names; properties: Column[]; blocked: boolean; grouped: boolean; parents: Map<string, string>; selection: Selection | undefined;
}) {
  const route = useRoute();
  const menu = useIssueMenu(issue);
  const types = names.typesOf(issue.projectId);
  const status = workflowStatus(types, issue);
  const has = (column: Column) => properties.includes(column);
  const target = { ...route, issue: issue.key };
  const children = issue.childCounts;
  const parent = issue.parentId && parents.get(issue.parentId);
  const priority = priorityLabel[issue.priority] ?? issue.priority;
  return <li className="issue-row" data-issue={issue.id} aria-label={`${issue.key} ${issue.title}, ${names.status(issue)}`} {...menu.contextProps}>
    {selection && <label className="row-check"><input type="checkbox" aria-label={`Select ${issue.key}`} checked={selection.selected.has(issue.id)}
      onChange={(event) => { selection.onSelect([issue.id], event.target.checked); }} /></label>}
    <span className="row-priority">{has("priority") && issue.priority !== "none" && <span className={`priority-${issue.priority}`} title={`Priority: ${priority}`}>
      <PriorityIcon priority={issue.priority} /><span className="visually-hidden">Priority: {priority}</span></span>}</span>
    <code className="row-key">{issue.key}</code>
    {has("status") && (grouped && status ? <StatusMark status={status} /> : <IssueStatus types={types} issue={issue} />)}
    {has("type") && issue.type !== "task" && <TypeLabel types={types} type={issue.type} iconOnly />}
    <span className="row-title">
      <a href={href(target)} onClick={(event) => { event.preventDefault(); navigate(target); }}>{issue.title}</a>
      {blocked && issue.blocked && <BlockedBadge />}
      {parent && <span className="row-parent" title="Parent issue"><span className="visually-hidden">Parent: </span>{parent}</span>}
      {children && children.total > 0 && <span className="row-children" title="Child issues done">
        {children.done}/{children.total}<span className="visually-hidden"> child issues done</span></span>}
      <Checklist checklist={issue.checklist} />
      {has("labels") && <LabelChips names={issue.labelIds.map(names.label)} limit={3} />}
    </span>
    <span className="row-meta">
      {has("start-date") && issue.startDate && <span className="row-start"><span className="visually-hidden">Start: </span><DateText value={issue.startDate} /></span>}
      {has("due-date") && issue.dueDate && <span className="row-due"><span className="visually-hidden">Due: </span><DateText value={issue.dueDate} /></span>}
      {has("updated-at") && <span><span className="visually-hidden">Updated: </span><DateText value={issue.updatedAt} /></span>}
      {has("assignees") && <Avatars names={issue.assigneeIds.map(names.person)} full={issue.assigneeIds.map(names.fullName)} />}
    </span>
    {menu.trigger}{menu.element}
  </li>;
}

/**
 * Creates an issue in the project and walks it to `target` through the workflow transitions the server offers, each
 * step moving forward by status category. Returns the issue and whether it reached the target.
 */
async function createIn(workspace: string, project: Project, title: string, target: WorkflowStatus) {
  let issue = data(await api.POST("/workspaces/{workspace}/issues", {
    params: { path: { workspace }, header: { "Idempotency-Key": requestKey() } }, body: { projectId: project.id, title },
  }));
  try {
    for (let step = 0; step < 8 && issue.status !== target.id; step++) {
      const offered = data(await api.GET("/workspaces/{workspace}/issues/{issue}/transitions", { params: { path: { workspace, issue: issue.id } } }));
      const level = (status: string) => rank[offered.statuses.find((item) => item.id === status)?.category ?? "backlog"];
      const next = offered.items.find((item) => item.to === target.id) ?? offered.items
        .filter((item) => level(item.to) > level(issue.status) && level(item.to) <= rank[target.category])
        .sort((a, b) => level(b.to) - level(a.to))[0];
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
function QuickAdd({ project, group, names, onClose }: { project: Project; group: RowGroup & { status: WorkflowStatus }; names: Names; onClose: () => void }) {
  const { workspace } = useScope();
  const refresh = useRefresh();
  const action = useAction();
  const [title, setTitle] = useState("");
  return <form className="row-add" onSubmit={(event) => {
    event.preventDefault();
    void action.run(async () => {
      const { issue, reached, reason } = await createIn(workspace, project, title.trim(), group.status);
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
    <Alert>{action.error}</Alert>
  </form>;
}

function Group({ group, names, collapsed, onToggle, project, children, selection }: {
  group: RowGroup; names: Names; collapsed: boolean; onToggle: () => void; project?: Project | undefined; children: ReactNode; selection: Selection | undefined;
}) {
  const id = useId();
  const add = useRef<HTMLButtonElement>(null);
  const [adding, setAdding] = useState(false);
  const all = selection !== undefined && group.issues.length > 0 && group.issues.every((issue) => selection.selected.has(issue.id));
  const status = group.status;
  return <section className="view-group issue-group" aria-label={group.label}>
    <div className="group-head">
      {selection && group.issues.length > 0 && <label className="row-check"><input type="checkbox" aria-label={`Select all in ${group.label}`} checked={all}
        onChange={(event) => { selection.onSelect(group.issues.map((issue) => issue.id), event.target.checked); }} /></label>}
      <h3><button type="button" className="quiet group-toggle" aria-expanded={!collapsed} aria-controls={id} onClick={onToggle}>
        <NavIcon name="expand" />{status && <span className={`row-status status-${status.category}`}><StatusIcon category={status.category} /></span>}
        <span>{group.label}</span> <span className="count">{group.issues.length}</span>
      </button></h3>
      {project && status && <button ref={add} type="button" className="quiet group-add" title={`New issue in ${group.label}`} aria-expanded={adding}
        onClick={() => { setAdding(!adding); }}><NavIcon name="plus" /><span className="visually-hidden">New issue in {group.label}</span></button>}
    </div>
    {adding && project && status && <QuickAdd project={project} group={{ ...group, status }} names={names}
      onClose={() => { setAdding(false); add.current?.focus(); }} />}
    {!collapsed && <ul id={id} className="issue-rows">{children}</ul>}
  </section>;
}

/**
 * Issues as one-line rows (ADR 0084), shared by the project's Issues page, saved list views and My work. Grouped
 * client-side like the table; a status grouping shows the status as an icon in each row, with counted, collapsible
 * headers (collapsed state per device, Done and Canceled collapsed at first). With `project`, each status group has a
 * "+" that adds an issue in its status, and `statuses` adds empty groups for them.
 */
export function IssueRows({ issues, properties = rowColumns, grouping = "none", groupFieldId, label, selection, blocked = true, project, statuses }: {
  issues: Issue[]; properties?: Column[] | undefined; grouping?: Grouping | undefined; groupFieldId?: string | undefined; label?: string | undefined;
  selection?: Selection | undefined; blocked?: boolean | undefined; project?: Project | undefined; statuses?: WorkflowStatus[] | undefined;
}) {
  const names = useNames(issues);
  const [stored, setStored] = usePreference("issue-groups", "{}");
  const toggled = ((): Record<string, boolean> => { try { return JSON.parse(stored) as Record<string, boolean>; } catch { return {}; } })();
  const parents = new Map(issues.map((issue) => [issue.id, issue.key]));
  const position = (status: WorkflowStatus | undefined) => status ? rank[status.category] * 1000 + Math.max(0, statuses?.findIndex((item) => item.id === status.id) ?? 0) : 9999;
  const groups: RowGroup[] = groupIssues(issues, grouping, names, names.fields.find((field) => field.id === groupFieldId)).map((group, at) => {
    const first = group.issues[0];
    const status = grouping === "status" && first ? workflowStatus(names.typesOf(first.projectId), first) : undefined;
    return { ...group, status, order: grouping === "status" ? position(status) : at };
  });
  if (grouping === "status" && project) {
    for (const status of statuses ?? []) {
      const key = `${project.id}:${status.id}`;
      if (!groups.some((group) => group.key === key)) groups.push({ key, label: status.name, issues: [], status, order: position(status) });
    }
  }
  groups.sort((a, b) => a.order - b.order);
  const row = (issue: Issue) => <Row key={issue.id} issue={issue} names={names} properties={properties} blocked={blocked} grouped={grouping === "status"}
    parents={parents} selection={selection} />;
  const selecting = selection && selection.selected.size > 0 ? "" : undefined;
  if (groups.length === 1 && !groups[0]?.label) {
    return <div className="issue-list" data-selecting={selecting}><ul className="issue-rows" aria-label={label ?? "Issues"}>{groups[0]?.issues.map(row)}</ul></div>;
  }
  return <div className="issue-list" data-selecting={selecting}>{groups.map((group) => {
    const key = `${grouping}:${group.key}`;
    const collapsed = toggled[key] ?? (group.status?.category === "done" || group.status?.category === "canceled");
    return <Group key={group.key} group={group} names={names} collapsed={collapsed} project={project} selection={selection}
      onToggle={() => { setStored(JSON.stringify({ ...toggled, [key]: !collapsed })); }}>{group.issues.map(row)}</Group>;
  })}</div>;
}
