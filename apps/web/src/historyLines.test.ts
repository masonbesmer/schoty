import { describe, expect, it } from "vitest";
import { dayLabel, foldEdits } from "./historyLines.ts";

describe("dayLabel (the activity's day separators)", () => {
  it("says Today and Yesterday, else the day, with the year only when it is another one", () => {
    expect(dayLabel("2026-12-29", "2026-12-29")).toBe("Today");
    expect(dayLabel("2026-12-28", "2026-12-29")).toBe("Yesterday");
    expect(dayLabel("2026-12-31", "2027-01-01")).toBe("Yesterday");
    expect(dayLabel("2026-12-20", "2026-12-29")).not.toMatch(/2026/u);
    expect(dayLabel("2025-12-20", "2026-12-29")).toMatch(/2025/u);
  });
});

type Row = { id: string; kind: string; occurredAt: string; changes?: { field: string }[] };
const edit = (id: string, at: string, ...fields: string[]): Row => ({ id, kind: "issue.updated", occurredAt: at, changes: fields.map((field) => ({ field })) });
const ids = (entries: Row[]) => foldEdits(entries).map((line) => [line.entry.id, line.count, line.first]);

describe("foldEdits (R03b-15)", () => {
  it("folds a run of description-only edits into its newest one, with their number and the oldest's time", () => {
    expect(ids([edit("d", "10:04", "description"), edit("c", "10:03", "description"), edit("b", "10:02", "description"), edit("a", "10:01", "description")]))
      .toEqual([["d", 4, "10:01"]]);
  });
  it("leaves a single description edit as it is", () => {
    expect(ids([edit("a", "10:01", "description")])).toEqual([["a", 1, "10:01"]]);
  });
  it("folds only consecutive edits: another change between two runs keeps them apart, in order", () => {
    expect(ids([edit("e", "10:05", "description"), edit("d", "10:04", "description"), { id: "c", kind: "issue.transitioned", occurredAt: "10:03" },
      edit("b", "10:02", "description"), edit("a", "10:01", "description")])).toEqual([["e", 2, "10:04"], ["c", 1, "10:03"], ["b", 2, "10:01"]]);
  });
  it("never folds changes that carry values or are deliberate acts of their own", () => {
    expect(ids([edit("c", "10:03", "title"), edit("b", "10:02", "title"), edit("a", "10:01", "description", "title")])).toHaveLength(3);
    expect(ids([edit("b", "10:02", "description"), edit("a", "10:01", "description", "priority")])).toHaveLength(2);
    expect(ids([{ id: "b", kind: "comment.updated", occurredAt: "10:02", changes: [{ field: "description" }] }, edit("a", "10:01", "description")])).toHaveLength(2);
    expect(ids([edit("b", "10:02"), edit("a", "10:01")])).toHaveLength(2);
  });
  it("an empty group has no lines", () => { expect(foldEdits([])).toEqual([]); });
});
