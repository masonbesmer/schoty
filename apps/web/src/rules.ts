import type { Problem } from "@schoty/sdk";
import { APIError } from "./api.ts";

/** What each workflow rule kind asks for, phrased for the person whose transition it blocked. */
const ruleText: Record<string, string> = {
  approvals: "it needs more approvals from other people",
  "git-pull-request": "a linked pull request is not in the required state",
  "git-ci-passing": "CI has not passed on every linked pull request",
  role: "your role may not make this change",
  "field-required": "a required field is empty",
  "field-equals": "a field does not have the required value",
  "children-complete": "child issues are not all done or canceled",
  "no-open-blockers": "the issue has open blockers",
  "related-status": "a related issue is not in the required status",
};

/** Names the workflow rules that blocked a transition (Problem.failedRules, ADR 0055), else undefined. */
export function blockedMessage(error: unknown): string | undefined {
  return error instanceof APIError ? blockedText(error.problem) : undefined;
}

/** blockedMessage for a problem itself, as bulk edit returns one per issue. */
export function blockedText(problem: Problem | undefined): string | undefined {
  if (problem?.code !== "transition_unavailable" && problem?.code !== "transition_validation_failed") return undefined;
  const reasons = ruleReasons(problem);
  return reasons ? `This transition is blocked: ${reasons}.` : undefined;
}

/** Why a transition is not available now, from its failed rule kinds, as a short note ("Needs more approvals from other people", A07-10). */
export function unmetNote(kinds: string[]): string {
  const text = [...new Set(kinds.map((kind) => ruleText[kind] ?? `the workflow rule “${kind}” is not met`))].join("; ");
  return text ? `Not available: ${text}` : "Not available now";
}

/** What the problem's failedRules ask for, joined, or "" when it names none; wording may replace a kind's text. */
export function ruleReasons(problem: Problem, wording: Record<string, string> = {}): string {
  return [...new Set((problem.failedRules ?? []).map((kind) => wording[kind] ?? ruleText[kind] ?? `the workflow rule “${kind}” is not met`))].join("; ");
}
