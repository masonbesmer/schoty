import { describe, expect, it } from "vitest";
import { assign, csvHeaders, csvRecords, decodeText, delimiterNote, delimiterOf, distinctHeaders, downloadName, guessMapping, mappingProblem, nameColumns, previewSummary, repeatedColumn, rowError, toCsv, unreadable, withDates } from "./csv.ts";

describe("csvHeaders", () => {
  it("reads the first record only", () => {
    expect(csvHeaders("Summary,Issue key,Labels,Labels\r\nA,B,C,D\r\n")).toEqual(["Summary", "Issue key", "Labels", "Labels"]);
    expect(csvHeaders("title\ndue\n")).toEqual(["title"]);
  });
  it("handles a BOM, quotes, doubled quotes and line breaks inside quotes", () => {
    expect(csvHeaders('﻿"Title","Say ""hi""","multi\nline",plain')).toEqual(["Title", 'Say "hi"', "multi\nline", "plain"]);
  });
  it("keeps empty headers", () => {
    expect(csvHeaders("a,,b")).toEqual(["a", "", "b"]);
  });
});

describe("csvRecords", () => {
  it("reads up to the limit, CRLF or LF, quoted line breaks kept", () => {
    expect(csvRecords('a,b\r\n"x\ny",z\n1,2\n', 2)).toEqual([["a", "b"], ["x\ny", "z"]]);
    expect(csvRecords("a,b\n1,2", 10)).toEqual([["a", "b"], ["1", "2"]]);
  });
});

describe("assignee columns of names (A08-2)", () => {
  const exported = "key,title,assignees\r\nDEMO-1,One,\r\nDEMO-2,Two,Workspace Owner\r\n";
  it("does not guess a Schoty export's assignees column, which lists names", () => {
    const records = csvRecords(exported, 51);
    expect(nameColumns(records)).toEqual(["assignees"]);
    expect(guessMapping(records[0] ?? [], nameColumns(records))).toEqual({ key: "externalKey", title: "title" });
  });
  it("still guesses a column of emails", () => {
    const records = csvRecords("Title,Assignees\nA,ann@example.com, bob@example.com\nB,\n", 51);
    expect(nameColumns(records)).toEqual([]);
    expect(guessMapping(records[0] ?? [], nameColumns(records))).toEqual({ Title: "title", Assignees: "assignees" });
  });
});

describe("mapping", () => {
  it("guesses an ID or Issue key column as the external key and a singular Assignee as assignees (ADR 0118)", () => {
    expect(guessMapping(["ID", "Title", "Assignee", "Parent"])).toEqual({ ID: "externalKey", Title: "title", Assignee: "assignees", Parent: "parent" });
    expect(guessMapping(["Issue key", "Summary", "Label"])).toEqual({ "Issue key": "externalKey", Summary: "title", Label: "labels" });
  });
  it("guesses fields by id or label, once per field", () => {
    expect(guessMapping(["Title", "Due date", "labels", "Labels", "Notes", "title"])).toEqual({ Title: "title", "Due date": "dueDate", labels: "labels", Labels: "labels" });
  });
  it("moves a single-column field to the newly chosen header", () => {
    expect(assign({ A: "title", B: "status" }, "C", "title")).toEqual({ B: "status", C: "title" });
  });
  it("lets labels come from several headers", () => {
    expect(assign({ A: "labels" }, "B", "labels")).toEqual({ A: "labels", B: "labels" });
  });
  it("unmaps with an empty field", () => {
    expect(assign({ A: "title", B: "labels" }, "B", "")).toEqual({ A: "title" });
  });
  it("requires a title column", () => {
    expect(mappingProblem({ A: "description" })).toMatch(/title/u);
    expect(mappingProblem({ A: "title" })).toBeUndefined();
  });
  it("dedupes headers in order", () => {
    expect(distinctHeaders(["a", "b", "a"])).toEqual(["a", "b"]);
  });
  it("describes row errors", () => {
    expect(rowError({ field: "labels", code: "unknown_label" })).toMatch(/^Labels names a label/u);
    expect(rowError({ field: "x", code: "new_code" })).toBe("x (new_code)");
  });
  it("names an unknown priority and the accepted ones (A17-9)", () => {
    expect(rowError({ field: "priority", code: "unknown_priority", value: "Normal" })).toBe("Priority “Normal” is not a priority; use No priority, Urgent, High, Medium or Low");
    expect(rowError({ field: "priority", code: "unknown_priority" })).toBe("Priority names an unknown priority");
  });
});

