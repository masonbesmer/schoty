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
