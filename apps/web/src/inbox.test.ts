import { describe, expect, it } from "vitest";
import { groupNotifications } from "./inbox.ts";

const at = (minute: number) => new Date(Date.UTC(2026, 11, 17, 12, minute)).toISOString();
const n = (id: string, actorId: string, kind: string, minute: number) => ({ id, actorId, kind, createdAt: at(minute) });

describe("groupNotifications (A17-13)", () => {
  it("groups a run of the same person and kind close in time, and keeps short runs apart", () => {
    const items = [n("a", "mara", "assigned", 10), n("b", "mara", "assigned", 10), n("c", "mara", "assigned", 9),
      n("d", "mara", "status_changed", 9), n("e", "mara", "status_changed", 8), n("f", "ava", "commented", 1)];
    expect(groupNotifications(items).map((group) => group.map((item) => item.id))).toEqual([["a", "b", "c"], ["d"], ["e"], ["f"]]);
  });
  it("does not group across a long gap", () => {
    const items = [n("a", "mara", "assigned", 30), n("b", "mara", "assigned", 20), n("c", "mara", "assigned", 10)];
    expect(groupNotifications(items)).toHaveLength(3);
  });
});
