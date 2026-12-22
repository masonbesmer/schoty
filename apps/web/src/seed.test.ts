import { describe, expect, it, vi } from "vitest";
import { runSeed, seedPlan, seedSizes, type SeedSize } from "./seed.ts";

// runSeed talks to the API through these two calls only; the rest of api.ts is real.
const fake = vi.hoisted(() => ({ issues: 0 }));
vi.mock("./api.ts", async (original) => {
  const ok = (body: unknown) => ({ data: body, response: new Response(null, { status: 200 }) });
  return {
    ...await original<typeof import("./api.ts")>(),
    api: {
      GET: (path: string) => Promise.resolve(ok(path.endsWith("/issue-types") ? { items: [{ active: true, type: { key: "task" } }] } : path.endsWith("/labels") ? { items: [] } : {})),
      POST: (path: string) => {
        if (path.endsWith("/projects")) return Promise.resolve(ok({ id: "project", key: "DEMO", name: "Demo" }));
        if (path.endsWith("/issues")) fake.issues++;
        return Promise.resolve(ok({ id: `id${String(fake.issues)}`, key: `DEMO-${String(fake.issues)}`, version: 1 }));
      },
    },
  };
});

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

  it("plans only issues the server accepts: never due before the start date (A14-1)", () => {
    for (const size of Object.keys(seedSizes) as SeedSize[]) {
      for (const kinds of [types, ["task"], ["epic"]]) {
        for (const issue of seedPlan(size, kinds).issues) {
          if (issue.startIn !== undefined && issue.dueIn !== undefined) expect(issue.dueIn).toBeGreaterThanOrEqual(issue.startIn);
          expect(issue.title.length).toBeGreaterThan(0);
          expect(kinds).toContain(issue.type);
        }
      }
    }
  });

  it("is the same plan every time", () => {
    expect(seedPlan("medium", types)).toEqual(seedPlan("medium", types));
  });
});

describe("runSeed", () => {
  it("says what it made when stopped, and that it stopped (A14-6)", async () => {
    fake.issues = 0;
    const log: string[] = [];
    const result = await runSeed({ workspace: "w", name: "Demo", key: "DEMO", size: "small", log: (line) => log.push(line), stopped: () => fake.issues >= 5 });
    expect(result).toEqual({ project: "project", stopped: true });
    expect(log.at(-1)).toBe("Stopped after creating 5 of 12 issues, all in their first status; no relations or comments were added.");
  });
});
