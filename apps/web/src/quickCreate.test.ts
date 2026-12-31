import { expect, test } from "vitest";
import type { ProjectIssueType, WorkflowStatus } from "./issues.ts";
import { creatableTypes, pastedTitles, startingType, statusFor } from "./quickCreate.ts";

const status = (id: string, category: WorkflowStatus["category"]) => ({ id, name: id, category }) as WorkflowStatus;
const types = [
  { type: { key: "task" }, active: true, statuses: [status("backlog", "backlog"), status("todo", "todo")] },
  { type: { key: "bug" }, active: true, statuses: [status("triage", "backlog"), status("todo", "todo")] },
  { type: { key: "story" }, active: false, statuses: [] },
] as unknown as ProjectIssueType[];

test("pasted text gives one title a line, trimmed, without empty lines", () => {
  expect(pastedTitles("  First \r\n\nSecond\rThird\n   \n")).toEqual({ titles: ["First", "Second", "Third"], left: 0 });
  expect(pastedTitles("One line")).toEqual({ titles: ["One line"], left: 0 });
  expect(pastedTitles("\n \n")).toEqual({ titles: [], left: 0 });
});

test("a pasted list loses its markers: bullets, numbers and check boxes", () => {
  expect(pastedTitles("- One\n* Two\n• Three\n1. Four\n2) Five\n[ ] Six\n[x] Seven\n-not a marker").titles)
    .toEqual(["One", "Two", "Three", "Four", "Five", "Six", "Seven", "-not a marker"]);
});

test("a paste makes at most 50 issues and counts the lines left out; a title is cut at 500 characters", () => {
  const many = pastedTitles(Array.from({ length: 53 }, (_, at) => `Line ${String(at)}`).join("\n"));
  expect(many.titles).toHaveLength(50);
  expect(many.titles.at(-1)).toBe("Line 49");
  expect(many.left).toBe(3);
  expect(pastedTitles(`${"x".repeat(600)}\nShort`).titles[0]).toHaveLength(500);
});

test("the composer offers the active types and starts with the last one chosen, else Task, else the first", () => {
  expect(creatableTypes(types).map((item) => item.type.key)).toEqual(["task", "bug"]);
  expect(creatableTypes(undefined)).toEqual([]);
  expect(startingType(types, "bug")).toBe("bug");
  expect(startingType(types, "story")).toBe("task");
  expect(startingType(types, "gone")).toBe("task");
  expect(startingType([types[1]] as ProjectIssueType[], "task")).toBe("bug");
  expect(startingType(undefined, "bug")).toBe("task");
});

test("an issue of another type goes to the same status, else the first of its category in that type's workflow", () => {
  expect(statusFor(types, "bug", status("todo", "todo")).id).toBe("todo");
  expect(statusFor(types, "bug", status("backlog", "backlog")).id).toBe("triage");
  expect(statusFor(types, "task", status("backlog", "backlog")).id).toBe("backlog");
  expect(statusFor(types, "story", status("backlog", "backlog")).id).toBe("backlog");
  expect(statusFor(undefined, "bug", status("x", "active")).id).toBe("x");
});
