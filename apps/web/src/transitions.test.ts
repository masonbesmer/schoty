import { describe, expect, it, vi } from "vitest";
import { APIError } from "./api.ts";
import type { Issue, WorkflowStatus } from "./issues.ts";
import { fromSameStatus, recommendedStep, waitsForBox, type Step } from "./Transitions.tsx";

describe("the open-blockers box over the status changes (R03-11)", () => {
  const defined = { transitionId: "t" }, direct = { toStatus: "s" };
  it("holds a defined transition back until it is ticked", () => {
    expect(waitsForBox(defined, true, false)).toBe(true);
    expect(waitsForBox(defined, true, true)).toBe(false);
  });
  it("leaves a direct move, a change that is off anyway and an issue without blockers alone", () => {
    expect(waitsForBox(direct, true, false)).toBe(false);
    expect(waitsForBox(undefined, true, false)).toBe(false);
    expect(waitsForBox(defined, false, false)).toBe(false);
  });
});

describe("a status change sent for an older version (ADR 0198)", () => {
  const issue = { id: "i", version: 2, status: "todo", type: "task" } as Issue;
  const refusal = (code: string) => new APIError(new Response(null, { status: 412 }), { type: "about:blank", title: "No", status: 412, code, requestId: "r" });
  const sender = (...answers: (Error | string)[]) => vi.fn((version: number) => { const next = answers.shift(); return next instanceof Error ? Promise.reject(next) : Promise.resolve(`${String(next)} ${String(version)}`); });
  it("is sent once more for the newer version when only something else changed", async () => {
    const send = sender(refusal("stale_version"), "moved");
    await expect(fromSameStatus(issue, send, () => Promise.resolve({ ...issue, version: 3 }))).resolves.toBe("moved 3");
    expect(send).toHaveBeenCalledTimes(2);
  });
  it("is refused when the status changed, when the second try is too late, and for any other reason", async () => {
    const send = sender(refusal("stale_version"), "moved");
    await expect(fromSameStatus(issue, send, () => Promise.resolve({ ...issue, version: 3, status: "done" }))).rejects.toThrow();
    expect(send).toHaveBeenCalledTimes(1);
    await expect(fromSameStatus(issue, sender(refusal("stale_version"), refusal("stale_version")), () => Promise.resolve({ ...issue, version: 3 }))).rejects.toThrow();
    const read = vi.fn(() => Promise.resolve(issue));
    await expect(fromSameStatus(issue, sender(refusal("transition_unavailable")), read)).rejects.toThrow();
    expect(read).not.toHaveBeenCalled();
  });
});

describe("the recommended next status (Hick's law, Von Restorff)", () => {
  const status = (id: string, category: WorkflowStatus["category"]) => ({ id, name: id, category }) as WorkflowStatus;
  const step = (id: string, category: WorkflowStatus["category"], move = true): Step => ({ id: `s:${id}`, status: status(id, category), ...(move && { move: { toStatus: id } }) });
  const steps = [step("backlog", "backlog"), step("todo", "todo"), step("doing", "active"), step("review", "active"), step("done", "done"), step("dropped", "canceled")];
  it("is the change into the nearest later category, first in workflow order", () => {
    expect(recommendedStep(steps, "backlog")?.id).toBe("s:todo");
    expect(recommendedStep(steps, "todo")?.id).toBe("s:doing");
    expect(recommendedStep(steps, "active")?.id).toBe("s:done");
  });
  it("skips changes that cannot be made now, never recommends canceling, and has nothing after done or canceled", () => {
    expect(recommendedStep([step("todo", "todo", false), step("doing", "active")], "backlog")?.id).toBe("s:doing");
    expect(recommendedStep([step("dropped", "canceled")], "active")).toBeUndefined();
    expect(recommendedStep(steps, "done")).toBeUndefined();
    expect(recommendedStep(steps, "canceled")).toBeUndefined();
    expect(recommendedStep(steps, undefined)).toBeUndefined();
  });
});
