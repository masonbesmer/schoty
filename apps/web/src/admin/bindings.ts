import type { components } from "@schoty/sdk";
import { counted } from "../naming.ts";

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

/** What is used and what is required, by id. */
export type Marks = { used: string[]; required: string[] };
/** What a project type's form holds: whether the type takes new issues, the fields it uses and those required on create. */
export type Ticks = Marks & { active: boolean };
export const bindingTicks = (config: { active: boolean; fields: Binding[] }): Ticks => ({
  active: config.active, used: config.fields.map((field) => field.fieldId).sort(), required: config.fields.filter((field) => field.required).map((field) => field.fieldId).sort(),
});

/** Ticks or unticks a field. A required field is a used one: requiring it uses it, and no longer using it no longer requires it (P18-005). */
export function tick<T extends Marks>(ticks: T, column: "used" | "required", field: string, on: boolean): T {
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

type Config = { type: { key: string }; active: boolean; fields: Binding[] };

/** The same settings seen from a field (ADR 0197): the types that use it and those that require it, by key. */
export const fieldMarks = (configs: Config[], field: string): Marks => {
  const having = (test: (binding: Binding) => boolean) => configs.filter((config) => config.fields.some((item) => item.fieldId === field && test(item))).map((config) => config.type.key).sort();
  return { used: having(() => true), required: having((item) => item.required) };
};

/** The body of a save of one field on one type: its other fields go back as they are, and so does the field's default. */
export function withField({ type, active, fields }: Config, field: string, marks: Marks): TypeInput {
  const used = marks.used.includes(type.key), required = marks.required.includes(type.key);
  const others = fields.map((item) => item.fieldId === field ? { ...item, required } : item).filter((item) => used || item.fieldId !== field);
  return { active, fields: used && !others.some((item) => item.fieldId === field) ? [...others, { fieldId: field, required }] : others };
}

/**
 * Two people's ticks put together: each keeps what they changed. Nothing when they contradict each other, one requiring what the
 * other stopped using.
 */
export function mergeMarks<T extends Marks & { active?: boolean }>(base: T, mine: T, theirs: T): T | undefined {
  const both = (column: keyof Marks) => [...new Set([...theirs[column], ...mine[column].filter((id) => !base[column].includes(id))])]
    .filter((id) => mine[column].includes(id) || !base[column].includes(id)).sort();
  const used = both("used"), required = both("required");
  if (required.some((id) => !used.includes(id))) return undefined;
  return { ...theirs, used, required, ...(mine.active !== undefined && mine.active !== base.active && { active: mine.active }) };
}

/** The types a field's marks change, in the order of `configs`: each takes a request of its own. */
export function changedTypes<T extends Config>(configs: T[], field: string, marks: Marks): T[] {
  const stored = fieldMarks(configs, field);
  return configs.filter(({ type: { key } }) => (["used", "required"] as const).some((column) => stored[column].includes(key) !== marks[column].includes(key)));
}

/** `marks` as stored once only `saved` of the types have taken `wanted`. */
export const marksAfter = (stored: Marks, wanted: Marks, saved: string[]): Marks => {
  const take = (column: keyof Marks) => [...stored[column].filter((key) => !saved.includes(key)), ...wanted[column].filter((key) => saved.includes(key))].sort();
  return { used: take("used"), required: take("required") };
};

/** Which of the project's types, in a few words: "All types", "All but Epic", "Bug, Task"; nothing for none. */
export function typesText(all: { key: string; name: string }[], keys: string[]): string {
  const out = all.filter((type) => !keys.includes(type.key));
  if (all.length > 1 && out.length === 0) return "All types";
  if (all.length > 3 && out.length === 1) return `All but ${out[0]?.name ?? ""}`;
  return all.filter((type) => keys.includes(type.key)).map((type) => type.name).join(", ");
}

/** "12 fields, 2 required", or "No fields". */
export const fieldCount = ({ used, required }: Marks): string =>
  used.length === 0 ? "No fields" : `${counted(used.length, "field")}${required.length > 0 ? `, ${String(required.length)} required` : ""}`;
