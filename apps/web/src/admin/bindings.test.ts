import type { components } from "@schoty/sdk";
import { describe, expect, it } from "vitest";
import { shownFields, typeInput } from "./bindings.ts";

type Definition = components["schemas"]["FieldDefinition"];
const field = (id: string, active = true) => ({ id, definition: { name: id, kind: "text", active } }) as unknown as Definition;
const bound = [{ fieldId: "a", required: true, default: { text: "x" } }] as components["schemas"]["FieldBindingInput"][];

describe("project type form (A07-1)", () => {
  it("sends no fields while the field list has not loaded, so the server keeps the bindings", () => {
    const shown = shownFields(undefined, false, bound, [field("a")]);
    expect(shown).toBeUndefined();
    expect(typeInput(true, shown, bound, () => true)).toEqual({ active: true });
  });

  it("shows a project manager the bound fields and sends them back with their defaults", () => {
    const shown = shownFields(undefined, true, bound, [field("a")]);
    expect(shown?.map((item) => item.id)).toEqual(["a"]);
    const ticked = new Set(["field:a", "required:a"]);
    expect(typeInput(false, shown, bound, (name) => ticked.has(name))).toEqual({
      active: false, fields: [{ fieldId: "a", required: true, default: { text: "x" } }],
    });
  });

  it("offers an admin every active field plus inactive bound ones", () => {
    const shown = shownFields([field("a", false), field("b"), field("c", false)], false, bound, []);
    expect(shown?.map((item) => item.id)).toEqual(["a", "b"]);
  });
});
