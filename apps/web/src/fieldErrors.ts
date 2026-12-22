import { APIError } from "./api.ts";

/** The latest date a date field accepts: the server refuses years past 9999. */
export const MAX_DAY = "9999-12-31";

/**
 * A refused request that names fields (`fieldErrors` of a 422) as one sentence in a form's own words: `labels`
 * names each field as the form shows it, `codes` says what is wrong with it. Anything else comes back unchanged,
 * so the caller can rethrow the result.
 */
export function withFieldErrors(error: unknown, labels: Record<string, string>, codes: Record<string, string>): unknown {
  if (!(error instanceof APIError)) return error;
  const parts = (error.problem?.fieldErrors ?? []).map((item) =>
    `${labels[item.field] ?? item.field} ${codes[item.code] ?? item.message ?? `is not valid (${item.code})`}`);
  return parts.length > 0 ? new Error(`${parts.join(". ")}.`, { cause: error }) : error;
}

/**
 * What is wrong with a typed decimal value, named for its field (A07-8): the server's syntax (up to 12 decimal places) and
 * the field's bounds. Empty when it is fine or empty.
 */
export function decimalProblem(name: string, raw: string, minimum?: string, maximum?: string): string {
  if (!raw) return "";
  if (!/^-?(0|[1-9][0-9]{0,23})(\.[0-9]{1,12})?$/u.test(raw)) return `${name} takes a number with at most 12 decimal places.`;
  if (minimum !== undefined && Number(raw) < Number(minimum)) return `${name} is at least ${minimum}.`;
  if (maximum !== undefined && Number(raw) > Number(maximum)) return `${name} is at most ${maximum}.`;
  return "";
}

type Binding = { fieldId: string; required: boolean; default?: unknown };
type Definition = { id: string; definition: { name: string; active: boolean } };

/**
 * The required custom fields (`id` and `name`) a new issue would leave empty (A07-2): bound as required, active, with no
 * default, not filled in the form and not filled by the chosen template (`provided`). The server checks the same on
 * create; this lets the New issue dialog say which field before it sends anything.
 */
export function missingRequired(config: { fields: Binding[]; definitions: Definition[] } | undefined, values: Record<string, unknown>, provided: string[] = []): { id: string; name: string }[] {
  return (config?.fields ?? []).flatMap((binding) => {
    const field = config?.definitions.find((item) => item.id === binding.fieldId);
    if (!binding.required || binding.default !== undefined || !field?.definition.active || provided.includes(binding.fieldId)) return [];
    const value = values[binding.fieldId];
    return value === undefined || value === null ? [{ id: field.id, name: field.definition.name }] : [];
  });
}
