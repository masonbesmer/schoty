import type { components } from "@schoty/sdk";

type Binding = components["schemas"]["FieldBindingInput"];
type Definition = components["schemas"]["FieldDefinition"];
type TypeInput = components["schemas"]["ProjectIssueTypeInput"];

/**
 * The fields a project type form shows: every active or bound workspace field when the workspace list loaded; for someone who
 * may not read it (a project manager, A07-1), the bound fields from the project's own type list; nothing while it loads.
 */
export function shownFields(all: Definition[] | undefined, allFailed: boolean, bound: Binding[], definitions: Definition[]): Definition[] | undefined {
  const ids = new Set(bound.map((field) => field.fieldId));
  if (all) return all.filter((field) => field.definition.active || ids.has(field.id));
  return allFailed ? definitions : undefined;
}

/** What a project type's form holds: whether the type takes new issues, the fields it uses and those required on create. */
export type Ticks = { active: boolean; used: string[]; required: string[] };
export const bindingTicks = (config: { active: boolean; fields: Binding[] }): Ticks => ({
  active: config.active, used: config.fields.map((field) => field.fieldId).sort(), required: config.fields.filter((field) => field.required).map((field) => field.fieldId).sort(),
});

/** Ticks or unticks a field. A required field is a used one: requiring it uses it, and no longer using it no longer requires it (P18-005). */
export function tick(ticks: Ticks, column: "used" | "required", field: string, on: boolean): Ticks {
  const set = (ids: string[], to: boolean) => [...ids.filter((id) => id !== field), ...(to ? [field] : [])].sort();
  return { ...ticks,
    used: column === "used" || on ? set(ticks.used, on) : ticks.used,
    required: column === "required" || !on ? set(ticks.required, on) : ticks.required };
}

/**
 * The body of a project type save. Field bindings go only when the form showed them; otherwise `fields` is left out and the
 * server keeps the bindings (A07-1). A binding's default, which the form does not show, is kept.
 */
export function typeInput({ active, used, required }: Ticks, shown: Definition[] | undefined, bound: Binding[]): TypeInput {
  if (!shown) return { active };
  const defaults = new Map(bound.map((field) => [field.fieldId, field.default]));
  return {
    active,
    fields: shown.filter((field) => used.includes(field.id)).map((field) => {
      const value = defaults.get(field.id);
      return { fieldId: field.id, required: required.includes(field.id), ...(value && { default: value }) };
    }),
  };
}
