import { describe, expect, it } from "vitest";
import { runDuration, runOutcome, runStart, type AgentRun } from "./agents.ts";

const run = (over: Partial<AgentRun>): AgentRun => ({
  id: "r", projectId: "p", issueId: "i", issueKey: "ATL-120", issueTitle: "Search", agentProfileId: "a", agentName: "Coder", avatarColor: "#000",
  pipelineId: "pl", pipelineName: "Fix the issue", pipelineVersion: 1, state: "queued", stale: false, requestedBy: "u", budgetBreached: false,
  costUnknown: false, createdAt: "2026-12-18T17:40:00Z", updatedAt: "2026-12-18T17:40:00Z", version: 1, ...over,
});

describe("runDuration", () => {
  it("words seconds, minutes and hours", () => {
    expect(runDuration("2026-12-18T17:40:00Z", "2026-12-18T17:40:01Z")).toBe("1s");
    expect(runDuration("2026-12-18T17:40:00Z", "2026-12-18T17:52:10Z")).toBe("12 min");
    expect(runDuration("2026-12-18T17:40:00Z", "2026-12-18T19:45:00Z")).toBe("2 h 5 min");
    expect(runDuration("2026-12-18T17:40:00Z", "2026-12-18T19:40:00Z")).toBe("2 h");
    expect(runDuration("2026-12-18T17:40:00Z", "2026-12-18T17:39:00Z")).toBe("0s");
  });
});

describe("runOutcome", () => {
  it("measures from the first stage start", () => {
    const stage = { name: "Stage", capability: "coding", approval: false, state: "succeeded", attempts: 1 } as const;
    const stages = [{ ...stage, id: "s2", startedAt: "2026-12-18T17:45:00Z" }, { ...stage, id: "s1", startedAt: "2026-12-18T17:41:00Z" }];
    expect(runStart(run({ stages }))).toBe("2026-12-18T17:41:00Z");
    expect(runStart(run({}))).toBe("2026-12-18T17:40:00Z");
    expect(runOutcome(run({ state: "succeeded", stages, finishedAt: "2026-12-18T17:51:00Z" }))).toBe("Finished in 10 min.");
  });
  it("names the error of a failed run", () => {
    expect(runOutcome(run({ state: "failed", finishedAt: "2026-12-18T17:40:30Z", error: "Tests failed" }))).toBe("Stopped after 30s: Tests failed");
    expect(runOutcome(run({ state: "failed" }))).toBe("Stopped with an error.");
    expect(runOutcome(run({ state: "canceled" }))).toBe("Stopped before it started.");
  });
  it("tells a waiting run what it waits for", () => {
    expect(runOutcome(run({ state: "waiting_approval" }))).toContain("answers below");
    expect(runOutcome(run({ state: "unknown" }))).toContain("Requeue");
  });
});
