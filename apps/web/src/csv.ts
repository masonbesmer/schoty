import type { components } from "@schoty/sdk";

export type CsvField = components["schemas"]["CsvImportField"];
export type CsvMapping = components["schemas"]["CsvImportMapping"];
/** Column header to custom field id (QA A17-4). */
export type CsvFieldMapping = components["schemas"]["CsvImportFieldMapping"];

export const fieldLabel: Record<CsvField, string> = {
  title: "Title", description: "Description", type: "Type", status: "Status", priority: "Priority", labels: "Labels",
  assignees: "Assignees (emails)", startDate: "Start date", dueDate: "Due date", externalKey: "External key",
  parent: "Parent (external or issue key)", milestone: "Milestone",
};

/** Other headers that name a field: a Schoty export's `key` and `milestones` columns (ADR 0105), an `ID` or `Issue key` column, and singular or common names (ADR 0118). */
const fieldAliases: Record<string, CsvField> = {
  key: "externalKey", id: "externalKey", "issue key": "externalKey", "issue id": "externalKey", milestones: "milestone",
  assignee: "assignees", "assigned to": "assignees", label: "labels", summary: "title", "issue type": "type",
  "parent id": "parent", "parent key": "parent",
};

/**
 * The first `limit` records of CSV text (RFC 4180: quotes, doubled quotes, CRLF or LF, leading BOM). A
 * record cut off at the end of the text comes back as far as it goes.
 */
export function csvRecords(text: string, limit: number): string[][] {
  const records: string[][] = [];
  let record: string[] = [];
  let cell = "";
  let quoted = false;
  for (let at = text.startsWith("\uFEFF") ? 1 : 0; at < text.length && records.length < limit; at++) {
    const char = text.charAt(at);
    if (quoted) {
      if (char === '"' && text.charAt(at + 1) === '"') { cell += '"'; at++; }
      else if (char === '"') quoted = false;
      else cell += char;
    } else if (char === '"') quoted = true;
    else if (char === ",") { record.push(cell); cell = ""; }
    else if (char === "\n" || char === "\r") {
      if (char === "\r" && text.charAt(at + 1) === "\n") at++;
      record.push(cell);
      records.push(record);
      record = [];
      cell = "";
    } else cell += char;
  }
  if (records.length < limit && (record.length > 0 || cell !== "" || records.length === 0)) records.push([...record, cell]);
  return records;
}

/** Header names of a CSV file's first record. */
export const csvHeaders = (text: string): string[] => csvRecords(text, 1)[0] ?? [""];

/**
 * Says the file must be comma-separated when its header row is one column holding semicolons or tabs, as Excel writes
 * "CSV" in many locales (QA A08-5).
 */
export function separatorHint(headers: string[]): string | undefined {
  const [only, ...rest] = headers;
  if (rest.length > 0 || only === undefined) return undefined;
  const separator = only.includes(";") ? "semicolons" : only.includes("\t") ? "tabs" : undefined;
  return separator && `This file’s columns seem to be separated by ${separator}. Schoty reads comma-separated files: save it as “CSV (comma delimited)” and choose it again.`;
}

/** Distinct headers in file order; a repeated header (Jira's Labels) is mapped once and reads every column. */
export const distinctHeaders = (headers: string[]) => [...new Set(headers)];

/** The field a header names (case-insensitive, by field id or label), if any. */
const fieldNamed = (header: string) => {
  const name = header.trim().toLowerCase();
  return (Object.keys(fieldLabel) as CsvField[]).find((item) => item.toLowerCase() === name || fieldLabel[item].toLowerCase() === name)
    ?? (Object.hasOwn(fieldAliases, name) ? fieldAliases[name] : undefined);
};

/**
 * Maps headers that name a field to it; the first such header wins, except for labels. Headers in `skip`
 * (columns of names, see nameColumns) are left unmapped.
 */
export function guessMapping(headers: string[], skip: string[] = []): CsvMapping {
  let mapping: CsvMapping = {};
  for (const header of distinctHeaders(headers)) {
    const field = fieldNamed(header);
    if (field && !skip.includes(header) && (field === "labels" || !Object.values(mapping).includes(field))) mapping = assign(mapping, header, field);
  }
  return mapping;
}

/**
 * Headers that would be guessed as assignees but whose first rows list names, not emails. A Schoty export
 * lists assignees by display name (ADR 0058 never exports emails) and the import matches emails only, so such
 * a column would fail every assigned row.
 */
export function nameColumns(records: string[][]): string[] {
  const [headers = [], ...rows] = records;
  const names = (cell: string) => cell.split(",").some((item) => item.trim() !== "" && !item.includes("@"));
  return distinctHeaders(headers).filter((header) => fieldNamed(header) === "assignees"
    && rows.some((row) => headers.some((name, at) => name === header && names(row[at] ?? ""))));
}

