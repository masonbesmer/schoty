import { expect, test } from "vitest";
import { age, dropIndex } from "./IssueRows.tsx";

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
