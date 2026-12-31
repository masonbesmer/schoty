import type { components } from "@schoty/sdk";
import { parseDate } from "./ux/forgiving.ts";

export type IssueFilter = components["schemas"]["IssueFilter"];
export type Operator = NonNullable<IssueFilter["operator"]>;
/** `epic` is the project pages' Epic chip, kept in the `epic=` URL parameter rather than `filter=` (ADR 0084). */
export type ChipField = "status" | "type" | "priority" | "assignee" | "label" | "milestone" | "epic" | "start-date" | "due-date" | "custom-field";

/** One filter-bar chip: its values match with OR, and chips combine with AND. `id` names a custom field. */
export type Chip = { field: ChipField; id?: string | undefined; operator?: Operator | undefined; values: string[] };

export const ME = "me";
export const UNASSIGNED = "unassigned";
/** The server takes at most 16 children in one and/or node. */
export const MAX_VALUES = 16;

function leaf(chip: Chip, value: string): IssueFilter {
  switch (chip.field) {
    case "status": case "type": case "priority": return { kind: chip.field, value };
    case "assignee":
      if (value === ME) return { kind: "assigned-to-me" };
      if (value === UNASSIGNED) return { kind: "unassigned" };
      return { kind: "assignee", id: value };
    case "label": case "milestone": case "epic": return { kind: chip.field, id: value };
    case "start-date": case "due-date": return { kind: chip.field, operator: chip.operator ?? "eq", value };
    case "custom-field": return { kind: "custom-field", id: chip.id ?? "", operator: chip.operator ?? "eq", value };
  }
}

const chipFilter = (chip: Chip): IssueFilter => {
  const [only] = chip.values;
  return chip.values.length === 1 && only !== undefined ? leaf(chip, only) : { kind: "or", children: chip.values.map((value) => leaf(chip, value)) };
};

/** The AST of the chips that have values, or undefined when none do. */
export function toFilter(chips: Chip[]): IssueFilter | undefined {
  const used = chips.filter((chip) => chip.values.length > 0);
  const [only] = used;
  if (!only) return undefined;
  return used.length === 1 ? chipFilter(only) : { kind: "and", children: used.map(chipFilter) };
}

type Leaf = Omit<Chip, "values"> & { value: string };

export function leafChip(node: IssueFilter): Leaf | undefined {
  const { kind, id, value, operator, children } = node;
  if (children) return undefined;
  switch (kind) {
    case "status": case "type": case "priority": return value !== undefined && !id && !operator ? { field: kind, value } : undefined;
    case "assigned-to-me": return { field: "assignee", value: ME };
    case "unassigned": return { field: "assignee", value: UNASSIGNED };
    case "assignee": case "label": case "milestone": return id && value === undefined ? { field: kind, value: id } : undefined;
    case "start-date": case "due-date": return value !== undefined && operator ? { field: kind, operator, value } : undefined;
    case "custom-field": return id && value !== undefined && operator ? { field: kind, id, operator, value } : undefined;
    default: return undefined;
  }
}

/** A node as one chip: a leaf, or an "or" of leaves of the same field (and operator). */
function nodeChip(node: IssueFilter): Chip | undefined {
  const leaves = (node.kind === "or" ? node.children ?? [] : [node]).map(leafChip);
  const [first] = leaves;
  if (!first || leaves.length > MAX_VALUES) return undefined;
  const values: string[] = [];
  for (const item of leaves) {
    if (!item || item.field !== first.field || item.id !== first.id || item.operator !== first.operator) return undefined;
    values.push(item.value);
  }
  return { field: first.field, ...(first.id && { id: first.id }), ...(first.operator && { operator: first.operator }), values };
}

/** Chips for an AST that the filter bar can show; undefined when some part cannot be a chip. */
export function fromFilter(filter: IssueFilter | undefined): Chip[] | undefined {
  const { rest, chips } = splitFilter(filter);
  return rest.length === 0 ? chips : undefined;
}

/**
 * Splits a view's filter into chips and the other top-level rules (a project scope, nested
 * or negated groups), which the editor keeps unchanged.
 */
export function splitFilter(filter: IssueFilter | undefined): { rest: IssueFilter[]; chips: Chip[] } {
  const nodes = !filter ? [] : filter.kind === "and" ? filter.children ?? [] : [filter];
  const rest: IssueFilter[] = [];
  const chips: Chip[] = [];
  for (const node of nodes) {
    const chip = nodeChip(node);
    if (chip) chips.push(chip); else rest.push(node);
  }
  return { rest, chips };
}