/**
 * Maps a header to a field, or unmaps it with "". Only labels may come from several
 * headers, so any other field moves off the header that had it.
 */
export function assign(mapping: CsvMapping, header: string, field: CsvField | ""): CsvMapping {
  const next: CsvMapping = {};
  for (const [name, value] of Object.entries(mapping)) {
    if (name !== header && (field === "labels" || value !== field)) next[name] = value;
  }
  if (field) next[header] = field;
  return next;
}

/** Why the mapping cannot be sent yet, if it cannot. */
export const mappingProblem = (mapping: CsvMapping) => Object.values(mapping).includes("title") ? undefined : "Choose the column that holds the title.";

const codeText: Record<string, string> = {
  required: "is required", too_long: "is too long", invalid_title: "is not a valid title", invalid_date: "is not a date",
  before_start_date: "is before the start date", unknown_type: "names an unknown type", unknown_priority: "names an unknown priority",
  unknown_label: "names a label that does not exist (only project managers create labels)", unknown_assignee: "is not an email of a member who can be assigned here",
  too_many: "has more than 50 values", status_unreachable: "is not a status of this issue type’s workflow", invalid_document: "is not valid text",
  unknown_parent: "is neither the external key of a row nor the key of an issue in this project", ambiguous_parent: "is the external key of several rows",
  parent_cycle: "would make the issue its own ancestor", unknown_milestone: "is not a milestone of this project", milestone_closed: "is a closed milestone",
  failed: "was refused", invalid_value: "is not a value this field takes", not_applicable: "does not apply to the row’s type",
};

/** Priority names the import accepts, as the app shows them (the server also takes None, Highest and Lowest). */
const priorityNames = "No priority, Urgent, High, Medium or Low";

/** A row error as a sentence: the field's label and what is wrong with it, naming the cell's value when the server sends it. */
export function rowError(error: { field: string; code: string; value?: string | undefined }, fieldNames?: ReadonlyMap<string, string>): string {
  const custom = error.field.startsWith("customFields.") ? fieldNames?.get(error.field.slice(13)) ?? "Custom field" : undefined;
  const field = custom ?? (Object.hasOwn(fieldLabel, error.field) ? fieldLabel[error.field as CsvField] : error.field);
  if (error.value !== undefined && error.code === "unknown_priority") return `${field} “${error.value}” is not a priority; use ${priorityNames}`;
  if (error.value !== undefined && error.code === "unknown_type") return `${field} “${error.value}” is not an issue type of this project`;
  if (error.value !== undefined && error.code === "unknown_label") return `Label “${error.value}” does not exist (only project managers create labels)`;
  if (error.value !== undefined && error.code === "unknown_assignee") return `Assignee “${error.value}” is not an email of a member who can be assigned here`;
  if (error.value !== undefined && Object.hasOwn(codeText, error.code)) return `${field} “${error.value}” ${codeText[error.code] ?? ""}`;
  return `${field} ${Object.hasOwn(codeText, error.code) ? codeText[error.code] ?? "" : `(${error.code})`}`;
}

/**
 * The file name a Content-Disposition header gives: the RFC 2231 `filename*` (UTF-8, percent-encoded; the server sends it for
 * names that are not ASCII) before the plain `filename`, else `fallback`.
 */
export function downloadName(header: string | null, fallback: string) {
  const encoded = /filename\*=utf-8''([^;]+)/iu.exec(header ?? "")?.[1];
  if (encoded) {
    try { return decodeURIComponent(encoded); } catch { /* malformed: fall through */ }
  }
  return /filename="?([^";]+)"?/u.exec(header ?? "")?.[1] ?? fallback;
}

/**
 * Maps headers not already mapped to a field to the custom field of the same name (any letter case, QA A17-4); a field
 * comes from one column, the first that names it.
 */
export function guessFieldMapping(headers: string[], mapping: CsvMapping, fields: { id: string; definition: { name: string } }[]): CsvFieldMapping {
  const next: CsvFieldMapping = {};
  for (const header of distinctHeaders(headers)) {
    if (Object.hasOwn(mapping, header) || headers.filter((name) => name === header).length > 1) continue;
    const field = fields.find((item) => item.definition.name.trim().toLowerCase() === header.trim().toLowerCase());
    if (field && !Object.values(next).includes(field.id)) next[header] = field.id;
  }
  return next;
}

/** Maps a header to a custom field, or unmaps it with ""; the field moves off any header that had it. */
export function assignField(mapping: CsvFieldMapping, header: string, field: string): CsvFieldMapping {
  const next: CsvFieldMapping = {};
  for (const [name, value] of Object.entries(mapping)) if (name !== header && value !== field) next[name] = value;
  if (field) next[header] = field;
  return next;
}