describe("round trip of a Schoty export (A08-1, A08-3)", () => {
  it("maps key, parent, milestones and description", () => {
    const headers = ["key", "title", "project", "type", "status", "priority", "assignees", "labels", "milestones", "parent", "startDate", "dueDate",
      "createdAt", "updatedAt", "description"];
    expect(guessMapping(headers, ["assignees"])).toEqual({ key: "externalKey", title: "title", type: "type", status: "status", priority: "priority",
      labels: "labels", milestones: "milestone", parent: "parent", startDate: "startDate", dueDate: "dueDate", description: "description" });
  });
  it("names the parent or milestone the row refers to", () => {
    expect(rowError({ field: "parent", code: "unknown_parent", value: "OLD-7" }))
      .toBe("Parent (external or issue key) “OLD-7” is neither the external key of a row nor the key of an issue in this project");
    expect(rowError({ field: "milestone", code: "unknown_milestone", value: "2.0" })).toBe("Milestone “2.0” is not a milestone of this project");
    expect(rowError({ field: "parent", code: "parent_cycle" })).toBe("Parent (external or issue key) would make the issue its own ancestor");
  });
  it("names the label, assignee, date, status and closed milestone (A08-6)", () => {
    expect(rowError({ field: "labels", code: "unknown_label", value: "nope-label" })).toBe("Label “nope-label” does not exist (only project managers create labels)");
    expect(rowError({ field: "assignees", code: "unknown_assignee", value: "x@example.test" }))
      .toBe("Assignee “x@example.test” is not an email of a member who can be assigned here");
    expect(rowError({ field: "dueDate", code: "invalid_date", value: "soon" })).toMatch(/“soon” is not a date$/u);
    expect(rowError({ field: "status", code: "status_unreachable", value: "Done" })).toMatch(/“Done” is not a status of this issue type’s workflow/u);
    expect(rowError({ field: "milestone", code: "milestone_closed", value: "Old" })).toBe("Milestone “Old” is a closed milestone");
  });
});

describe("downloadName", () => {
  it("reads the export's file name, named after the view (A08-8)", () => {
    expect(downloadName("attachment; filename=All.csv", "view.csv")).toBe("All.csv");
    expect(downloadName('attachment; filename="Sprint board.csv"', "view.csv")).toBe("Sprint board.csv");
    expect(downloadName("attachment; filename*=utf-8''%C3%9Cberblick%20%E6%97%A5%E6%9C%AC.csv", "view.csv")).toBe("Überblick 日本.csv");
  });
  it("falls back when the header is missing or malformed", () => {
    expect(downloadName(null, "view.csv")).toBe("view.csv");
    expect(downloadName("attachment", "view.csv")).toBe("view.csv");
    expect(downloadName("attachment; filename*=utf-8''%E0%A4%A.csv", "view.csv")).toBe("view.csv");
  });
});

describe("custom field columns (QA A17-4)", () => {
  const fields = [{ id: "f1", definition: { name: "Severity" } }, { id: "f2", definition: { name: "Estimate (h)" } }];
  it("guesses a field from a header of its name, once, leaving mapped and repeated headers alone", async () => {
    const { guessFieldMapping } = await import("./csv.ts");
    expect(guessFieldMapping(["Title", " severity ", "Estimate (h)", "Estimate (h)", "Severity"], { Title: "title" }, fields)).toEqual({ " severity ": "f1" });
    expect(guessFieldMapping(["Severity"], { Severity: "priority" }, fields)).toEqual({});
  });
  it("moves a field off the header that had it", async () => {
    const { assignField } = await import("./csv.ts");
    expect(assignField({ A: "f1", B: "f2" }, "C", "f1")).toEqual({ B: "f2", C: "f1" });
    expect(assignField({ A: "f1" }, "A", "")).toEqual({});
  });
  it("names a custom field in a row error", () => {
    expect(rowError({ field: "customFields.f1", code: "invalid_value", value: "Medium" }, new Map([["f1", { name: "Severity", kind: "single-select", active: true }]])))
      .toBe("Severity “Medium” is not a value this field takes; use the name of one of its options");
    expect(rowError({ field: "customFields.f9", code: "not_applicable" })).toBe("Custom field does not apply to the row’s type");
  });
});

describe("custom field row errors (QA P08-010)", () => {
  const points = { name: "Story points", kind: "integer", active: true, minimum: "0", maximum: "100" } as const;
  const text = (definition: Parameters<typeof rowError>[1] extends ReadonlyMap<string, infer T> | undefined ? T : never) =>
    rowError({ field: "customFields.f", code: "invalid_value", value: "150" }, new Map([["f", definition]]));
  it("say what the field takes, with its range", () => {
    expect(text(points)).toBe("Story points “150” is not a value this field takes; use a whole number from 0 to 100");
    expect(text({ name: "Cost", kind: "decimal", active: true, minimum: "0.5" })).toMatch(/use a number of 0\.5 or more$/u);
    expect(text({ name: "Day", kind: "date", active: true, maximum: "2027-01-01" })).toMatch(/use a date such as 2026-03-01, up to 2027-01-01$/u);
    expect(text({ name: "Note", kind: "short-text", active: true, maxLength: 2 })).toMatch(/use text of at most 2 characters$/u);
  });
});

