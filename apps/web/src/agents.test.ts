import { describe, expect, it } from "vitest";
import { approvalExpiry, repeatsCall, runDuration, runOutcome, runStart, visibleText, type AgentRun, type Approval } from "./agents.ts";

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
    expect(runOutcome(run({ state: "waiting_approval" }), "decide")).toContain("decides below");
    expect(runOutcome(run({ state: "waiting_approval" }), "wait")).toBe("Paused until a project contributor decides.");
    expect(runOutcome(run({ state: "unknown" }))).toContain("Requeue");
  });
});

describe("approvalExpiry", () => {
  const now = Date.parse("2026-12-20T12:00:00Z");
  it("words the time left and warns in the last hour", () => {
    expect(approvalExpiry("2026-12-20T11:59:00Z", now)).toEqual({ text: "Expired", soon: false, expired: true });
    expect(approvalExpiry("2026-12-20T12:00:00Z", now).expired).toBe(true);
    expect(approvalExpiry("2026-12-20T12:00:30Z", now)).toEqual({ text: "Expires in under a minute", soon: true });
    expect(approvalExpiry("2026-12-20T12:45:00Z", now)).toEqual({ text: "Expires in 45 min", soon: true });
    expect(approvalExpiry("2026-12-20T13:00:00Z", now)).toEqual({ text: "Expires in 1 h", soon: false });
    expect(approvalExpiry("2026-12-21T15:41:00Z", now)).toEqual({ text: "Expires in 27 h", soon: false });
    expect(approvalExpiry("2026-12-25T12:00:00Z", now)).toEqual({ text: "Expires in 5 days", soon: false });
  });
});

describe("what an agent wrote (P23-005)", () => {
  it("spells out characters the eye cannot see", () => {
    expect(visibleText("rm -rf build/\n\t&& make")).toBe("rm -rf build/\n\t&& make");
    expect(visibleText("echo ‮gnp.exe​  x\r\u001B[2K")).toBe("echo \\u{202E}gnp.exe\\u{200B} \\u{A0}x\\u{D}\\u{1B}[2K");
  });
  it("knows a summary that only repeats the call", () => {
    const call = { kind: "permission", payload: { tool: "Bash", input: { command: "ls" } } } as unknown as Approval;
    expect(repeatsCall({ ...call, summary: 'Allow Bash outside the plan: {"command":"ls"}' })).toBe(true);
    expect(repeatsCall({ ...call, summary: "Allow Bash outside the plan. It only lists files" })).toBe(false);
    expect(repeatsCall({ ...call, kind: "custom", summary: "Allow Bash outside the plan" })).toBe(false);
  });
});
