import { describe, expect, it } from "vitest";
import { held, heldAs, unheld, wentTo, withHeld } from "./fieldSave.ts";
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
});

describe("the values a row shows until the list has them (ADR 0198)", () => {
  const issue = { id: "i", version: 3, priority: "low", dueDate: "2027-01-01" } as Issue;
  const seen = (now: Parameters<typeof withHeld>[1], on = issue) => { const { priority, dueDate } = withHeld(on, now); return [priority, dueDate]; };
  it("shows a value until the list has the version that holds it", () => {
    const chosen = held({}, { priority: "high" });
    expect(seen(chosen)[0]).toBe("high");
    const saved = heldAs(chosen, { priority: "high" }, 4);
    expect(seen(saved)[0]).toBe("high");
    expect(seen(saved, { ...issue, version: 4, priority: "urgent" })[0]).toBe("urgent");
    expect(withHeld(issue, {})).toBe(issue);
  });
  it("keeps the first of two quick changes in view, also when the second is refused", () => {
    const first = heldAs(held({}, { priority: "high" }), { priority: "high" }, 4);
    const both = held(first, { dueDate: "2027-02-02" });
    expect(seen(both)).toEqual(["high", "2027-02-02"]);
    expect(seen(heldAs(both, { dueDate: "2027-02-02" }, 5), { ...issue, version: 4, priority: "high" })).toEqual(["high", "2027-02-02"]);
    expect(seen(unheld(both, { dueDate: "2027-02-02" }))).toEqual(["high", "2027-01-01"]);
  });
  it("lets the answer for an earlier choice of the same field change nothing, and shows a cleared one", () => {
    const twice = held(held({}, { priority: "high" }), { priority: "urgent" });
    expect(heldAs(twice, { priority: "high" }, 4)).toEqual(twice);
    expect(unheld(twice, { priority: "high" })).toEqual(twice);
    expect(seen(held({}, { dueDate: undefined }))[1]).toBeUndefined();
  });
});
