import { describe, expect, it } from "vitest";
import { chipKeys, chipsFromParam, combine, filterProjects, fits, fromFilter, invalidValue, joinFilter, parseDateTime, paramFromChips, ruleText, savedFilter, splitFilter, toFilter, type Chip, type IssueFilter } from "./filters.ts";
import { summary } from "./FilterBar.tsx";
import { formatDay } from "./time.ts";

const project: IssueFilter = { kind: "project", id: "p1" };

describe("filter chips", () => {
  it("builds one leaf, an or within a chip and an and across chips", () => {
    expect(toFilter([])).toBeUndefined();
    expect(toFilter([{ field: "status", values: [] }])).toBeUndefined();
    expect(toFilter([{ field: "priority", values: ["high"] }])).toEqual({ kind: "priority", value: "high" });
    expect(toFilter([
      { field: "status", values: ["todo", "doing"] },
      { field: "assignee", values: ["me", "unassigned", "u1"] },
      { field: "due-date", operator: "lt", values: ["2026-12-31"] },
      { field: "custom-field", id: "f1", operator: "contains", values: ["o1"] },
    ])).toEqual({ kind: "and", children: [
      { kind: "or", children: [{ kind: "status", value: "todo" }, { kind: "status", value: "doing" }] },
      { kind: "or", children: [{ kind: "assigned-to-me" }, { kind: "unassigned" }, { kind: "assignee", id: "u1" }] },
      { kind: "due-date", operator: "lt", value: "2026-12-31" },
      { kind: "custom-field", id: "f1", operator: "contains", value: "o1" },
    ] });
  });

  it("keys a chip by its field, so adding another one renames none", () => {
    const status: Chip = { field: "status", values: ["todo"] };
    const due: Chip = { field: "due-date", operator: "gt", values: ["2026-01-01"] };
    const field: Chip = { field: "custom-field", id: "f1", values: ["o1"] };
    expect(chipKeys([status, due, field])).toEqual(["status::0", "due-date::0", "custom-field:f1:0"]);
    // The draft of a new chip (no value yet) and the chip it becomes; an Epic chip goes first in the URL.
    expect(chipKeys([status, { field: "label", values: [] }]).at(-1)).toBe(chipKeys([status, { field: "label", values: ["l1"] }]).at(-1));
    expect(chipKeys([{ field: "epic", values: ["e1"] }, status, due]).slice(1)).toEqual(chipKeys([status, due]));
    // Two dates of one field stay two.
    expect(chipKeys([due, due])).toEqual(["due-date::0", "due-date::1"]);
  });

  it("turns the Epic chip into an epic leaf, which stays out of the filter= chips", () => {
    expect(toFilter([{ field: "epic", values: ["e1"] }, { field: "priority", values: ["high"] }])).toEqual({ kind: "and", children: [
      { kind: "epic", id: "e1" }, { kind: "priority", value: "high" },
    ] });
    expect(fromFilter({ kind: "epic", id: "e1" })).toBeUndefined();
  });

  it("reads back what it writes", () => {
    const chips: Chip[] = [
      { field: "type", values: ["bug"] }, { field: "label", values: ["l1", "l2"] }, { field: "milestone", values: ["m1"] },
      { field: "start-date", operator: "gte", values: ["2026-01-01"] }, { field: "custom-field", id: "f1", operator: "eq", values: ["true"] },
    ];
    expect(fromFilter(toFilter(chips))).toEqual(chips);
    expect(chipsFromParam(paramFromChips(chips))).toEqual(chips);
  });

  it("refuses what a chip cannot show", () => {
    expect(fromFilter({ kind: "not", children: [{ kind: "status", value: "done" }] })).toBeUndefined();
    expect(fromFilter({ kind: "or", children: [{ kind: "status", value: "done" }, { kind: "priority", value: "high" }] })).toBeUndefined();
    expect(fromFilter({ kind: "or", children: [{ kind: "due-date", operator: "lt", value: "2026-01-01" }, { kind: "due-date", operator: "gt", value: "2026-02-01" }] })).toBeUndefined();
    expect(fromFilter(project)).toBeUndefined();
    expect(chipsFromParam("not json")).toEqual([]);
    expect(chipsFromParam(JSON.stringify(project))).toEqual([]);
  });

  it("keeps a view's other rules apart from its chips", () => {
    const view: IssueFilter = { kind: "and", children: [project, { kind: "priority", value: "high" }] };
    const { rest, chips } = splitFilter(view);
    expect(rest).toEqual([project]);
    expect(chips).toEqual([{ field: "priority", values: ["high"] }]);
    expect(joinFilter(rest, [])).toEqual(project);
    expect(joinFilter(rest, [...chips, { field: "status", values: ["todo"] }])).toEqual({ kind: "and", children: [project, { kind: "priority", value: "high" }, { kind: "status", value: "todo" }] });
    expect(joinFilter([], [])).toBeUndefined();
  });

  it("combines within the server's 16-child limit", () => {
    expect(combine(undefined, project)).toEqual(project);
    expect(combine(project, undefined)).toEqual(project);
    const many: IssueFilter = { kind: "and", children: Array.from({ length: 16 }, () => ({ kind: "unassigned" as const })) };
    expect(combine(project, many)).toEqual({ kind: "and", children: [project, many] });
  });

  it("knows the server's size limits", () => {
    expect(fits(undefined)).toBe(true);
    const chip = (n: number): Chip => ({ field: "label", values: Array.from({ length: n }, (_, i) => `l${String(i)}`) });
    expect(fits(toFilter([chip(16), chip(16), chip(16)]))).toBe(true); // 1 + 3 × 17 = 52 nodes
    expect(fits(toFilter([chip(16), chip(16), chip(16), chip(16)]))).toBe(false); // 69 nodes
    let deep: IssueFilter = project;
    for (let i = 0; i < 8; i++) deep = { kind: "not", children: [deep] };
    expect(fits(deep)).toBe(true);
    expect(fits({ kind: "not", children: [deep] })).toBe(false);
  });

  it("finds the projects a view is limited to", () => {
    expect(filterProjects(undefined)).toEqual([]);
    expect(filterProjects({ kind: "and", children: [{ kind: "status", value: "todo" }, project] })).toEqual(["p1"]);
    expect(filterProjects({ kind: "or", children: [project, { kind: "project", id: "p2" }] })).toEqual(["p1", "p2"]);
    expect(filterProjects({ kind: "status", value: "todo" })).toEqual([]);
  });
});

