import type { components } from "@schoty/sdk";

export type CsvField = components["schemas"]["CsvImportField"];
export type CsvMapping = components["schemas"]["CsvImportMapping"];

export const fieldLabel: Record<CsvField, string> = {
  title: "Title", description: "Description", type: "Type", status: "Status", priority: "Priority", labels: "Labels",
  assignees: "Assignees (emails)", startDate: "Start date", dueDate: "Due date", externalKey: "External key",
};

/** Header names of a CSV file's first record (RFC 4180: quotes, doubled quotes, CRLF or LF, leading BOM). */
export function csvHeaders(text: string): string[] {
  const headers: string[] = [];
  let cell = "";
  let quoted = false;
  for (let at = text.startsWith("﻿") ? 1 : 0; at < text.length; at++) {
    const char = text.charAt(at);
    if (quoted) {
      if (char === '"' && text.charAt(at + 1) === '"') { cell += '"'; at++; }
      else if (char === '"') quoted = false;
      else cell += char;
    } else if (char === '"') quoted = true;
    else if (char === ",") { headers.push(cell); cell = ""; }
    else if (char === "\n" || char === "\r") break;
    else cell += char;
  }
  headers.push(cell);
  return headers;
}

/** Distinct headers in file order; a repeated header (Jira's Labels) is mapped once and reads every column. */
export const distinctHeaders = (headers: string[]) => [...new Set(headers)];

/** Maps headers that name a field (case-insensitive, by field id or label) to it; the first such header wins, except for labels. */
export function guessMapping(headers: string[]): CsvMapping {
  let mapping: CsvMapping = {};
  for (const header of distinctHeaders(headers)) {
    const name = header.trim().toLowerCase();
    const field = (Object.keys(fieldLabel) as CsvField[]).find((item) => item.toLowerCase() === name || fieldLabel[item].toLowerCase() === name);
    if (field && (field === "labels" || !Object.values(mapping).includes(field))) mapping = assign(mapping, header, field);
  }
  return mapping;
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
  too_many: "has more than 50 values", status_unreachable: "names a status that can’t be reached from the initial status", invalid_document: "is not valid text",
  failed: "was refused",
};

/** A row error as a sentence: the field's label and what is wrong with it. */
export function rowError(error: { field: string; code: string }): string {
  const field = Object.hasOwn(fieldLabel, error.field) ? fieldLabel[error.field as CsvField] : error.field;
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
