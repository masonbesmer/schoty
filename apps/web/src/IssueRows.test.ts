import { expect, test } from "vitest";
import { age, dropIndex, foldsBacklog, inCategories } from "./IssueRows.tsx";
import { groupsOf } from "./IssueTable.tsx";
import { statusName, type Issue, type ProjectIssueType } from "./issues.ts";

test("age names the largest whole unit", () => {
  const now = Date.parse("2026-12-23T12:00:00Z");
  const back = (days: number) => new Date(now - days * 86_400_000).toISOString();
  expect([0, 1, 13, 14, 69, 70, 364, 365, 800].map((days) => age(back(days), now))).toEqual(["today", "1d", "13d", "2w", "9w", "2mo", "12mo", "1y", "2y"]);
  expect(age(back(-2), now)).toBe("today");
});

test("a dropped backlog row lands at the edge the drop line showed", () => {
  // Rows a b c d e; dragging c (2). Positions are those of the list with c taken out: a b d e.
  expect(dropIndex(2, 0, "before")).toBe(0);
  expect(dropIndex(2, 0, "after")).toBe(1);
  expect(dropIndex(2, 4, "before")).toBe(3);
  expect(dropIndex(2, 4, "after")).toBe(4);
  // Beside its own place nothing moves: the result is where it started.
  expect(dropIndex(2, 1, "after")).toBe(2);
  expect(dropIndex(2, 3, "before")).toBe(2);
  // A drag that did not start on this page lands at the row, as before.
  expect(dropIndex(undefined, 3, "after")).toBe(3);
});

test("issues whose workflow could not be read are not put under a status or category that is not theirs (REV1-3)", () => {
  const issue = (id: string, projectId: string) => ({ id, projectId, type: "task", status: "s1" }) as Issue;
  const issues = [issue("1", "known"), issue("2", "unread")];
  const types = [{ type: { key: "task" }, statuses: [{ id: "s1", name: "Doing", category: "active" }] }] as unknown as ProjectIssueType[];
  const typesOf = (project: string) => project === "known" ? types : undefined;
  const names = { status: (item: Issue) => statusName(typesOf(item.projectId), item), typesOf } as Parameters<typeof groupsOf>[2];
  expect(groupsOf(issues, "status", names).map((group) => [group.label, group.issues.map((item) => item.id)])).toEqual([["Doing", ["1"]], ["Status not loaded", ["2"]]]);
  // None could be read: one list, without a group's head.
  expect(groupsOf(issues.slice(1), "status", names)).toMatchObject([{ label: "", issues: [{ id: "2" }] }]);
  const category = (item: Issue) => item.projectId === "known" ? "active" as const : undefined;
  expect(inCategories(issues, category).map((group) => group.label)).toEqual(["In progress", "Status not loaded"]);
  expect(inCategories(issues.slice(1), category).map((group) => group.label)).toEqual([""]);
});

test("a saved list folds its backlog only where open work is left in view", () => {
  expect(foldsBacklog(["backlog", "todo"])).toBe(true);
  expect(foldsBacklog(["done", "active", "backlog"])).toBe(true);
  // Done and Canceled start folded too: every row would be out of sight.
  expect(foldsBacklog(["backlog", "done", "canceled"])).toBe(false);
  expect(foldsBacklog(["backlog"])).toBe(false);
  expect(foldsBacklog([undefined])).toBe(false);
});
