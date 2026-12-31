import { describe, expect, it } from "vitest";
import { prefilled, approvalExpiry, byExpiry, canDelete, canFollowUp, cancelEffect, decisionEffect, decisionLabel, eventGroups, isWorking, newestRunOn, repeatsCall, runDuration, runOutcome, runStart, runStateLabel, runTone, stageProgress, stateGroups, visibleText, waitingFirst, waitsForPerson, type AgentRun, type Approval } from "./agents.ts";

const run = (over: Partial<AgentRun>): AgentRun => ({
  id: "r", projectId: "p", issueId: "i", issueKey: "ATL-120", issueTitle: "Search", agentProfileId: "a", agentName: "Coder", avatarColor: "#000",
  pipelineId: "pl", pipelineName: "Fix the issue", pipelineVersion: 1, state: "queued", stale: false, requestedBy: "u", followCi: false, budgetBreached: false,
  costUnknown: false, createdAt: "2026-12-18T17:40:00Z", updatedAt: "2026-12-18T17:40:00Z", version: 1, ...over,
});

describe("prefilled (Run agent starts on what was used last)", () => {
  const offered = [{ id: "a" }, { id: "b" }, { id: "c" }];
  it("takes the newest used choice that is still offered", () => {
    expect(prefilled(["gone", "b", "a"], offered)).toBe("b");
  });
  it("falls back to the first offered, or to none", () => {
    expect(prefilled(["gone"], offered)).toBe("a");
    expect(prefilled([], offered)).toBe("a");
    expect(prefilled(["a"], [])).toBe("");
  });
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
  it("gives a cancelled run a length only when its work began", () => {
    const stage = { id: "s1", name: "Stage", capability: "coding", approval: false, attempts: 0 } as const;
    const canceled = { state: "canceled", finishedAt: "2026-12-18T17:40:08Z" } as const;
    expect(runOutcome(run({ ...canceled, stages: [{ ...stage, state: "pending" }] }))).toBe("Stopped before it started.");
    expect(runOutcome(run({ ...canceled, stages: [{ ...stage, state: "canceled", startedAt: "2026-12-18T17:40:03Z" }] }))).toBe("Stopped after 5s.");
  });
  it("tells a waiting run what it waits for", () => {
    expect(runOutcome(run({ state: "waiting_approval" }))).toContain("answers below");
    expect(runOutcome(run({ state: "waiting_approval" }), "decide")).toContain("decides below");
    expect(runOutcome(run({ state: "waiting_approval" }), "wait")).toBe("Paused until a project contributor decides.");
    expect(runOutcome(run({ state: "unknown" }))).toContain("Requeue");
    const approvals = (...states: Approval["state"][]) => states.map((state) => ({ kind: "plan", state })) as Approval[];
    expect(runOutcome(run({ state: "running", approvals: approvals("changes_requested") }))).toContain("changing its plan");
    expect(runOutcome(run({ state: "running", approvals: approvals("changes_requested", "approved") }))).toBe("The agent is working on it.");
  });
});

describe("cancelEffect", () => {
  it("says that a run nobody claimed ends without starting", () => {
    expect(cancelEffect("queued")).toBe("It ends without starting.");
    expect(cancelEffect("ready")).toBe("It ends without starting.");
  });
  it("says that a claimed run is asked to stop", () => {
    for (const state of ["leased", "running", "waiting_approval"] as const) expect(cancelEffect(state)).toContain("asked to stop");
  });
  it("does not say that a lost run never started", () => {
    expect(cancelEffect("unknown")).toBe("The agent stopped reporting. Cancelling ends the run; work it already pushed stays.");
  });
});

it("deletes only a run that failed or was canceled", () => {
  expect(Object.keys(runTone).filter((state) => canDelete({ state: state as AgentRun["state"] })).sort()).toEqual(["canceled", "failed"]);
});

it("marks only a lost run as a warning", () => {
  expect(Object.entries(runTone).filter(([, tone]) => tone === "warn").map(([state]) => state)).toEqual(["unknown"]);
});

it("words what became of a request; a question is answered, not approved", () => {
  expect(decisionLabel({ kind: "start", state: "approved" })).toBe("Approved");
  expect(decisionLabel({ kind: "question", state: "approved" })).toBe("Answered");
  expect(decisionLabel({ kind: "question", state: "canceled" })).toBe("Canceled");
  expect(decisionLabel({ kind: "plan", state: "changes_requested" })).toBe("Changes requested");
});

