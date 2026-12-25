import { describe, expect, it } from "vitest";
import { doneColumn } from "./boardDone.ts";
import type { Issue, ProjectIssueType } from "./issues.ts";

const types = [{ type: { key: "task" }, statuses: [{ id: "todo", name: "To do", category: "todo" }, { id: "done", name: "Done", category: "done" }, { id: "shipped", name: "Shipped", category: "done" },
  { id: "canceled", name: "Canceled", category: "canceled" }] }] as unknown as ProjectIssueType[];
const issue = { projectId: "p", type: "task", status: "todo" } as Issue;
const column = (id: string, ...statuses: string[]) => ({ id, name: id, mappings: statuses.map((name) => ({ projectId: "p", type: "task", status: name.replace("*", ""), default: name.endsWith("*") })) });

describe("Move to Done (ADR 0198)", () => {
  it("takes the first done status in the workflow's order that has a column", () => {
    expect(doneColumn([column("a", "todo"), column("b", "shipped"), column("c", "done")], types, issue)).toMatchObject({ column: "c", status: { name: "Done" } });
    expect(doneColumn([column("a", "todo"), column("b", "shipped")], types, issue)).toMatchObject({ column: "b", status: { name: "Shipped" } });
  });
  it("goes by the status a column of several gives", () => {
    expect(doneColumn([column("closed", "canceled", "done")], types, issue)).toMatchObject({ status: { name: "Done" } });
    expect(doneColumn([column("closed", "canceled*", "done")], types, issue)).toBeUndefined();
  });
  it("is not offered for a done card, nor where no column of its project and type takes a done status", () => {
    expect(doneColumn([column("c", "done")], types, { ...issue, status: "shipped" })).toBeUndefined();
    expect(doneColumn([column("a", "todo")], types, issue)).toBeUndefined();
    expect(doneColumn([column("c", "done")], types, { ...issue, projectId: "other" })).toBeUndefined();
    expect(doneColumn([column("c", "done")], undefined, issue)).toBeUndefined();
  });
});
