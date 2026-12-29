import type { ProjectIssueType, WorkflowStatus } from "./issues.ts";

/** At most this many issues are made from one paste of several lines (ADR 0206). */
export const pasteLimit = 50;
/** The longest title the server takes. */
export const titleLimit = 500;

/**
 * The titles in pasted text, one a line (ADR 0206): each line trimmed and without a list marker ("- ", "* ", "• ", "1. ",
 * "2) ", "[ ] ", "[x] ": Postel's law), empty lines dropped, a title cut at the longest the server takes, at most `pasteLimit`
 * of them; `left` counts the lines beyond that. Quick create and the New issue dialog both read a pasted list with it.
 */
export function pastedTitles(text: string): { titles: string[]; left: number } {
  const lines = text.split(/\r\n|\r|\n/u).map((line) => line.replace(/^\s*(?:[-*•]|\d+[.)]|\[[ x]\])\s+/iu, "").trim()).filter(Boolean).map((line) => line.slice(0, titleLimit));
  return { titles: lines.slice(0, pasteLimit), left: Math.max(0, lines.length - pasteLimit) };
}

/** The types a new issue of the project can have, in the project's order: its active ones. */
export const creatableTypes = (types: readonly ProjectIssueType[] | undefined) => (types ?? []).filter((item) => item.active);

/** The type the composer starts with: the one last chosen there while it can still be chosen, else Task, else the first. */
export function startingType(types: readonly ProjectIssueType[] | undefined, last: string): string {
  const usable = creatableTypes(types);
  return [last, "task"].find((key) => usable.some((item) => item.type.key === key)) ?? usable[0]?.type.key ?? "task";
}

/**
 * Where an issue of `type` goes for a group of `target` (a status of the Task workflow): the same status when the type's
 * workflow has it, else that workflow's first status in the same category, else `target` itself.
 */
export function statusFor(types: readonly ProjectIssueType[] | undefined, type: string, target: WorkflowStatus): WorkflowStatus {
  const statuses = types?.find((item) => item.type.key === type)?.statuses ?? [];
  return statuses.find((status) => status.id === target.id) ?? statuses.find((status) => status.category === target.category) ?? target;
}
