import type { components } from "@schoty/sdk";
import type { Grouping } from "./grouping.ts";

export type Column = components["schemas"]["ViewDisplay"]["columns"][number];
export type IssueSort = components["schemas"]["IssueSort"];
export type CardField = NonNullable<components["schemas"]["ViewDisplay"]["cardFields"]>[number];

/** What a board card can show besides its key and title (ADR 0074); `blocked` also marks list rows. */
export const cardFieldLabel: Record<CardField, string> = {
  type: "Type", status: "Status", priority: "Priority", assignees: "Assignees", labels: "Labels", milestone: "Milestone", dates: "Dates", children: "Sub-issues", blocked: "Blocked",
};
const allCardFields = Object.keys(cardFieldLabel) as CardField[];

/** A view's card fields: absent means all of them; values this client does not know are dropped. */
export const cardFieldsOf = (display: { cardFields?: CardField[] | undefined }): CardField[] =>
  display.cardFields ? display.cardFields.filter((field) => allCardFields.includes(field)) : allCardFields;

export const defaultColumns: Column[] = ["key", "title", "type", "status", "priority", "due-date"];
/** What issue rows show when nothing is chosen (ADR 0084): key and title always, then these when they are set. */
export const rowColumns: Column[] = ["key", "title", "type", "status", "priority", "labels", "due-date", "assignees"];
/**
 * What a saved list view shows, from what it stores: its columns (the default ones when it names none), its custom fields and
 * its grouping. There is one way to draw a list since ADR 0198 took the 2.0 table away; a view kept as a table, by an address
 * with `display=table`, stored nothing else and opens as this list.
 */
export const listShape = ({ columns, fieldColumns, grouping, groupFieldId }: components["schemas"]["ViewDisplay"]) =>
  ({ properties: columns.length > 0 ? columns : rowColumns, fieldColumns, grouping, groupFieldId });
export const columnLabel: Record<Column, string> = {
  key: "Key", title: "Title", type: "Type", status: "Status", priority: "Priority", assignees: "Assignees",
  labels: "Labels", "start-date": "Start", "due-date": "Due", "updated-at": "Updated",
};
const allColumns = Object.keys(columnLabel) as Column[];

export const sorts = {
  newest: { field: "created-at", direction: "desc" },
  created: { field: "created-at", direction: "asc" },
  updated: { field: "updated-at", direction: "desc" },
  priority: { field: "priority", direction: "desc" },
  due: { field: "due-date", direction: "asc" },
  title: { field: "title", direction: "asc" },
} satisfies Record<string, IssueSort>;
export type SortKey = keyof typeof sorts;
export const sortLabel: Record<SortKey, string> = { newest: "Newest first", created: "Oldest first", updated: "Recently updated", priority: "Priority", due: "Due date", title: "Title" };

/** Custom field kinds the server sorts by (QA A17-4). */
export const sortableKinds = new Set(["short-text", "integer", "decimal", "date", "datetime", "boolean", "single-select"]);

/** `sort=field:<id>` sorts by a custom field ascending, `field:<id>:desc` descending (QA A17-4). */
export function parseFieldSort(value: string | undefined): IssueSort | undefined {
  const match = /^field:([0-9a-f-]{36})(:desc)?$/u.exec(value ?? "");
  return match?.[1] ? { field: "custom-field", fieldId: match[1], direction: match[2] ? "desc" : "asc" } : undefined;
}

/** `columns=` entries `field:<id>` are custom field columns, in order (QA A17-4). */
export const parseFieldColumns = (value: string | undefined): string[] =>
  [...new Set((value ?? "").split(",").filter((item) => /^field:[0-9a-f-]{36}$/u.test(item)).map((item) => item.slice(6)))].slice(0, 10);

/** `sort=` names one of the sorts above; anything else is no sort. */
export const parseSort = (value: string | undefined): SortKey | undefined => Object.keys(sorts).find((key) => key === value) as SortKey | undefined;

/** `group=` is a grouping, or `field:<id>` for a custom field (docs/06). */
export function parseGroup(value: string | undefined): { grouping: Grouping; fieldId?: string | undefined } {
  if (value?.startsWith("field:") && value.length > 6) return { grouping: "field", fieldId: value.slice(6) };
  const grouping = (["status", "assignee", "priority", "label"] as const).find((item) => item === value);
  return { grouping: grouping ?? "none" };
}

export const groupParam = (grouping: Grouping, fieldId?: string): string | undefined =>
  grouping === "none" ? undefined : grouping === "field" ? fieldId && `field:${fieldId}` : grouping;

/** `columns=` lists known columns in order; an empty or unknown list means the default set. */
export function parseColumns(value: string | undefined, fallback = defaultColumns): Column[] {
  const columns = [...new Set((value ?? "").split(","))].filter((item): item is Column => allColumns.includes(item as Column));
  return columns.length > 0 ? columns : fallback;
}

export function columnsParam(columns: Column[], fallback = defaultColumns, fieldColumns: string[] = []): string | undefined {
  const base = columns.length === 0 || columns.join(",") === fallback.join(",") ? [] : columns;
  const all = [...base, ...fieldColumns.map((id) => `field:${id}`)];
  return all.length > 0 ? all.join(",") : undefined;
}