describe("typed chip values (A06-5)", () => {
  it("refuses text in a number field and a partial address in a URL field", () => {
    expect(invalidValue("number", "abc")).toMatch(/number/u);
    expect(invalidValue("number", "1e3")).toBeDefined();
    expect(invalidValue("number", "3")).toBeUndefined();
    expect(invalidValue("number", "-2.5")).toBeUndefined();
    expect(invalidValue("url", "figma")).toMatch(/whole address/u);
    expect(invalidValue("url", "https://figma.com/file/1")).toBeUndefined();
    expect(invalidValue("text", "anything")).toBeUndefined();
  });
});

describe("ruleText (P09-009)", () => {
  const category = (value: string): IssueFilter => ({ kind: "status-category", value });
  const words = (leaf: IssueFilter) => leaf.kind === "status-category" ? { field: "Status", value: leaf.value ?? "" }
    : leaf.kind === "custom-field" ? { field: "Notes", value: `“${leaf.value ?? ""}”`, contains: true }
    : { field: leaf.kind === "start-date" ? "Start date" : "Due date", value: `on or after ${leaf.value ?? ""}` };
  const start: IssueFilter = { kind: "start-date", operator: "gte", value: "Oct 23" };
  const due: IssueFilter = { kind: "due-date", operator: "gte", value: "Nov 22" };

  it("reads a negated group of one field as one sentence", () => {
    expect(ruleText({ kind: "not", children: [{ kind: "or", children: [category("Done"), category("Canceled")] }] }, words)).toBe("Status is not Done or Canceled");
    expect(ruleText({ kind: "not", children: [category("Backlog")] }, words)).toBe("Status is not Backlog");
  });

  it("joins different fields, brackets nested groups and turns a negated “and” into “or”", () => {
    expect(ruleText({ kind: "or", children: [start, due] }, words)).toBe("Start date is on or after Oct 23, or Due date is on or after Nov 22");
    expect(ruleText({ kind: "or", children: [category("Done"), { kind: "and", children: [start, due] }] }, words))
      .toBe("Status is Done, or (Start date is on or after Oct 23, and Due date is on or after Nov 22)");
    expect(ruleText({ kind: "not", children: [{ kind: "and", children: [category("Done"), { kind: "custom-field", id: "f", operator: "contains", value: "x" }] }] }, words))
      .toBe("Status is not Done, or Notes does not contain “x”");
  });
});

