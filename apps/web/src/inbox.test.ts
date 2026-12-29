import { describe, expect, it } from "vitest";
import { arrived, distinctIssues, groupNotifications, leavePages, markInPages, readSnooze, snoozeChoices, snoozeWhen, wereIn, workBuckets } from "./inbox.ts";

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

describe("leavePages (snooze, Done, back to the inbox: ADR 0212)", () => {
  const pages: { items: { id: string; readAt?: string }[]; unreadCount: number; kindUnreadCount?: number; total?: number }[] = [
    { items: [{ id: "a" }, { id: "b", readAt: at(1) }], unreadCount: 4, kindUnreadCount: 2, total: 3 }, { items: [{ id: "c" }], unreadCount: 4, total: 3 }];
  it("takes the rows out of every page, with the total and, leaving the inbox, the unread counts", () => {
    const left = leavePages(pages, new Set(["a", "b", "c"]), true);
    expect(left.map((page) => page.items.length)).toEqual([0, 0]);
    expect(left[0]).toMatchObject({ unreadCount: 2, kindUnreadCount: 0, total: 0 });
  });
  it("keeps the inbox's counts when the rows leave another list", () => {
    expect(leavePages(pages, new Set(["a"]), false)[0]).toMatchObject({ unreadCount: 4, kindUnreadCount: 2, total: 2 });
  });
});

describe("wereIn (Undo of a snooze, Done or move: ADR 0212)", () => {
  it("puts each back where it was: archived, snoozed until its own time if still to come, else in the inbox", () => {
    const now = Date.parse(at(30));
    const group = [{ id: "a", archivedAt: at(1) }, { id: "b", snoozedUntil: at(40) }, { id: "c", snoozedUntil: at(40) }, { id: "d", snoozedUntil: at(50) },
      { id: "e", snoozedUntil: at(10) }, { id: "f" }];
    expect(wereIn(group, now).map(({ items, change }) => [items.map((n) => n.id).join(""), change])).toEqual([
      ["a", { archived: true }], ["ef", { archived: false, snoozedUntil: null }], ["bc", { snoozedUntil: at(40) }], ["d", { snoozedUntil: at(50) }]]);
  });
});

describe("snooze times (ADR 0212)", () => {
  const zone = "Europe/Berlin";
  const choices = (iso: string) => Object.fromEntries(snoozeChoices(new Date(iso), zone).map((choice) => [choice.id, choice.until]));
  it("offers later today at a full hour, tomorrow at 9:00 and next Monday at 9:00, in the person's zone", () => {
    // Tuesday 11:20 in Berlin.
    expect(choices("2026-12-29T10:20:00Z")).toEqual({ later: "2026-12-29T14:00:00.000Z", tomorrow: "2026-12-30T08:00:00.000Z", week: "2027-01-04T08:00:00.000Z" });
    // On the hour, three hours on is already a full hour.
    expect(choices("2026-12-29T10:00:00Z").later).toBe("2026-12-29T13:00:00.000Z");
    // On a Monday, next week is the Monday after.
    expect(choices("2027-01-04T08:00:00Z").week).toBe("2027-01-11T08:00:00.000Z");
  });
  it("leaves out later today when three hours on is tomorrow", () => {
    expect(snoozeChoices(new Date("2026-12-29T20:30:00Z"), zone).map((choice) => choice.id)).toEqual(["tomorrow", "week"]);
  });
  it("says when a snooze ends as briefly as a row needs", () => {
    const now = new Date("2026-12-29T10:20:00Z");
    expect(snoozeWhen("2026-12-29T14:00:00Z", zone, now)).toMatch(/^today 3:00/u);
    expect(snoozeWhen("2026-12-30T08:00:00Z", zone, now)).toMatch(/^Wed 9:00/u);
    expect(snoozeWhen("2027-01-12T08:00:00Z", zone, now)).toMatch(/Jan 12.*9:00/u);
  });
  it("reads a typed time in words, a day alone at 9:00, and refuses the past and more than a year", () => {
    const now = new Date("2026-12-29T10:20:00Z");
    expect(readSnooze("tomorrow 14:30", zone, now)).toEqual({ until: "2026-12-30T13:30:00.000Z" });
    expect(readSnooze("tomorrow", zone, now)).toEqual({ until: "2026-12-30T08:00:00.000Z" });
    expect(readSnooze("2026-12-28 9:00", zone, now)).toHaveProperty("refused");
    expect(readSnooze("2028-06-01 9:00", zone, now)).toHaveProperty("refused");
    expect(readSnooze("whenever", zone, now)).toHaveProperty("refused");
    expect(readSnooze("  ", zone, now)).toHaveProperty("refused");
  });
});