describe("unreadable (QA P08-009)", () => {
  const bytes = (text: string) => new TextEncoder().encode(text);
  it("refuses empty, binary and UTF-16 files up front, and takes a character cut off at the end", () => {
    expect(unreadable(new Uint8Array())).toMatch(/^This file is empty/u);
    expect(unreadable(new Uint8Array([0x89, 0x50, 0x4e, 0x47]))).toMatch(/not CSV text/u);
    expect(unreadable(new Uint8Array([0x50, 0x4b, 0x03, 0x04, 0x14]))).toMatch(/not CSV text/u);
    expect(unreadable(new Uint8Array([0x54, 0, 0x69, 0]))).toMatch(/not CSV text/u);
    expect(unreadable(bytes("Title\nÜbung"))).toBeUndefined();
    expect(unreadable(bytes("Title\nÜ").slice(0, -1))).toBeUndefined();
  });
  it("takes a Windows-1252 file (a spreadsheet's plain CSV) with its accents", () => {
    // "Title\nÜbung café" in Windows-1252.
    const latin = new Uint8Array([0x54, 0x69, 0x74, 0x6c, 0x65, 0x0a, 0xdc, 0x62, 0x75, 0x6e, 0x67, 0x20, 0x63, 0x61, 0x66, 0xe9]);
    expect(unreadable(latin)).toBeUndefined();
    expect(decodeText(latin)).toEqual({ text: "Title\nÜbung café", encoding: "windows-1252" });
    expect(decodeText(bytes("Title\nÜbung"))).toEqual({ text: "Title\nÜbung", encoding: "utf-8" });
  });
});

describe("separators, dates and the file sent (Postel's law)", () => {
  it("finds the separator of the header row, outside quotes", () => {
    expect(delimiterOf("Title;Status;Priority\nA;b;c")).toBe(";");
    expect(delimiterOf("Title\tStatus\nA\tb")).toBe("\t");
    expect(delimiterOf("\"a;b;c\",Status\n")).toBe(",");
    expect(delimiterOf("Title")).toBe(",");
    expect(delimiterNote(";")).toMatch(/semicolon-separated/u);
    expect(delimiterNote(",")).toBeUndefined();
  });
  it("reads semicolon records and writes them back comma-separated", () => {
    const records = csvRecords("Title;Notes\nOne;\"a, b\"\nTwo;\"say \"\"hi\"\"\"\n", Infinity, ";");
    expect(records).toEqual([["Title", "Notes"], ["One", "a, b"], ["Two", "say \"hi\""]]);
    expect(toCsv(records)).toBe("Title,Notes\r\nOne,\"a, b\"\r\nTwo,\"say \"\"hi\"\"\"\r\n");
  });
  it("writes dates of the date columns as YYYY-MM-DD and leaves the rest", () => {
    const { records, changed } = withDates([["Title", "Due"], ["A", "12/31/2026"], ["B", "2026-01-05"], ["C", "soon-ish"]], { Title: "title", Due: "dueDate" }, "2026-06-01");
    expect(records.map((row) => row[1])).toEqual(["Due", "2026-12-31", "2026-01-05", "soon-ish"]);
    expect(changed).toBe(1);
  });
});

describe("repeatedColumn (QA P08-006)", () => {
  it("names a mapped header that several columns share, except labels", () => {
    expect(repeatedColumn(["Title", "Title"], { Title: "title" }, {})).toMatch(/^The file has 2 columns named “Title”/u);
    expect(repeatedColumn(["Title", "Points", "Points"], { Title: "title" }, { Points: "f" })).toMatch(/“Points”/u);
    expect(repeatedColumn(["Title", "Labels", "Labels", "Notes", "Notes"], { Title: "title", Labels: "labels" }, {})).toBeUndefined();
  });
});

describe("previewSummary (R05-26)", () => {
  const rows = (...outcomes: string[]) => outcomes.map((outcome) => ({ outcome }));
  it("counts the rows that are ready, or those with errors", () => {
    expect(previewSummary(rows("valid"))).toBe("1 row is ready to import.");
    expect(previewSummary(rows("valid", "valid"))).toBe("2 rows are ready to import.");
    expect(previewSummary(rows("valid", "failed"))).toBe("1 of 2 rows has errors.");
    expect(previewSummary(rows("failed", "valid", "failed"))).toBe("2 of 3 rows have errors.");
    expect(previewSummary(rows("failed"))).toBe("The row has errors.");
  });
});
