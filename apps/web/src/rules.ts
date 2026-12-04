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
  if (!(error instanceof APIError)) return undefined;
  if (error.code !== "transition_unavailable" && error.code !== "transition_validation_failed") return undefined;
  const reasons = [...new Set((error.problem?.failedRules ?? []).map((kind) => ruleText[kind] ?? `the workflow rule “${kind}” is not met`))];
  return reasons.length > 0 ? `This transition is blocked: ${reasons.join("; ")}.` : undefined;
}
