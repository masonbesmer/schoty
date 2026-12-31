import { NavIcon, PriorityIcon, StatusIcon } from "@schoty/design-tokens";
import { formatDateTime } from "./time.ts";
import { useQuery } from "@tanstack/react-query";
import { useId, useRef, useState, type ReactNode } from "react";
import { Avatars, DateText, labelTone, TypeLabel } from "./Badges.tsx";
import { CreateIssue } from "./CreateIssue.tsx";
import { shortDate } from "./dates.ts";
import { StatusMark } from "./IssueRows.tsx";
import { useNames } from "./IssueTable.tsx";
import { childrenRead } from "./issueReads.ts";
import { useLate } from "./late.tsx";
import { LoadFailed } from "./LoadFailed.tsx";
import { priorityLabel, typeName, useMilestones, useProjectTypes, useRefresh, useScope, workflowStatus, type Issue, type Project } from "./issues.ts";
import { Popover } from "./Popover.tsx";
import { usePreference } from "./prefs.ts";
import { href, useRoute, type Route, follow } from "./route.ts";
import {
  allProps, groupChildren, groupingLabel, orderLabel, parseGrouping, parseOrder, parseProps, propLabel, propsParam, sortChildren,
  type Info, type SubGroup, type SubGrouping, type SubOrder, type SubProp,
} from "./subissues.ts";
import { tip } from "./tooltip.ts";
import { MarkDone } from "./Transitions.tsx";
import { PropertiesIcon, ViewOptionsIcon } from "./icons/board.tsx";
import { GroupChevron, OpenListIcon, PersonIcon } from "./icons/subissues.tsx";
import "./css/board.css";
import "./css/subissues.css";
import { Progress } from "./ux/Progress.tsx";

/** A 32px tertiary icon button of the Sub-issues header that opens a popover. */
function ToolPopover({ label, tooltip, icon, wide = false, children }: { label: string; tooltip: string; icon: ReactNode; wide?: boolean; children: ReactNode }) {
  const id = useId();
  const button = useRef<HTMLButtonElement>(null);
  return <>
    <button ref={button} type="button" className="quiet subissues-tool" aria-label={label} {...tip(tooltip)} popoverTarget={`${id}-pop`}>{icon}</button>
    <Popover id={`${id}-pop`} anchor={button} label={label} className={`head-pop${wide ? " wide" : ""}`} align="end">{children}</Popover>
  </>;
}

/** One child as a 44px list row: the parts the display settings show, each with its hover text. */
function ChildRow({ child, names, props, milestone }: { child: Issue; names: ReturnType<typeof useNames>; props: Set<SubProp>; milestone: string | undefined }) {
  const route = useRoute();
  const types = names.typesOf(child.projectId);
  const status = workflowStatus(types, child);
  const priority = priorityLabel[child.priority] ?? child.priority;
  const target = { ...route, issue: child.key };
  const assignees = child.assigneeIds.map(names.fullName);
  const extraLabels = child.labelIds.slice(2).map(names.label).join(", ");
  return <li className="subissue-row ux-tree-item" data-issue={child.id}>
    {props.has("priority") && <span className={`subissue-priority priority-${child.priority}`} {...tip(child.priority === "none" ? undefined : `Priority: ${priority}`)}>
      {child.priority !== "none" && <><PriorityIcon priority={child.priority} /><span className="visually-hidden">Priority: {priority}</span></>}</span>}
    {props.has("key") && <code className="subissue-key">{child.key}</code>}
    {props.has("status") && (status ? <StatusMark status={status} />
      : <span className="row-status" {...tip(names.status(child))}><span className="visually-hidden">{names.status(child)}</span></span>)}
    {props.has("type") && child.type !== "task" && <TypeLabel types={types} type={child.type} iconOnly />}
    <a className="subissue-title" href={href(target)} {...tip(child.title)} onClick={(event) => { follow(event, target); }}>{child.title}</a>
    <span className="subissue-props">
      {props.has("labels") && child.labelIds.slice(0, 2).map((label) => <span key={label} className="subissue-pill subissue-label" data-tone={labelTone(names.label(label))} {...tip(names.label(label))}>
        <span className="visually-hidden">Label: </span><span className="subissue-pill-text">{names.label(label)}</span></span>)}
      {props.has("labels") && extraLabels && <span className="subissue-pill subissue-label-more" {...tip(extraLabels)}>
        +{child.labelIds.length - 2}<span className="visually-hidden"> more labels: {extraLabels}</span></span>}
      {props.has("milestone") && milestone && <span className="subissue-pill subissue-milestone" {...tip(`Milestone: ${milestone}`)}>
        <NavIcon name="milestones" /><span className="visually-hidden">Milestone: </span><span className="subissue-pill-text">{milestone}</span></span>}
      {props.has("due") && child.dueDate && <span className="subissue-pill subissue-due">
        <DateText value={child.dueDate} prefix="Due " tooltip="Due" /></span>}
    </span>
    {props.has("updated") && <>
      <span className="subissue-divider" aria-hidden="true" />
      <span className="subissue-date"><span className="visually-hidden">Updated: </span>
        <time dateTime={child.updatedAt} {...tip(`Updated ${formatDateTime(child.updatedAt)}`)}>
          {shortDate(child.updatedAt).short}</time></span>
    </>}
    {props.has("assignee") && <>
      {!props.has("updated") && <span className="subissue-divider" aria-hidden="true" />}
      <span className="subissue-assignee" {...tip(assignees.length ? `Assigned to ${assignees.join(", ")}` : "Unassigned")}>
        {assignees.length > 0 ? <Avatars names={child.assigneeIds.map(names.person)} full={assignees} limit={1} />
          : <span className="subissue-unassigned"><PersonIcon /><span className="visually-hidden">Unassigned</span></span>}
      </span>
    </>}
  </li>;
}