describe("savedFilter (A17-14 e)", () => {
  it("shows a view's own rules as chips and keeps the others, leaving out its project scope", () => {
    const filter: IssueFilter = { kind: "and", children: [project, { kind: "type", value: "bug" }, { kind: "milestone", id: "m1" },
      { kind: "not", children: [{ kind: "label", id: "l1" }] }] };
    expect(savedFilter(filter)).toEqual({ chips: [{ field: "type", values: ["bug"] }, { field: "milestone", values: ["m1"] }], other: [{ kind: "not", children: [{ kind: "label", id: "l1" }] }] });
    expect(savedFilter({ kind: "or", children: [project, { kind: "project", id: "p2" }] })).toEqual({ chips: [], other: [] });
    expect(savedFilter(undefined)).toEqual({ chips: [], other: [] });
  });
});

describe("a chip's text", () => {
  it("writes dates as the rest of the app does, not as they are stored", () => {
    const due = { field: "due-date" as const, label: "Due date", input: "date" as const, operators: ["lte" as const] };
    expect(summary(due, { field: "due-date", operator: "lte", values: ["2027-06-30"] })).toBe(`Due date on or before ${formatDay("2027-06-30")}`);
    const points = { field: "custom-field" as const, id: "p", label: "Points", input: "number" as const, operators: ["eq" as const] };
    expect(summary(points, { field: "custom-field", id: "p", operator: "eq", values: ["3"] })).toBe("Points = 3");
  });
});

describe("typed date and time (Postel's law)", () => {
  const today = "2026-12-29";
  it("reads a date with a time in common forms", () => {
    expect(parseDateTime("2026-12-31T14:30", today)).toBe("2026-12-31T14:30");
    expect(parseDateTime("2026-12-31 14:30", today)).toBe("2026-12-31T14:30");
    expect(parseDateTime("tomorrow 9:30", today)).toBe("2026-12-30T09:30");
    expect(parseDateTime("12/31, 2pm", today)).toBe("2026-12-31T14:00");
    expect(parseDateTime("12/31 at 9.15 am", today)).toBe("2026-12-31T09:15");
    expect(parseDateTime("12/31 12am", today)).toBe("2026-12-31T00:00");
  });
  it("takes a time alone as today and a date alone as midnight", () => {
    expect(parseDateTime("16:05", today)).toBe("2026-12-29T16:05");
    expect(parseDateTime("12/31", today)).toBe("2026-12-31T00:00");
    expect(parseDateTime("31.12.2026", today)).toBe("2026-12-31T00:00");
    expect(parseDateTime("Dec 31", today)).toBe("2026-12-31T00:00");
  });
  it("refuses what it cannot read", () => {
    expect(parseDateTime("", today)).toBeUndefined();
    expect(parseDateTime("someday 25:00", today)).toBeUndefined();
    expect(parseDateTime("13pm", today)).toBeUndefined();
  });
});
