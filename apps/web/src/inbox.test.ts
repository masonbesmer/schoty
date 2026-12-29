import { describe, expect, it } from "vitest";
import { arrived, distinctIssues, groupNotifications, markInPages, workBuckets } from "./inbox.ts";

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

describe("distinctIssues (P28-004)", () => {
  it("lists each issue once, unread while any of its notifications is", () => {
    const items = [{ id: "a", issueId: "1", readAt: at(1) }, { id: "b", issueId: "2" }, { id: "c", issueId: "1" }, { id: "d", issueId: "2" }];
    expect(distinctIssues(items).map((item) => item.id)).toEqual(["c", "b"]);
  });
});

describe("markInPages (optimistic read state)", () => {
  const pages: { items: { id: string; readAt?: string }[]; unreadCount: number; kindUnreadCount?: number }[] = [
    { items: [{ id: "a" }, { id: "b", readAt: at(1) }, { id: "c" }], unreadCount: 5, kindUnreadCount: 2 }, { items: [{ id: "d" }], unreadCount: 5 }];
  it("marks read, and leaves an unread-only list", () => {
    const all = markInPages(pages, new Set(["a", "d"]), true, false, at(9));
    expect(all[0]?.items.map((item) => item.readAt)).toEqual([at(9), at(1), undefined]);
    expect(all[0]?.unreadCount).toBe(3);
    expect(all[0]?.kindUnreadCount).toBe(0);
    const unread = markInPages(pages, new Set(["a"]), true, true, at(9));
    expect(unread[0]?.items.map((item) => item.id)).toEqual(["b", "c"]);
    expect(unread[0]?.unreadCount).toBe(4);
  });
  it("marks unread and counts only what changed", () => {
    const back = markInPages(pages, new Set(["a", "b"]), false, false, at(9));
    expect(back[0]?.items.map((item) => item.readAt)).toEqual([undefined, undefined, undefined]);
    expect(back[0]?.unreadCount).toBe(6);
    expect(back[1]?.unreadCount).toBe(5);
  });
});

describe("workBuckets", () => {
  it("lists each issue once: overdue, in progress, then by due date", () => {
    const active = (id: string) => id.startsWith("a");
    const buckets = workBuckets({ overdue: ["a-late", "late"], dueToday: ["a-today", "today"], upcoming: ["week"], later: ["a-later", "later"] }, active);
    expect(buckets).toEqual({ overdue: ["a-late", "late"], active: ["a-today", "a-later"], today: ["today"], week: ["week"], later: ["later"] });
  });
});

describe("arrived", () => {
  it("is nothing on the first drawing, then what is new", () => {
    expect(arrived(undefined, [{ id: "a" }])).toEqual([]);
    expect(arrived(new Set(["a"]), [{ id: "b" }, { id: "a" }])).toEqual([{ id: "b" }]);
  });
});