/** A group's quiet 36px header: chevron, the group's icon and name, the count; it folds the group. */
function GroupHead({ group, open, colors, controls, onToggle }: { group: SubGroup; open: boolean; colors: boolean; controls: string; onToggle: () => void }) {
  const icon = group.status ? <StatusIcon category={group.status.category} />
    : group.priority && group.priority !== "none" ? <PriorityIcon priority={group.priority} /> : null;
  return <div className="subissue-group-head ux-tree-item" data-category={colors ? group.status?.category : undefined}>
    <button type="button" className="subissue-group-toggle" aria-expanded={open} aria-controls={controls} onClick={onToggle}>
      <GroupChevron />{icon && <span className={`subissue-group-icon${group.status ? ` status-${group.status.category}` : ""}`}>{icon}</span>}
      <span className="subissue-group-name">{group.label}</span><span className="subissue-group-count">{group.issues.length}</span>
    </button>
  </div>;
}

/**
 * The issue's direct children as a sub-issue list (ADR 0086, ADR 0092): a "Sub-issues (n)" header that collapses the
 * list (per device), its tools — view options (grouping, ordering, colours), display properties, "open as a list" (epics:
 * the project's Issues page filtered to the epic) and, with `project`, "+" for a new child — and the rows in a bordered
 * container, under a quiet header per status, priority or type when grouped (none when ungrouped). The settings are per
 * device. While there are no children, editors get an "+ Add sub-issue" row (ADR 0089) and readers nothing.
 */
