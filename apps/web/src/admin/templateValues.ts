import type { components } from "@schoty/sdk";

type Stored = components["schemas"]["IssueFieldValues"];
type FieldValue = components["schemas"]["FieldValue"];

/**
 * The field values a template save sends (A04-1): the stored ones with the form's edits laid over them (null clears one).
 * A template PUT replaces, so values the form did not touch are sent back as stored. When the type changed, only values of
 * fields the new type uses are kept; `bound` is undefined while the type's fields are unknown, and then nothing is dropped.
 */
export function templateFieldValues(stored: Stored, edits: Record<string, FieldValue | null>, bound: Set<string> | undefined): Stored {
  const values = new Map(stored.flatMap((item) => item.value ? [[item.fieldId, item.value] as const] : []));
  for (const [fieldId, value] of Object.entries(edits)) {
    if (value) values.set(fieldId, value); else values.delete(fieldId);
  }
  return [...values].filter(([fieldId]) => !bound || bound.has(fieldId)).map(([fieldId, value]) => ({ fieldId, value }));
}
