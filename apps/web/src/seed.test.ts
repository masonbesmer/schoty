import { describe, expect, it } from "vitest";
import { seedPlan, seedSizes } from "./seed.ts";

const types = ["task", "bug", "story", "epic"];

describe("seedPlan", () => {
  it("plans the chosen number of issues over every status category and priority", () => {
    for (const size of ["small", "medium", "large"] as const) {
      const plan = seedPlan(size, types);
      expect(plan.issues).toHaveLength(seedSizes[size].issues);
      expect(new Set(plan.issues.map((issue) => issue.status))).toEqual(new Set(["backlog", "todo", "active", "done", "canceled"]));
      expect(new Set(plan.issues.map((issue) => issue.priority)).size).toBe(5);
    }
  });

  it("makes epics the parents, and only refers to earlier issues", () => {
    const plan = seedPlan("medium", types);
    const epics = plan.issues.flatMap((issue, at) => issue.type === "epic" ? [at] : []);
    expect(epics.length).toBeGreaterThan(0);
    for (const [at, issue] of plan.issues.entries()) {
      if (issue.parent !== undefined) { expect(epics).toContain(issue.parent); expect(issue.parent).toBeLessThan(at); }
      if (issue.milestone !== undefined) expect(plan.milestones[issue.milestone]).toBeDefined();
      for (const label of issue.labels) expect(plan.labels).toContain(label);
    }
    for (const relation of plan.relations) {
      expect(plan.issues[relation.from]).toBeDefined();
      expect(plan.issues[relation.to]).toBeDefined();
      expect(relation.from).not.toBe(relation.to);
    }
    expect(plan.issues.some((issue) => issue.comments.length > 0)).toBe(true);
  });

  it("uses only the project's types and leaves out parents without an epic type", () => {
    const plan = seedPlan("small", ["task"]);
    expect(new Set(plan.issues.map((issue) => issue.type))).toEqual(new Set(["task"]));
    expect(plan.issues.every((issue) => issue.parent === undefined)).toBe(true);
  });

  it("is the same plan every time", () => {
    expect(seedPlan("medium", types)).toEqual(seedPlan("medium", types));
  });
});
