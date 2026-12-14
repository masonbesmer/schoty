import type { Issue, WorkflowStatus } from "./issues.ts";

/**
 * The sub-issue list's view settings (ADR 0092, after Huly's "Customize view" popups): ordering, grouping and which row
 * parts show. They are per device (prefs.ts), as Huly keeps them per user, and apply to every issue's sub-issues.
 */
export const orderLabel = {
  manual: "Manual", type: "Task type", status: "Status", priority: "Priority", updated: "Modified date", created: "Created date", due: "Due date",
} as const;
export type SubOrder = keyof typeof orderLabel;
export const groupingLabel = { none: "No grouping", status: "Status", type: "Task type", priority: "Priority" } as const;
export type SubGrouping = keyof typeof groupingLabel;
/** Row parts that may be hidden; the title always shows. */
export const propLabel = {
  priority: "Priority", key: "Identifier", status: "Status", type: "Task type", labels: "Labels", milestone: "Milestone", due: "Due date",
  updated: "Modified date", assignee: "Assignee",
} as const;
export type SubProp = keyof typeof propLabel;
export const allProps = Object.keys(propLabel) as SubProp[];

export const parseOrder = (value: string | undefined): SubOrder => (Object.keys(orderLabel) as SubOrder[]).find((key) => key === value) ?? "manual";
export const parseGrouping = (value: string | undefined): SubGrouping => (Object.keys(groupingLabel) as SubGrouping[]).find((key) => key === value) ?? "none";
/** A comma list of shown parts; absent (or nothing known) means all of them, as Huly's defaults. "-" means none. */
export function parseProps(value: string | undefined): SubProp[] {
  if (value === "-") return [];
  const known = (value ?? "").split(",").filter((item): item is SubProp => allProps.includes(item as SubProp));
  return known.length > 0 ? allProps.filter((prop) => known.includes(prop)) : allProps;
}
export const propsParam = (props: SubProp[]): string => props.length === 0 ? "-" : props.length === allProps.length ? "" : props.join(",");

const categoryRank: Record<WorkflowStatus["category"], number> = { backlog: 0, todo: 1, active: 2, done: 3, canceled: 4 };
export const priorityRank: Record<string, number> = { urgent: 0, high: 1, medium: 2, low: 3, none: 4 };
const priorityName: Record<string, string> = { none: "No priority", urgent: "Urgent", high: "High", medium: "Medium", low: "Low" };

/** What ordering and grouping need to know about a child beyond the issue itself. */
export type Info = { status: (issue: Issue) => WorkflowStatus | undefined; statusName: (issue: Issue) => string; typeName: (issue: Issue) => string };

const time = (value: string) => Date.parse(value) || 0;
const statusRank = (info: Info, issue: Issue) => {
  const status = info.status(issue);
  return status ? categoryRank[status.category] : 5;
};

/** The children in the chosen order; ties keep the server's order (Manual). */
export function sortChildren(items: Issue[], order: SubOrder, info: Info): Issue[] {
  const by: Record<SubOrder, ((a: Issue, b: Issue) => number) | undefined> = {
    manual: undefined,
    type: (a, b) => info.typeName(a).localeCompare(info.typeName(b)),
    status: (a, b) => statusRank(info, a) - statusRank(info, b) || info.statusName(a).localeCompare(info.statusName(b)),
    priority: (a, b) => (priorityRank[a.priority] ?? 5) - (priorityRank[b.priority] ?? 5),
    updated: (a, b) => time(b.updatedAt) - time(a.updatedAt),
    created: (a, b) => time(b.createdAt) - time(a.createdAt),
    // Earliest due first; no due date last.
    due: (a, b) => (a.dueDate ? 0 : 1) - (b.dueDate ? 0 : 1) || (a.dueDate ?? "").localeCompare(b.dueDate ?? ""),
  };
  const compare = by[order];
  return compare ? items.map((issue, at) => ({ issue, at })).sort((a, b) => compare(a.issue, b.issue) || a.at - b.at).map(({ issue }) => issue) : items;
}

export type SubGroup = { key: string; label: string; issues: Issue[]; status?: WorkflowStatus | undefined; priority?: Issue["priority"] | undefined; type?: string | undefined };

/** The (sorted) children in groups: one "No grouping" group, or one per status, priority or type in Huly's order. */
export function groupChildren(items: Issue[], grouping: SubGrouping, info: Info): SubGroup[] {
  if (grouping === "none") return [{ key: "all", label: "No grouping", issues: items }];
  const groups = new Map<string, SubGroup & { rank: number }>();
  for (const issue of items) {
    const status = info.status(issue);
    const [key, label, rank] = grouping === "status" ? [`status:${issue.status}`, info.statusName(issue), statusRank(info, issue)]
      : grouping === "priority" ? [`priority:${issue.priority}`, priorityName[issue.priority] ?? issue.priority, priorityRank[issue.priority] ?? 5]
      : [`type:${issue.type}`, info.typeName(issue), 0];
    const group = groups.get(key) ?? { key, label, issues: [], rank,
      ...(grouping === "status" && { status }), ...(grouping === "priority" && { priority: issue.priority }), ...(grouping === "type" && { type: issue.type }) };
    group.issues.push(issue);
    groups.set(key, group);
  }
  return [...groups.values()].sort((a, b) => a.rank - b.rank || a.label.localeCompare(b.label)).map((group) => {
    const { key, label, issues, status, priority, type } = group;
    return { key, label, issues, status, priority, type };
  });
}
