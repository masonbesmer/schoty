import { describe, expect, it } from "vitest";
import { wentTo, withHeldValue } from "./fieldSave.ts";
import type { Issue } from "./issues.ts";

const place = (group: string, folded = false) => ({ group, folded });

describe("a change made in a row (ADR 0198)", () => {
  it("says where the row went, and nothing when it is where it was", () => {
    expect(wentTo([place("High")], [place("High")])).toBe("");
    expect(wentTo([place("")], [place("")])).toBe("");
    expect(wentTo([place("High")], [place("Low")])).toBe("It is now in the group Low.");
    expect(wentTo([place("To do")], [place("Done", true)])).toBe("It is now in the group Done, which is folded.");
    expect(wentTo([place("High")], [])).toBe("It is no longer shown in this list.");
  });
  it("says nothing where no list shows the issue (its own view)", () => {
    expect(wentTo([], [])).toBe("");
  });
  it("shows the chosen value until the list has the version that holds it", () => {
    const issue = { id: "i", version: 3, priority: "low" } as Issue;
    expect(withHeldValue(issue, { patch: { priority: "high" } }).priority).toBe("high");
    expect(withHeldValue(issue, { patch: { priority: "high" }, version: 4 }).priority).toBe("high");
    expect(withHeldValue({ ...issue, version: 4, priority: "urgent" }, { patch: { priority: "high" }, version: 4 }).priority).toBe("urgent");
    expect(withHeldValue(issue, undefined)).toBe(issue);
  });
});
