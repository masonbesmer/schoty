import { describe, expect, it } from "vitest";
import type { Approval } from "./agents.ts";
import { broadGrant, planOf } from "./AgentRuns.tsx";

describe("plans (ADR 0078)", () => {
  it("marks grants that amount to full autonomy", () => {
    expect(broadGrant({ tool: "Bash", why: "x" })).toBe(true);
    expect(broadGrant({ tool: "Bash", pattern: ":*", why: "x" })).toBe(true);
    expect(broadGrant({ tool: "mcp__deploy__*", why: "x" })).toBe(true);
    expect(broadGrant({ tool: "Bash", pattern: "gh issue list:*", why: "x" })).toBe(false);
    expect(broadGrant({ tool: "mcp__schoty__update_issue", why: "x" })).toBe(false);
  });
  it("reads a plan payload", () => {
    const a = { payload: { summary: "s", steps: ["a"] } } as unknown as Approval;
    expect(planOf(a)).toEqual({ summary: "s", steps: ["a"], grants: [] });
    expect(planOf({ payload: { question: "q" } } as unknown as Approval)).toBeUndefined();
  });
});