/** A project scope node, or an "or" of them: the view's scope, which the page already names. */
const isScope = (node: IssueFilter) => node.kind === "project" || (node.kind === "or" && (node.children ?? []).length > 0 && (node.children ?? []).every((child) => child.kind === "project"));

/**
 * What a saved view's own filter shows on its page (QA A17-14 e): its rules that are chips, and the other rules
 * (nested or negated groups) it has besides its project scope.
 */
export function savedFilter(filter: IssueFilter | undefined): { chips: Chip[]; other: IssueFilter[] } {
  const { rest, chips } = splitFilter(filter);
  return { chips, other: rest.filter((node) => !isScope(node)) };
}

/** One condition in words: "Status is Done", "Notes contains “x”". */
export type Condition = { field: string; value: string; contains?: boolean };

/**
 * A rule that no chip can show, as a sentence (P09-009): "Status is not Done or Canceled", "Start date is on or after
 * Oct 23, 2026 or Due date is on or after Nov 22, 2026". `words` names a leaf's field and value.
 */
export function ruleText(node: IssueFilter, words: (leaf: IssueFilter) => Condition): string {
  /** `joined`: more than one sentence, which needs brackets inside another rule. */
  const read = (at: IssueFilter, negated: boolean): { text: string; joined: boolean } => {
    const [only] = at.children ?? [];
    if (!at.children || !only) return { text: sentence([words(at)], negated), joined: false };
    if (at.kind === "not") return read(only, !negated);
    const leaves = at.children.every((child) => !child.children) ? at.children.map(words) : [];
    const [first] = leaves;
    if (at.kind === "or" && first && leaves.every((leaf) => leaf.field === first.field && leaf.contains === first.contains)) return { text: sentence(leaves, negated), joined: false };
    const parts = at.children.map((child) => read(child, negated));
    if (parts.length === 1) return parts[0] ?? { text: "", joined: false };
    // Not (A and B) is not A or not B.
    return { text: parts.map((part) => part.joined ? `(${part.text})` : part.text).join((at.kind === "and") === negated ? ", or " : ", and "), joined: true };
  };
  return read(node, false).text;
}

function sentence(conditions: Condition[], negated: boolean): string {
  const [first] = conditions;
  if (!first) return "";
  const verb = first.contains ? negated ? "does not contain" : "contains" : negated ? "is not" : "is";
  const values = conditions.map((item) => item.value);
  return `${first.field} ${verb} ${values.length > 1 ? `${values.slice(0, -1).join(", ")} or ` : ""}${values.at(-1) ?? ""}`;
}

/** The first of a node's leaves whose name has to be looked up (a label, a status, a person…), if any. */
export const namedLeaf = (node: IssueFilter): IssueFilter | undefined => node.children
  ? node.children.map(namedLeaf).find(Boolean)
  : ["status", "type", "assignee", "label", "milestone", "epic", "custom-field"].includes(node.kind) ? node : undefined;

/** What the conditions of a filter are about: the kinds of its leaves. */
export const kindsIn = (node: IssueFilter): string[] => node.children ? node.children.flatMap(kindsIn) : [node.kind];

const children = (node: IssueFilter) => node.kind === "and" ? node.children ?? [] : [node];

/** Both filters, flattened into one "and" while it stays within the server's limit. */
export function combine(base: IssueFilter, extra: IssueFilter | undefined): IssueFilter;
export function combine(base: IssueFilter | undefined, extra: IssueFilter | undefined): IssueFilter | undefined;
export function combine(base: IssueFilter | undefined, extra: IssueFilter | undefined): IssueFilter | undefined {
  if (!base || !extra) return base ?? extra;
  const all = [...children(base), ...children(extra)];
  return { kind: "and", children: all.length <= MAX_VALUES ? all : [base, extra] };
}

type Query = components["schemas"]["IssueQuery"];
/** A query with its filter replaced; an absent filter is left out, never sent as undefined. */
export const withFilter = ({ sort }: Query, filter: IssueFilter | undefined): Query => ({ ...(sort && { sort }), ...(filter && { filter }) });

/** Joins kept rules and chips back into one filter. */
export const joinFilter = (rest: IssueFilter[], chips: Chip[]) =>
  combine(rest.length === 0 ? undefined : rest.length === 1 ? rest[0] : { kind: "and", children: rest }, toFilter(chips));

