import type { components, Problem } from "@schoty/sdk";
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

type Unmet = components["schemas"]["UnmetRule"];
/** The problem's rules with what they ask for (ADR 0179), else only their kinds, as an older answer has them. */
const rulesOf = (problem: { failedRules?: string[]; unmetRules?: Unmet[] }): Unmet[] =>
  problem.unmetRules?.length ? problem.unmetRules : (problem.failedRules ?? []).map((kind) => ({ kind }));

/** What one rule asks for: the field by its name, the approvals by their count, else its kind's text. */
function asks({ kind, fieldName, needed, given, role }: Unmet): string {
  if (kind === "field-required" && fieldName) return `${fieldName} is empty`;
  if (kind === "field-equals" && fieldName) return `${fieldName} does not have the required value`;
  if (kind === "approvals" && needed !== undefined) return `it needs ${String(needed)} ${needed === 1 ? "approval" : "approvals"} from ${role === "manager" ? "other managers" : "other people"} and has ${String(given ?? 0)}`;
  return ruleText[kind] ?? `the workflow rule “${kind}” is not met`;
}
const joined = (rules: Unmet[], wording: Record<string, string> = {}) => [...new Set(rules.map((rule) => wording[rule.kind] ?? asks(rule)))].join("; ");

/** Names the workflow rules that blocked a transition (Problem.unmetRules, ADR 0055), else undefined. `lead` says what was tried. */
export function blockedMessage(error: unknown, lead?: string): string | undefined {
  return error instanceof APIError ? blockedText(error.problem, lead) : undefined;
}

/** blockedMessage for a problem itself, as bulk edit returns one per issue. */
export function blockedText(problem: Problem | undefined, lead = "This transition is blocked"): string | undefined {
  if (problem?.code !== "transition_unavailable" && problem?.code !== "transition_validation_failed") return undefined;
  const reasons = ruleReasons(problem);
  return reasons ? `${lead}: ${reasons}.` : undefined;
}

/** Why a transition is not available now, as a short note ("Not available: Points is empty", A07-10). */
export function unmetNote(transition: { failedRules?: string[]; unmetRules?: Unmet[] }): string {
  const text = joined(rulesOf(transition));
  return text ? `Not available: ${text}` : "Not available now";
}

/** The fields to fill in for a transition to run, when that is all it still needs (P18-003). */
export const fieldsToFill = (rules: Unmet[] | undefined): string[] =>
  rules?.length && rules.every((rule) => rule.kind === "field-required" && rule.fieldId) ? [...new Set(rules.flatMap((rule) => rule.fieldId ?? []))] : [];
export const needsFields = (rules: Unmet[]): string => `Needs ${[...new Set(rules.map((rule) => rule.fieldName ?? "a field"))].join(" and ")}`;

/** What the problem's rules ask for, joined, or "" when it names none; wording may replace a kind's text. */
export const ruleReasons = (problem: Pick<Problem, "failedRules" | "unmetRules">, wording: Record<string, string> = {}): string => joined(rulesOf(problem), wording);
