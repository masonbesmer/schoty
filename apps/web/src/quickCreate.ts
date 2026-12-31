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

/** Where focus went when it left the composer: see `focusPlace`. */
export type FocusPlace = "inside" | "opener" | "outside" | "away";

/**
 * Where focus went when it left the composer `form`: still in it ("inside": its own controls, or a popup one of them owns
 * through `aria-controls`, such as the type `SearchSelect`'s list, which is drawn in the top layer and need not sit in the
 * form), on what toggles the composer (`[data-opens-composer]`), elsewhere on the page ("outside"), or nowhere ("away": the
 * page itself, after a press on no control).
 */
export function focusPlace(form: Element, next: Element | null): FocusPlace {
  if (!next || next === next.ownerDocument.body || next === next.ownerDocument.documentElement) return "away";
  if (form.contains(next)) return "inside";
  const owned = [...form.querySelectorAll("[aria-controls]")].flatMap((control) => (control.getAttribute("aria-controls") ?? "").split(/\s+/u)).filter(Boolean);
  if (owned.some((id) => next.ownerDocument.getElementById(id)?.contains(next))) return "inside";
  if (next.closest("[data-opens-composer]")) return "opener";
  return "outside";
}

/**
 * Whether the composer closes when focus leaves it for `place`: only when it holds nothing (no title, no pasted lines waiting,
 * no refusal or full form on offer), is not at work, and focus went to the page or another part of it in this window. Focus
 * in its own popup or on its toggle, or in another window or tab, leaves it open.
 */
export const closesOnBlur = ({ holds, busy, windowFocused }: { holds: boolean; busy: boolean; windowFocused: boolean }, place: FocusPlace) =>
  !holds && !busy && windowFocused && (place === "outside" || place === "away");