/** Whether the server accepts a filter's size: at most 64 nodes, nested at most 8 levels below the root. */
export function fits(filter: IssueFilter | undefined): boolean {
  let nodes = 0;
  const walk = (node: IssueFilter, depth: number): boolean => {
    nodes += 1;
    return depth <= 8 && (node.children ?? []).every((child) => walk(child, depth + 1));
  };
  return !filter || walk(filter, 0) && nodes <= 64;
}

/** Chips from the `filter` URL parameter; anything unreadable is dropped. */
export function chipsFromParam(param: string | undefined): Chip[] {
  if (!param) return [];
  try {
    return fromFilter(JSON.parse(param) as IssueFilter) ?? [];
  } catch {
    return [];
  }
}

/**
 * A React key for each chip: its field and which one of that field it is, not its place in the bar. A new chip so keeps its
 * open popover when its first value moves it into the URL, and an Epic chip, which the URL lists first, renames no other.
 */
export function chipKeys(chips: Pick<Chip, "field" | "id">[]): string[] {
  const seen = new Map<string, number>();
  return chips.map(({ field, id }) => {
    const name = `${field}:${id ?? ""}`;
    const nth = seen.get(name) ?? 0;
    seen.set(name, nth + 1);
    return `${name}:${String(nth)}`;
  });
}

export function paramFromChips(chips: Chip[]): string | undefined {
  const filter = toFilter(chips);
  return filter && JSON.stringify(filter);
}

/** Project ids a filter is limited to by its top-level project rules, if any. */
export function filterProjects(filter: IssueFilter | undefined): string[] {
  if (!filter) return [];
  if (filter.kind === "project" && filter.id) return [filter.id];
  if (filter.kind === "or" && filter.children?.every((child) => child.kind === "project" && child.id)) return filter.children.map((child) => child.id ?? "");
  if (filter.kind === "and") {
    for (const child of filter.children ?? []) {
      const ids = filterProjects(child);
      if (ids.length > 0) return ids;
    }
  }
  return [];
}

/**
 * Why a value typed into a number or URL chip cannot filter its field, or undefined when the server will take it (A06-5):
 * a number field compares numbers, and a URL field matches the whole address exactly.
 */
export function invalidValue(input: string, raw: string): string | undefined {
  if (input === "number" && !/^-?\d+(\.\d+)?$/u.test(raw)) return "Enter a number, such as 3 or 2.5.";
  if (input === "url" && !/^https?:\/\/[^\s/]+\S*$/iu.test(raw)) return "Enter the whole address, starting with https://. This field matches the exact address.";
  return undefined;
}

/**
 * A date and time as people type them (Postel's law): a date that `parseDate` reads ("tomorrow", "fri", "12/31", "2026-12-31"),
 * then, if given, a time ("14:30", "9.15", "2pm", "9:30 am"), with "at", a comma or a "T" between. No time is midnight; a time
 * alone is today. Returns "YYYY-MM-DDTHH:MM" (the zoned input form), or undefined when it cannot be read.
 */
export function parseDateTime(text: string, today: string): string | undefined {
  const typed = text.trim().replace(/\s+/gu, " ");
  if (!typed) return undefined;
  const pad = (n: number) => String(n).padStart(2, "0");
  const time = /^(.*?)(?:^|[ ,T]|\bat )(\d{1,2})(?:[:.](\d{2}))?(?::\d{2})? ?([ap])?\.?(?:m\.?)?$/iu.exec(typed);
  if (time) {
    const [, rest = "", hours = "", minutes, half] = time;
    // A bare number is a time only with am or pm ("2pm"); "12/31 9" or "31.12" stay dates.
    const timed = minutes !== undefined || half !== undefined;
    const hour = half ? (Number(hours) % 12) + (half.toLowerCase() === "p" ? 12 : 0) : Number(hours);
    const minute = minutes === undefined ? 0 : Number(minutes);
    const day = rest.replace(/(?:,| at)$/u, "").trim();
    const date = day ? parseDate(day, today) : today;
    if (timed && date && hour < 24 && minute < 60 && !(half && Number(hours) > 12)) return `${date}T${pad(hour)}:${pad(minute)}`;
  }
  const date = parseDate(typed, today);
  return date ? `${date}T00:00` : undefined;
}
