import type { Issue } from "@schoty/sdk";
import { describe, expect, it } from "vitest";
import { newer, untouched } from "./conflict.ts";
import { rebase } from "./edits.ts";

const text = (value: string) => ({ schemaVersion: 1, type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text: value }] }] });
const issue = (change: object) => ({ version: 1, title: "A", description: text("x"), priority: "low", assigneeIds: ["1", "2"], labelIds: [], ...change }) as unknown as Issue;

describe("saving over someone else's version", () => {
  it("is no conflict when they changed another field", () => {
    const before = issue({});
    expect(untouched({ description: text("mine") as never }, before, issue({ priority: "high", title: "B" }))).toBe(true);
    expect(untouched({ assigneeIds: ["1"] }, before, issue({ assigneeIds: ["2", "1"], dueDate: "2027-01-01" }))).toBe(true);
    expect(untouched({ dueDate: { value: "2027-02-01" } }, before, issue({ title: "B" }))).toBe(true);
  });

  it("is one when they changed the same field", () => {
    const before = issue({});
    expect(untouched({ description: text("mine") as never }, before, issue({ description: text("theirs") }))).toBe(false);
    expect(untouched({ assigneeIds: ["1"] }, before, issue({ assigneeIds: ["1", "2", "3"] }))).toBe(false);
    expect(untouched({ dueDate: { value: null } }, before, issue({ dueDate: "2027-01-01" }))).toBe(false);
    expect(untouched({ title: "mine", priority: "none" }, before, issue({ priority: "high" }))).toBe(false);
  });

  it("is none when only a mentioned issue was renamed or changed its status", () => {
    const ref = (title: string) => ({ schemaVersion: 1, type: "doc", content: [{ type: "paragraph", content: [{ type: "issueRef", attrs: { id: "1", key: "A-1", title, statusName: title } }] }] });
    expect(untouched({ description: text("mine") as never }, issue({ description: ref("Old") }), issue({ description: ref("New"), priority: "high" }))).toBe(true);
  });

  it("compares custom fields one by one", () => {
    const with_ = (a: string, b: string) => issue({ customFields: [{ fieldId: "a", value: { text: a } }, { fieldId: "b", value: { text: b } }] });
    expect(untouched({ customFields: [{ fieldId: "a", value: { text: "mine" } }] }, with_("1", "1"), with_("1", "2"))).toBe(true);
    expect(untouched({ customFields: [{ fieldId: "a", value: { text: "mine" } }] }, with_("1", "1"), with_("2", "1"))).toBe(false);
    expect(untouched({ customFields: [{ fieldId: "a", value: { text: "mine" } }] }, issue({}), with_("2", "1"))).toBe(false);
  });

  it("starts from the later copy of the issue", () => {
    expect(newer(issue({ version: 3 }), issue({ version: 5 }))?.version).toBe(5);
    expect(newer(issue({ version: 6 }), issue({ version: 5 }))?.version).toBe(6);
    expect(newer(undefined, issue({ version: 5 }))?.version).toBe(5);
  });
});

describe("edits over a refetch", () => {
  const edited = { version: 3, base: { name: "A" }, value: { name: "mine" } };
  it("takes in a new version when nothing was typed", () => {
    expect(rebase({ version: 3, base: { name: "A" }, value: { name: "A" } }, 4, { name: "B" })).toEqual({ version: 4, base: { name: "B" }, value: { name: "B" } });
  });
  it("keeps the edit and moves on when something else changed", () => {
    expect(rebase(edited, 4, { name: "A" })).toEqual({ version: 4, base: { name: "A" }, value: { name: "mine" } });
    expect(rebase(edited, 4, { name: "mine" })).toEqual({ version: 4, base: { name: "mine" }, value: { name: "mine" } });
  });
  it("stays on its version when the same thing changed, so a save is refused and not an overwrite", () => {
    expect(rebase(edited, 4, { name: "theirs" })).toBe(edited);
  });
  it("still knows that a save did nothing when it moves on, so the form can say so", () => {
    expect(rebase({ ...edited, missed: true }, 4, { name: "A" })).toEqual({ version: 4, base: { name: "A" }, value: { name: "mine" }, missed: true });
    expect(rebase({ version: 3, base: { name: "A" }, value: { name: "A" }, missed: true }, 4, { name: "B" })).toEqual({ version: 4, base: { name: "B" }, value: { name: "B" } });
  });
});
