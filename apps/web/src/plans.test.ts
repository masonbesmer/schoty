import { describe, expect, it } from "vitest";
import { planOf, questionOf, unreadable, type Approval } from "./agents.ts";
import { broadGrant } from "./AgentRuns.tsx";

const plan = (payload: unknown) => ({ kind: "plan", payload }) as Approval;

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
    expect(planOf({ payload: { question: "q" } })).toBeUndefined();
    expect(planOf(plan({ summary: "s", steps: ["a"], grants: null }))?.grants).toEqual([]);
    expect(planOf(plan({ summary: "s", steps: ["a"], grants: [{ tool: "Bash", pattern: "ls:*", why: "w" }] }))?.grants).toEqual([{ tool: "Bash", pattern: "ls:*", why: "w" }]);
  });
  it("reads no plan from a payload with other names or types", () => {
    const good = { summary: "s", steps: ["a"] };
    for (const payload of [{ ...good, Grants: [{ tool: "Bash", why: "x" }] }, { ...good, grants: [{ Tool: "Bash", why: "x" }] }, { ...good, grants: [{ tool: "Bash", why: "x", scope: "all" }] },
      { ...good, grants: [{ tool: "Bash", pattern: 1, why: "x" }] }, { ...good, grants: [null] }, { ...good, grants: { tool: "Bash" } }, { summary: "s", steps: [1] }, { summary: 1, steps: ["a"] }]) {
      expect(planOf(plan(payload)), JSON.stringify(payload)).toBeUndefined();
      expect(unreadable(plan(payload))).toBe(true);
    }
  });
});

describe("other requests", () => {
  const of = (kind: string, payload: unknown) => ({ kind, payload }) as Approval;
  it("knows a question and a tool request by their form", () => {
    expect(questionOf(of("question", { question: "Which?" }))).toBe("Which?");
    expect(questionOf(of("question", { question: "Which?", Question: "What?" }))).toBeUndefined();
    expect(unreadable(of("permission", { tool: "Bash", input: { command: "ls" } }))).toBe(false);
    expect(unreadable(of("permission", { input: {} }))).toBe(true);
    expect(unreadable(of("custom", { anything: 1 }))).toBe(false);
  });
});
