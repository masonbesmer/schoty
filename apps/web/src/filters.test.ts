import { describe, expect, it } from "vitest";
import { chipsFromParam, combine, filterProjects, fits, fromFilter, invalidValue, joinFilter, paramFromChips, savedFilter, splitFilter, toFilter, type Chip, type IssueFilter } from "./filters.ts";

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

describe("savedFilter (A17-14 e)", () => {
  it("shows a view's own rules as chips and counts the others, leaving out its project scope", () => {
    const filter: IssueFilter = { kind: "and", children: [project, { kind: "type", value: "bug" }, { kind: "milestone", id: "m1" },
      { kind: "not", children: [{ kind: "label", id: "l1" }] }] };
    expect(savedFilter(filter)).toEqual({ chips: [{ field: "type", values: ["bug"] }, { field: "milestone", values: ["m1"] }], other: 1 });
    expect(savedFilter({ kind: "or", children: [project, { kind: "project", id: "p2" }] })).toEqual({ chips: [], other: 0 });
    expect(savedFilter(undefined)).toEqual({ chips: [], other: 0 });
  });
});
