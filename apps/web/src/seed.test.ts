import { beforeEach, describe, expect, it, vi } from "vitest";
import { runSeed, seedPlan, seedSizes, suggestDemo, type SeedSize } from "./seed.ts";

// runSeed talks to the API through these two calls only; the rest of api.ts is real. `refuse` answers a request instead.
const fake = vi.hoisted(() => ({ issues: 0, posts: [] as { path: string; body: Record<string, unknown> }[], refuse: undefined as undefined | ((path: string, body: Record<string, unknown>) => number | "offline" | undefined) }));
vi.mock("./api.ts", async (original) => {
  const ok = (body: unknown) => ({ data: body, response: new Response(null, { status: 200 }) });
  const answer = (path: string, body: Record<string, unknown>, value: () => unknown) => {
    const status = fake.refuse?.(path, body);
    if (status === "offline") return Promise.reject(new TypeError("Failed to fetch"));
    return Promise.resolve(status ? { error: { code: "refused", title: "Refused.", status }, response: new Response(null, { status }) } : ok(value()));
  };
  return {
    ...await original<typeof import("./api.ts")>(),
    api: {
      GET: (path: string) => answer(path, {}, () => path.endsWith("/issue-types") ? { items: [{ active: true, type: { key: "task" } }] }
        : path.endsWith("/labels") ? { items: [] } : path === "/me" ? { id: "me" }
        : path.endsWith("/transitions") ? { statuses: [{ id: "backlog", category: "backlog" }], items: [] } : { version: 1 }),
      POST: (path: string, { body = {} }: { body?: Record<string, unknown> }) => answer(path, body, () => {
        fake.posts.push({ path, body });
        if (path.endsWith("/projects")) return { id: "project", key: body.key, name: body.name };
        if (path.endsWith("/issues")) fake.issues++;
        return { id: `id${String(fake.issues)}`, key: `DEMO-${String(fake.issues)}`, version: 1, status: "backlog" };
      }),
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

describe("seedPlan content", () => {
  const plan = seedPlan("large", types);
  const epics = plan.issues.filter((issue) => issue.type === "epic");

  it("uses every title once, with children under every epic (P27-013)", () => {
    for (const kinds of [types, ["task"], ["bug", "task"], ["epic"]]) {
      const titles = seedPlan("large", kinds).issues.map((issue) => issue.title);
      expect(titles).toHaveLength(96);
      expect(new Set(titles).size).toBe(96);
    }
    for (const at of epics.keys()) expect(plan.issues.filter((issue) => issue.parent === at).length).toBeGreaterThan(2);
  });

  it("labels only bugs as bugs, and uses every label (P27-016)", () => {
    for (const issue of plan.issues) expect(issue.labels.includes("bug")).toBe(issue.type === "bug");
    expect(new Set(plan.issues.flatMap((issue) => issue.labels))).toEqual(new Set(plan.labels));
  });

  it("spreads work over the weeks around today and gives part of it to the person seeding (P27-015, P27-017)", () => {
    const starts = plan.issues.flatMap((issue) => issue.startIn ?? []);
    expect(starts.length).toBeGreaterThan(35);
    expect(Math.min(...starts)).toBeLessThan(-20);
    expect(Math.max(...starts)).toBeGreaterThan(14);
    expect(new Set(starts).size).toBeGreaterThan(20);
    const mine = plan.issues.filter((issue) => issue.mine).length;
    expect(mine).toBeGreaterThan(20);
    expect(mine).toBeLessThan(50);
  });
});

describe("suggestDemo (P27-018)", () => {
  it("offers a free key and a name that tells demo projects apart", () => {
    expect(suggestDemo(new Set())).toEqual({ key: "DEMO", name: "Demo project" });
    expect(suggestDemo(new Set(["DEMO", "DEMO2"]))).toEqual({ key: "DEMO3", name: "Demo project 3" });
    expect(suggestDemo(new Set(["DEMO"]), "BIG")).toEqual({ key: "BIG", name: "Demo BIG" });
  });
});

describe("runSeed", () => {
  const log: string[] = [];
  const run = (more: Partial<Parameters<typeof runSeed>[0]> = {}) =>
    runSeed({ workspace: "w", name: "Demo", key: "DEMO", size: "small", log: (line) => log.push(line), stopped: () => false, ...more });
  beforeEach(() => { fake.issues = 0; fake.posts = []; fake.refuse = undefined; log.length = 0; });

  it("says what it made when stopped, and that it stopped (A14-6)", async () => {
    expect(await run({ stopped: () => fake.issues >= 5 })).toMatchObject({ project: "project", stopped: true });
    expect(log.at(-1)).toBe("Stopped after creating 5 of 12 issues, all in their first status; no relations or comments were added.");
  });

  it("logs refused labels and milestones and goes on (P27-019)", async () => {
    fake.refuse = (path) => /labels|milestones/u.test(path) ? 500 : undefined;
    expect(await run()).toMatchObject({ project: "project", stopped: false, missing: 0 });
    expect(log).toContain("Skipped the label “bug”: Refused.");
    expect(log).toContain("Created 0 labels.");
    expect(log).toContain("Created 12 issues.");
  });

  it("ends at once when the connection is lost, naming the project it made (P27-020)", async () => {
    fake.refuse = (path) => path.endsWith("/issues") && fake.issues === 1 ? "offline" : undefined;
    const result = await run();
    expect(result).toMatchObject({ project: "project", key: "DEMO", stopped: false, missing: 11 });
    expect(result.failure).toContain("Check your connection");
    expect(log.filter((line) => line.startsWith("Skipped"))).toEqual([]);
    expect(log.at(-1)).toMatch(/^Stopped after creating 1 of 12 issues/u);
  });

  it("counts the issues the server refused (P27-026)", async () => {
    fake.refuse = (path) => path.endsWith("/issues") ? 403 : undefined;
    expect(await run()).toMatchObject({ planned: 12, missing: 12, stopped: false });
  });

  it("numbers a taken key and keeps the name within 200 characters (P27-022)", async () => {
    fake.refuse = (path, body) => path.endsWith("/projects") && body.key === "DEMO" ? 409 : undefined;
    expect(await run({ name: "N".repeat(200) })).toMatchObject({ key: "DEMO2" });
    expect(fake.posts[0]?.body.name).toBe(`${"N".repeat(198)} 2`);
  });

  it("rejects when no project was made", async () => {
    fake.refuse = (path) => path.endsWith("/projects") ? 403 : undefined;
    await expect(run()).rejects.toThrow("Refused.");
  });
});
