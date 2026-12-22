import { expect, test } from "vitest";
import { ownColumns, sharedStatuses } from "./boardColumns.ts";

const map = (status: string, isDefault: boolean, type = "task") => ({ projectId: "p", type, status, default: isDefault });
const status = (id: string, category: "todo" | "active" | "done") => ({ id, name: id, category, color: "#456789" });
const statuses = [status("todo", "todo"), status("active", "active"), status("review", "active"), status("done", "done")];
const columns = [{ name: "To do", mappings: [map("todo", true)] }, { name: "In progress", mappings: [map("active", true), map("review", false), map("active", true, "bug")] }, { name: "Done", mappings: [map("done", true)] }];

test("names the statuses that share another one's column", () => {
  expect(sharedStatuses(columns, "p", "task", statuses).map((item) => item.id)).toEqual(["review"]);
  expect(sharedStatuses(columns, "p", "bug", statuses)).toEqual([]);
  expect(sharedStatuses(columns, "other", "task", statuses)).toEqual([]);
});

test("gives each its own column after the one it shared, once", () => {
  const [review] = sharedStatuses(columns, "p", "task", statuses);
  const next = ownColumns(columns, "p", "task", review ? [review] : []);
  expect(next.map((column) => column.name)).toEqual(["To do", "In progress", "review", "Done"]);
  expect(next[1]?.mappings).toEqual([map("active", true), map("active", true, "bug")]);
  expect(next[2]?.mappings).toEqual([map("review", false)]);
  expect(sharedStatuses(next, "p", "task", statuses)).toEqual([]);
  // A second type's status of the same name joins that column.
  const bug = [...next.slice(0, 1), { name: "In progress", mappings: [map("active", true, "bug"), map("review", false, "bug")] }, ...next.slice(2)];
  expect(ownColumns(bug, "p", "bug", [status("review", "active")])[2]?.mappings).toEqual([map("review", false), map("review", false, "bug")]);
});
