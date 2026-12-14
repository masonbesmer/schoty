import { describe, expect, it } from "vitest";
import type { Issue, WorkflowStatus } from "./issues.ts";
import { allProps, groupChildren, parseGrouping, parseOrder, parseProps, propsParam, sortChildren, type Info } from "./subissues.ts";

const issue = (key: string, extra: Partial<Issue>): Issue => ({
  id: key, projectId: "p", key, number: 1, title: key, type: "task", status: "todo", priority: "none", dueDate: null,
  createdAt: "2026-12-01T00:00:00Z", updatedAt: "2026-12-01T00:00:00Z", version: 1, description: { type: "doc", content: [] }, assigneeIds: [], labelIds: [], ...extra,
} as Issue);
const statuses: Record<string, WorkflowStatus> = {
  backlog: { key: "backlog", name: "Backlog", category: "backlog" } as WorkflowStatus,
  todo: { key: "todo", name: "To do", category: "todo" } as WorkflowStatus,
  active: { key: "active", name: "In progress", category: "active" } as WorkflowStatus,
  done: { key: "done", name: "Done", category: "done" } as WorkflowStatus,
};
const info: Info = { status: (i) => statuses[i.status], statusName: (i) => statuses[i.status]?.name ?? i.status, typeName: (i) => i.type };
const a = issue("A-1", { status: "done", priority: "low", updatedAt: "2026-12-03T00:00:00Z", dueDate: "2026-12-20" });
const b = issue("A-2", { status: "backlog", priority: "urgent", updatedAt: "2026-12-02T00:00:00Z" });
const c = issue("A-3", { status: "active", priority: "high", updatedAt: "2026-12-04T00:00:00Z", dueDate: "2026-12-10" });

describe("sub-issue view settings (ADR 0092)", () => {
  it("orders by status category, priority, modified and due date; Manual keeps the server's order", () => {
    const keys = (order: Parameters<typeof sortChildren>[1]) => sortChildren([a, b, c], order, info).map((item) => item.key);
    expect(keys("manual")).toEqual(["A-1", "A-2", "A-3"]);
    expect(keys("status")).toEqual(["A-2", "A-3", "A-1"]);
    expect(keys("priority")).toEqual(["A-2", "A-3", "A-1"]);
    expect(keys("updated")).toEqual(["A-3", "A-1", "A-2"]);
    expect(keys("due")).toEqual(["A-3", "A-1", "A-2"]);
  });
  it("groups as one No grouping group, or per status in category order", () => {
    expect(groupChildren([a, b], "none", info).map((group) => [group.label, group.issues.length])).toEqual([["No grouping", 2]]);
    expect(groupChildren([a, b, c], "status", info).map((group) => group.label)).toEqual(["Backlog", "In progress", "Done"]);
    expect(groupChildren([a, b, c], "priority", info).map((group) => group.label)).toEqual(["Urgent", "High", "Low"]);
  });
  it("reads and writes the remembered settings, falling back to Huly's defaults", () => {
    expect(parseOrder("nope")).toBe("manual");
    expect(parseGrouping("status")).toBe("status");
    expect(parseProps(undefined)).toEqual(allProps);
    expect(parseProps("assignee,key")).toEqual(["key", "assignee"]);
    expect(parseProps("-")).toEqual([]);
    expect(propsParam([])).toBe("-");
    expect(propsParam(allProps)).toBe("");
  });
});
