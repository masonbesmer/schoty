import type { components } from "@schoty/sdk";
import type { Issue, ProjectIssueType, SavedView } from "./issues.ts";

export type FieldDefinition = components["schemas"]["FieldDefinition"];
export type Grouping = SavedView["display"]["grouping"];
export type Group = { key: string; label: string; order: string; issues: Issue[] };
/** Display names the grouping needs; each returns a label for an id. */
export type Names = {
  status: (issue: Issue) => string; project: (id: string) => string; person: (id: string) => string; label: (id: string) => string;
};

const groupKinds = new Set(["single-select", "multi-select", "user", "multi-user", "boolean"]);
const priorityRank: Record<string, number> = { urgent: 0, high: 1, medium: 2, low: 3, none: 4 };
const priorityLabel: Record<string, string> = { none: "No priority", urgent: "Urgent", high: "High", medium: "Medium", low: "Low" };
const last = "￿";

/**
 * Fields a view can be grouped by for this reader (ADR 0059): active single-select,
 * multi-select, user, multi-user and boolean fields bound to an active type of a readable project.
 */
export const groupableFields = (types: (ProjectIssueType[] | undefined)[]): FieldDefinition[] =>
  projectFields(types).filter((field) => groupKinds.has(field.definition.kind));

/** Active custom fields bound to an active type of the given projects, by name (columns, sort, import and bulk edit; QA A17-4). */
export function projectFields(types: (ProjectIssueType[] | undefined)[]): FieldDefinition[] {
  const fields = new Map<string, FieldDefinition>();
  for (const type of types.flat()) {
    if (!type?.active) continue;
    for (const field of type.definitions) {
      if (field.definition.active && type.fields.some((b) => b.fieldId === field.id)) fields.set(field.id, field);
    }
  }
  return [...fields.values()].sort((a, b) => a.definition.name.localeCompare(b.definition.name));
}

/**
 * Why a stored custom field cannot be filtered or grouped by, once the types are loaded; undefined while it can. A field that
 * was turned off is named to whoever can read its definition; any other is one the reader has no project for (P18-007, P18-008).
 */
export function fieldGone(types: (ProjectIssueType[] | undefined)[], id: string): string | undefined {
  if (types.some((list) => !list) || projectFields(types).some((field) => field.id === id)) return undefined;
  const known = types.flat().flatMap((type) => type?.definitions ?? []).find((field) => field.id === id);
  if (!known) return "a field you can’t see here";
  return known.definition.active ? `${known.definition.name} (not used here)` : `${known.definition.name} (turned off)`;
}

/** Groups issues client-side over the server's order; multi-valued groupings list an issue under each value. */
export function groupIssues(issues: Issue[], grouping: Grouping, names: Names, field?: FieldDefinition): Group[] {
  const groups = new Map<string, Group>();
  const add = (key: string, label: string, order: string, issue: Issue) => {
    const group = groups.get(key) ?? { key, label, order, issues: [] };
    group.issues.push(issue);
    groups.set(key, group);
  };
  for (const issue of issues) {
    switch (grouping) {
      case "status": add(`${issue.projectId}:${issue.status}`, names.status(issue), names.status(issue), issue); break;
      case "priority": add(issue.priority, priorityLabel[issue.priority] ?? issue.priority, String(priorityRank[issue.priority] ?? 9), issue); break;
      case "project": add(issue.projectId, names.project(issue.projectId), names.project(issue.projectId), issue); break;
      case "assignee":
        if (issue.assigneeIds.length === 0) add("none", "No assignee", last, issue);
        for (const id of issue.assigneeIds) add(id, names.person(id), names.person(id), issue);
        break;
      case "label":
        if (issue.labelIds.length === 0) add("none", "No label", last, issue);
        for (const id of issue.labelIds) add(id, names.label(id), names.label(id), issue);
        break;
      case "field":
        // A field this reader cannot use (inactive, unbound, unreadable) shows the view ungrouped.
        if (field && groupKinds.has(field.definition.kind)) { byField(issue, field, names, add); break; }
        add("all", "", "", issue);
        break;
      default: add("all", "", "", issue);
    }
  }
  return [...groups.values()].sort((a, b) => a.order.localeCompare(b.order));
}

/** A name as it reads inside a sentence: "Story points" gives "story points"; one that starts with an acronym ("SLA tier") is kept. */
export const lowerFirst = (name: string) => /^\p{Lu}\p{Ll}/u.test(name) ? name.charAt(0).toLowerCase() + name.slice(1) : name;

function byField(issue: Issue, field: FieldDefinition, names: Names, add: (key: string, label: string, order: string, issue: Issue) => void) {
  const value = issue.customFields?.find((item) => item.fieldId === field.id)?.value;
  const { kind, options = [] } = field.definition;
  // The bucket of issues without a value is named after the field, as "No assignee" and "No label" are (R02b-30).
  const none = `No ${lowerFirst(field.definition.name)}`;
  if (kind === "boolean") {
    if (value?.boolean === undefined) add("none", none, last, issue);
    else add(String(value.boolean), value.boolean ? "Yes" : "No", value.boolean ? "0" : "1", issue);
    return;
  }
  const ids = value?.ids ?? [];
  if (ids.length === 0) add("none", none, last, issue);
  for (const id of ids) {
    if (kind === "user" || kind === "multi-user") { add(id, names.person(id), names.person(id), issue); continue; }
    const at = options.findIndex((option) => option.id === id);
    // Options keep their configured order; an unknown option sorts after them.
    add(id, options[at]?.name ?? "Unknown option", at < 0 ? "9999" : String(at).padStart(4, "0"), issue);
  }
}