export function SubIssues({ issue, project }: { issue: Issue; project?: Project | undefined }) {
  const scope = useScope();
  const { workspace } = scope;
  const id = useId();
  const add = useRef<HTMLButtonElement>(null);
  const [creating, setCreating] = useState(false);
  const [collapsed, setCollapsed] = usePreference("subissues-collapsed", "false");
  const [orderPref, setOrder] = usePreference("subissues-order", "manual");
  const [groupingPref, setGrouping] = usePreference("subissues-grouping", "none");
  const [colors, setColors] = usePreference("subissues-colors", "true");
  const [propsPref, setProps] = usePreference("subissues-props", "");
  const [folded, setFolded] = useState<ReadonlySet<string>>(new Set());
  const order = parseOrder(orderPref);
  const grouping = parseGrouping(groupingPref);
  const props = parseProps(propsPref || undefined);
  const children = useQuery(childrenRead(scope, issue.id));
  const items = children.data ?? [];
  const names = useNames(items);
  const milestones = useMilestones(issue.projectId).data ?? [];
  const own = workflowStatus(useProjectTypes(issue.projectId).data, issue);
  const refresh = useRefresh();
  const dialog = creating && project && <CreateIssue project={project} parent={issue} returnFocus={() => add.current} onClose={() => { setCreating(false); }} />;
  // An editor's empty list is the "Add sub-issue" row, which is as high as the line it takes over from.
  const late = useLate("sub-issues", children, items.length === 0);
  if (late && (children.isPending || children.isError || items.length > 0 || !project)) return late;
  if (children.error && !children.data) return <LoadFailed inline what="The sub-issues" error={children.error} busy={children.isFetching} onRetry={() => children.refetch()} />;
  // With no children, one "+ Add sub-issue" row for editors (ADR 0089); nothing for readers.
  if (items.length === 0) return children.isPending || !project ? null : <div className="add-subissue">
    <button ref={add} type="button" className="quiet" onClick={() => { setCreating(true); }}><NavIcon name="plus" />Add sub-issue</button>
    {dialog}
  </div>;
  const open = collapsed !== "true";
  const info: Info = {
    status: (child) => workflowStatus(names.typesOf(child.projectId), child),
    statusName: (child) => names.status(child),
    typeName: (child) => typeName(names.typesOf(child.projectId), child.type),
  };
  const groups = groupChildren(sortChildren(items, order, info), grouping, info);
  // Every sub-issue is closed, done or canceled, while the issue itself is still open (QA A17-7, P12-010): editors can finish it in one click.
  const finished = own !== undefined && own.category !== "done" && own.category !== "canceled"
    && items.every((child) => { const category = info.status(child)?.category; return category === "done" || category === "canceled"; });
  const canceled = finished && items.some((child) => info.status(child)?.category === "canceled");
  // How far the children are (Laws of UX: goal-gradient, Zeigarnik): closed ones (done or canceled) of all, counted neutrally.
  const closed = items.filter((child) => { const category = info.status(child)?.category; return category === "done" || category === "canceled"; }).length;
  const anyCanceled = items.some((child) => info.status(child)?.category === "canceled");
  const shown = new Set(props);
  // Schoty's Issues page filters to an epic's issues (ADR 0084), not to any parent's.
  const list: Route | undefined = issue.type === "epic" ? { workspace, project: issue.projectId, tab: "issues", epic: issue.id } : undefined;
  const toggleProp = (prop: SubProp, on: boolean) => {
    setProps(propsParam(on ? allProps.filter((item) => item === prop || props.includes(item)) : props.filter((item) => item !== prop)));
  };
  return <section className="subissues" aria-label="Sub-issues">
    <div className="subissues-head">
      <h3 aria-level={2}><button type="button" className="quiet subissues-toggle" aria-expanded={open} aria-controls={id}
        onClick={() => { setCollapsed(open ? "true" : "false"); }}><NavIcon name="expand" />Sub-issues ({items.length})</button></h3>
      <Progress compact done={closed} total={items.length} label={`Sub-issues of ${issue.key} closed`} unit={anyCanceled ? "done or canceled" : "done"} className="subissues-progress" />
      <div className="subissues-tools">
        <ToolPopover label="View options" tooltip="Customize view" icon={<ViewOptionsIcon />} wide>
          <div className="view-options">
            <label className="field"><span>Grouping</span>
              <select value={grouping} onChange={(event) => { setGrouping(event.target.value); }}>
                {(Object.keys(groupingLabel) as SubGrouping[]).map((value) => <option key={value} value={value}>{groupingLabel[value]}</option>)}
              </select>
            </label>
            <label className="field"><span>Ordering</span>
              <select value={order} onChange={(event) => { setOrder(event.target.value); }}>
                {(Object.keys(orderLabel) as SubOrder[]).map((value) => <option key={value} value={value}>{orderLabel[value]}</option>)}
              </select>
            </label>
            <div className="card-props"><label className="switch-row"><span>Use colors</span>
              <input type="checkbox" role="switch" checked={colors === "true"} onChange={(event) => { setColors(event.target.checked ? "true" : "false"); }} />
            </label></div>
          </div>
        </ToolPopover>
        <ToolPopover label="Display properties" tooltip="Display properties" icon={<PropertiesIcon />}>
          <div className="card-props">
            <button type="button" className="restore" disabled={props.length === allProps.length} onClick={(event) => {
              setProps("");
              // The button turns off: the first switch takes its place (P12-007).
              event.currentTarget.parentElement?.querySelector("input")?.focus();
            }}>Restore defaults</button>
            {allProps.map((prop) => <label key={prop} className="switch-row">
              <span>{propLabel[prop]}</span>
              <input type="checkbox" role="switch" checked={shown.has(prop)} onChange={(event) => { toggleProp(prop, event.target.checked); }} />
            </label>)}
          </div>
        </ToolPopover>
        {list && <a className="subissues-tool" href={href(list)} aria-label="Open sub-issues as a list" {...tip("Open sub-issues")}
          onClick={(event) => { follow(event, list); }}><OpenListIcon /></a>}
        {project && <button ref={add} type="button" className="quiet subissues-tool" aria-label="Add sub-issue" {...tip("Add sub-issue")}
          onClick={() => { setCreating(true); }}><NavIcon name="plus" /></button>}
      </div>
    </div>
    {finished && project && <div className="notice subissues-done" role="status">
      <p>All sub-issues are {canceled ? "done or canceled" : "done"}; {issue.key} is still {own.name}.</p>
      <MarkDone issue={issue} onChanged={refresh} after={() => document.querySelector('.issue-view [data-prop="Status"]')} />
    </div>}
    {open && <div id={id} className="subissue-list">
      {groups.map((group) => {
        const rows = `${id}-${group.key}`;
        const rowList = <ul id={rows} className="subissue-rows">{group.issues.map((child) => <ChildRow key={child.id} child={child} names={names} props={shown}
          milestone={child.milestoneId ? milestones.find((item) => item.id === child.milestoneId)?.name : undefined} />)}</ul>;
        // Ungrouped, the one group needs no header: "Sub-issues (n)" already names and counts it (BRD-10).
        if (grouping === "none") return <div key={group.key} className="subissue-group">{rowList}</div>;
        const unfolded = !folded.has(group.key);
        return <div key={group.key} className="subissue-group" role="group" aria-label={`${group.label} (${String(group.issues.length)})`}>
          <GroupHead group={group} open={unfolded} colors={colors === "true"} controls={rows} onToggle={() => {
            const next = new Set(folded);
            if (unfolded) next.add(group.key); else next.delete(group.key);
            setFolded(next);
          }} />
          {unfolded && rowList}
        </div>;
      })}
    </div>}
    {dialog}
  </section>;
}
