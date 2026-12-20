import type { Problem } from "@schoty/sdk";
import { describe, expect, it } from "vitest";
import { APIError } from "./api.ts";
import { blockedMessage, blockedText, ruleReasons, unmetNote } from "./rules.ts";

describe("unmetNote (A07-10)", () => {
  it("says why an unmet transition is not available", () => {
    expect(unmetNote(["approvals"])).toBe("Not available: it needs more approvals from other people");
    expect(unmetNote([])).toBe("Not available now");
  });
});

const problem = (code: string, failedRules?: string[]): APIError =>
  new APIError(new Response(null, { status: 422 }), { type: "about:blank", title: "Blocked", status: 422, code, requestId: "r", ...(failedRules && { failedRules }) } satisfies Problem);

describe("blockedMessage", () => {
  it("names each deciding rule once", () => {
    expect(blockedMessage(problem("transition_validation_failed", ["approvals", "git-ci-passing", "approvals"])))
      .toBe("This transition is blocked: it needs more approvals from other people; CI has not passed on every linked pull request.");
    expect(blockedMessage(problem("transition_unavailable", ["git-pull-request"]))).toContain("linked pull request");
  });
  it("falls back to the rule kind for kinds it does not know", () => {
    expect(blockedMessage(problem("transition_unavailable", ["future-kind"]))).toContain("“future-kind”");
  });
  it("ignores other errors and blocked transitions without rules", () => {
    expect(blockedMessage(problem("forbidden", ["approvals"]))).toBeUndefined();
    expect(blockedMessage(problem("transition_unavailable"))).toBeUndefined();
    expect(blockedMessage(new Error("x"))).toBeUndefined();
  });
});

describe("blockedText", () => {
  it("reads a bulk result's problem like a thrown error", () => {
    const failed = { type: "about:blank", title: "Blocked", status: 422, code: "transition_validation_failed", requestId: "r", failedRules: ["approvals"] } satisfies Problem;
    expect(blockedText(failed)).toBe("This transition is blocked: it needs more approvals from other people.");
    expect(blockedText({ ...failed, code: "conflict" })).toBeUndefined();
    expect(blockedText(undefined)).toBeUndefined();
  });
});

describe("ruleReasons", () => {
  it("phrases a refused move's rules (ADR 0114)", () => {
    const refused = { type: "about:blank", title: "Refused", status: 422, code: "move_status_unreachable", requestId: "r", failedRules: ["field-required", "role"] } satisfies Problem;
    expect(ruleReasons(refused)).toBe("a required field is empty; your role may not make this change");
    expect(ruleReasons({ ...refused, failedRules: [] })).toBe("");
    expect(blockedText(refused)).toBeUndefined();
  });
  it("takes wording for a kind in place of its usual text (A07-3)", () => {
    const refused = { type: "about:blank", title: "Refused", status: 422, code: "move_status_unreachable", requestId: "r", failedRules: ["approvals", "role"] } satisfies Problem;
    expect(ruleReasons(refused, { approvals: "approvals do not move" })).toBe("approvals do not move; your role may not make this change");
  });
});
