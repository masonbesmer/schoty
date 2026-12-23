import { describe, expect, it } from "vitest";
import { firstEntries, inLayoutOrder, narrowerThan, viewGroups } from "./dashboards.ts";

const atlas = { id: "a", name: "Atlas" };
const board = { id: "1", name: "Board", scope: "project", scopeId: "a" } as const;
const mine = { id: "2", name: "Mine", scope: "personal" } as const;
const shared = { id: "3", name: "Board", scope: "workspace" } as const;

describe("dashboard editor", () => {
  it("groups views and tells two of one name apart (P05-001)", () => {
    expect(viewGroups([board, mine, shared, { ...board, id: "4", scopeId: "gone" }], [atlas])).toEqual([
      { name: "Only me", views: [{ id: "2", label: "Mine" }] }, { name: "Workspace", views: [{ id: "3", label: "Board · Workspace" }] },
      { name: "Atlas", views: [{ id: "1", label: "Board · Atlas" }] }, { name: "Another project", views: [{ id: "4", label: "Board · Another project" }] },
    ]);
  });
  it("finds views fewer people see than the dashboard (P05-011)", () => {
    expect([narrowerThan(mine, "personal", ""), narrowerThan(shared, "workspace", ""), narrowerThan(board, "project", "a"), narrowerThan(undefined, "workspace", "")]).toEqual([false, false, false, false]);
    expect([narrowerThan(mine, "project", "a"), narrowerThan(board, "workspace", ""), narrowerThan(board, "project", "b")]).toEqual([true, true, true]);
  });
  it("lists the first days of an agenda", () => {
    expect(firstEntries([{ entries: [1, 2] }, { entries: [] }, { entries: [3, 4] }, { entries: [5] }], 4)).toEqual([{ entries: [1, 2] }, { entries: [] }, { entries: [3] }]);
  });
  it("reads widgets row by row (P05-008)", () => {
    expect(inLayoutOrder([{ x: 0, y: 4 }, { x: 6, y: 0 }, { x: 0, y: 0 }]).map((item) => item.at)).toEqual([2, 1, 0]);
  });
});