describe("byExpiry", () => {
  const now = Date.parse("2026-12-20T12:00:00Z");
  const at = (id: string, expiresAt: string) => ({ id, expiresAt });
  it("puts what runs out first on top and what has expired last", () => {
    const requests = [at("days", "2026-12-23T12:00:00Z"), at("gone", "2026-12-20T11:55:00Z"), at("soon", "2026-12-20T12:07:00Z"), at("now", "2026-12-20T12:00:00Z"), at("hours", "2026-12-20T17:00:00Z")];
    expect(byExpiry(requests, now).map((r) => r.id)).toEqual(["soon", "hours", "days", "gone", "now"]);
    expect(requests[0]?.id).toBe("days");
  });
  it("keeps the order of requests that run out together", () => {
    expect(byExpiry([at("a", "2026-12-21T12:00:00Z"), at("b", "2026-12-21T12:00:00Z")], now).map((r) => r.id)).toEqual(["a", "b"]);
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

describe("canFollowUp", () => {
  const pullRequestUrl = "https://github.com/acme/app/pull/7";
  const done = run({ id: "one", state: "succeeded", pullRequestUrl });
  it("needs an ended run with a pull request", () => {
    expect(canFollowUp(done, [done], [])).toBe(true);
    expect(canFollowUp(run({ state: "failed", pullRequestUrl }), [], [])).toBe(true);
    expect(canFollowUp(run({ state: "running", pullRequestUrl }), [], [])).toBe(false);
    expect(canFollowUp(run({ state: "succeeded" }), [], [])).toBe(false);
  });
  it("waits for another run at work on the same pull request", () => {
    const next = run({ id: "two", state: "ready", pullRequestUrl });
    expect(canFollowUp(done, [next, done], [])).toBe(false);
    expect(canFollowUp(done, [{ ...next, state: "failed" }, done], [])).toBe(true);
    expect(canFollowUp(done, [run({ id: "other", state: "running", pullRequestUrl: "https://github.com/acme/app/pull/8" }), done], [])).toBe(true);
    expect(canFollowUp(done, [run({ id: "three", state: "running", followUpOf: "one" }), done], [])).toBe(false); // of the merged one, before it opens its own
    expect(newestRunOn(pullRequestUrl, [next, done])?.id).toBe("two");
    expect(newestRunOn(undefined, [run({})])).toBeUndefined();
  });
  it("asks for a new pull request after a merge, and leaves a closed one alone", () => {
    expect(canFollowUp(done, [done], [{ url: pullRequestUrl, state: "open" }])).toBe(true);
    expect(canFollowUp(done, [done], [{ url: pullRequestUrl, state: "merged" }])).toBe(true);
    expect(canFollowUp(done, [done], [{ url: pullRequestUrl, state: "closed" }])).toBe(false);
  });
});

describe("runs that wait for a person (Laws of UX: Zeigarnik effect)", () => {
  it("are the start approval and the paused run, listed first in their order", () => {
    expect(waitsForPerson(run({ state: "queued" }))).toBe(true);
    expect(waitsForPerson(run({ state: "waiting_approval" }))).toBe(true);
    expect(waitsForPerson(run({ state: "running" }))).toBe(false);
    const runs = [run({ id: "a", state: "failed" }), run({ id: "b", state: "waiting_approval" }), run({ id: "c", state: "unknown" }), run({ id: "d", state: "queued" })];
    expect(waitingFirst(runs).map((item) => item.id)).toEqual(["b", "d", "a", "c"]);
  });
  it("only an active run is at work", () => {
    expect(["leased", "running", "cancel_requested"].every((state) => isWorking(state as AgentRun["state"]))).toBe(true);
    expect(isWorking("waiting_approval")).toBe(false);
  });
});

describe("stateGroups", () => {
  it("puts every state in exactly one group", () => {
    const listed = stateGroups.flatMap((group) => group.states);
    expect(listed.toSorted()).toEqual(Object.keys(runStateLabel).toSorted());
  });
});

describe("eventGroups", () => {
  it("chunks consecutive updates of one stage, in order", () => {
    const events = [{ seq: 1, stageId: "a" }, { seq: 2, stageId: "a" }, { seq: 3 }, { seq: 4, stageId: "b" }, { seq: 5, stageId: "a" }];
    expect(eventGroups(events).map((group) => [group.stage, group.items.map((item) => item.seq)])).toEqual([["a", [1, 2]], [undefined, [3]], ["b", [4]], ["a", [5]]]);
    expect(eventGroups([])).toEqual([]);
  });
});

describe("stageProgress", () => {
  it("counts succeeded stages and points at the one at work, else the failed or next one", () => {
    expect(stageProgress([{ id: "a", state: "succeeded" }, { id: "b", state: "running" }, { id: "c", state: "pending" }])).toEqual({ done: 1, total: 3, current: "b" });
    expect(stageProgress([{ id: "a", state: "succeeded" }, { id: "b", state: "failed" }])).toEqual({ done: 1, total: 2, current: "b" });
    expect(stageProgress([{ id: "a", state: "succeeded" }])).toEqual({ done: 1, total: 1, current: undefined });
    expect(stageProgress([])).toEqual({ done: 0, total: 0, current: undefined });
  });
});

describe("decisionEffect", () => {
  it("states what both answers do for every kind", () => {
    for (const kind of ["start", "stage", "merge", "custom", "plan", "permission", "question"] as const) {
      const effect = decisionEffect({ kind });
      expect(effect.yes.length).toBeGreaterThan(5);
      expect(effect.no.length).toBeGreaterThan(5);
    }
    expect(decisionEffect({ kind: "permission" }).no).toContain("stage goes on");
  });
});
