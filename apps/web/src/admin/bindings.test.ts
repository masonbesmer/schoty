import type { components } from "@schoty/sdk";
import { describe, expect, it } from "vitest";
import { bindingTicks, changedTypes, fieldCount, fieldMarks, marksAfter, mergeMarks, shownFields, tick, typeInput, typesText, withField } from "./bindings.ts";

type Definition = components["schemas"]["FieldDefinition"];
const field = (id: string, active = true) => ({ id, definition: { name: id, kind: "text", active } }) as unknown as Definition;
const bound = [{ fieldId: "a", required: true, default: { text: "x" } }] as components["schemas"]["FieldBindingInput"][];

describe("project type form (A07-1)", () => {
  it("sends no fields while the field list has not loaded, so the server keeps the bindings", () => {
    const shown = shownFields(undefined, false, bound, [field("a")]);
    expect(shown).toBeUndefined();
    expect(typeInput({ active: true, used: ["a"], required: ["a"] }, shown, bound)).toEqual({ active: true });
  });

  it("shows a project manager the bound fields and sends them back with their defaults", () => {
    const shown = shownFields(undefined, true, bound, [field("a")]);
    expect(shown?.map((item) => item.id)).toEqual(["a"]);
    expect(typeInput({ ...bindingTicks({ active: false, fields: bound }) }, shown, bound)).toEqual({
      active: false, fields: [{ fieldId: "a", required: true, default: { text: "x" } }],
    });
  });

  it("offers an admin every active field plus inactive bound ones", () => {
    const shown = shownFields([field("a", false), field("b"), field("c", false)], false, bound, []);
    expect(shown?.map((item) => item.id)).toEqual(["a", "b"]);
  });

  it("uses a field that becomes required, and no longer requires one that is not used (P18-005)", () => {
    const none = { active: true, used: [], required: [] };
    expect(tick(none, "required", "b", true)).toEqual({ active: true, used: ["b"], required: ["b"] });
    expect(tick({ active: true, used: ["b"], required: ["b"] }, "used", "b", false)).toEqual(none);
    expect(tick({ active: true, used: ["b"], required: ["b"] }, "required", "b", false)).toEqual({ active: true, used: ["b"], required: [] });
  });
});

describe("a field across the project's types (ADR 0197)", () => {
  const config = (key: string, fields: components["schemas"]["FieldBindingInput"][], active = true) => ({ type: { key }, active, fields });
  const configs = [config("bug", [{ fieldId: "a", required: true, default: { text: "x" } }, { fieldId: "b", required: false }]), config("epic", [], false), config("task", [{ fieldId: "a", required: false }])];

  it("reads which types use and require it", () => {
    expect(fieldMarks(configs, "a")).toEqual({ used: ["bug", "task"], required: ["bug"] });
    expect(fieldMarks(configs, "c")).toEqual({ used: [], required: [] });
  });

  it("asks only for the types that change", () => {
    expect(changedTypes(configs, "a", { used: ["bug", "epic"], required: ["bug"] }).map((item) => item.type.key)).toEqual(["epic", "task"]);
    expect(changedTypes(configs, "a", { used: ["bug", "task"], required: ["bug", "task"] }).map((item) => item.type.key)).toEqual(["task"]);
    expect(changedTypes(configs, "a", fieldMarks(configs, "a"))).toEqual([]);
  });

  it("sends the type's other fields, its defaults and its state back as they are", () => {
    const [bug, epic] = configs;
    expect(bug && withField(bug, "a", { used: ["bug"], required: [] })).toEqual({ active: true, fields: [{ fieldId: "a", required: false, default: { text: "x" } }, { fieldId: "b", required: false }] });
    expect(bug && withField(bug, "a", { used: [], required: [] })).toEqual({ active: true, fields: [{ fieldId: "b", required: false }] });
    expect(epic && withField(epic, "a", { used: ["epic"], required: ["epic"] })).toEqual({ active: false, fields: [{ fieldId: "a", required: true }] });
  });

  it("knows what is stored when only some types were saved", () => {
    expect(marksAfter({ used: ["bug", "task"], required: ["bug"] }, { used: ["epic"], required: ["epic"] }, ["epic", "bug"])).toEqual({ used: ["epic", "task"], required: ["epic"] });
  });

  it("puts two people's ticks together, unless one requires what the other stopped using", () => {
    const base = { active: true, used: ["a", "b"], required: ["b"] };
    expect(mergeMarks(base, { active: true, used: ["a", "b", "c"], required: ["b", "c"] }, { active: false, used: ["a", "b", "d"], required: [] }))
      .toEqual({ active: false, used: ["a", "b", "c", "d"], required: ["c"] });
    expect(mergeMarks(base, { active: false, used: ["b"], required: ["b"] }, { active: true, used: ["a", "b", "d"], required: ["b"] })).toEqual({ active: false, used: ["b", "d"], required: ["b"] });
    expect(mergeMarks(base, { ...base, required: ["a", "b"] }, { ...base, used: ["b"] })).toBeUndefined();
    expect(mergeMarks(base, { ...base, used: ["b"] }, { ...base, required: ["a", "b"] })).toBeUndefined();
  });

  it("names the types in a few words", () => {
    const all = ["Bug", "Epic", "Story", "Task"].map((name) => ({ key: name.toLowerCase(), name }));
    expect(typesText(all, ["bug", "epic", "story", "task"])).toBe("All types");
    expect(typesText(all, ["bug", "story", "task"])).toBe("All but Epic");
    expect(typesText(all, ["task", "bug"])).toBe("Bug, Task");
    expect(typesText(all, [])).toBe("");
    expect(typesText(all.slice(0, 1), ["bug"])).toBe("Bug");
    expect(typesText(all.slice(0, 3), ["bug", "epic"])).toBe("Bug, Epic");
  });

  it("counts a type's fields", () => {
    expect(fieldCount({ used: [], required: [] })).toBe("No fields");
    expect(fieldCount({ used: ["a"], required: [] })).toBe("1 field");
    expect(fieldCount({ used: ["a", "b"], required: ["a"] })).toBe("2 fields, 1 required");
  });
});
