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

/**
 * The body of a project type save. Field bindings go only when the form showed them; otherwise `fields` is left out and the
 * server keeps the bindings (A07-1). A binding's default, which the form does not show, is kept.
 */
export function typeInput(active: boolean, shown: Definition[] | undefined, bound: Binding[], ticked: (name: string) => boolean): TypeInput {
  if (!shown) return { active };
  const defaults = new Map(bound.map((field) => [field.fieldId, field.default]));
  return {
    active,
    fields: shown.filter((field) => ticked(`field:${field.id}`)).map((field) => {
      const value = defaults.get(field.id);
      return { fieldId: field.id, required: ticked(`required:${field.id}`), ...(value && { default: value }) };
    }),
  };
}
