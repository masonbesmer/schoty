import { expect, test } from "vitest";
import { age } from "./IssueRows.tsx";

test("age names the largest whole unit", () => {
  const now = Date.parse("2026-12-23T12:00:00Z");
  const back = (days: number) => new Date(now - days * 86_400_000).toISOString();
  expect([0, 1, 13, 14, 69, 70, 364, 365, 800].map((days) => age(back(days), now))).toEqual(["today", "1d", "13d", "2w", "9w", "2mo", "12mo", "1y", "2y"]);
  expect(age(back(-2), now)).toBe("today");
});
