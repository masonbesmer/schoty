import type { components } from "@schoty/sdk";
import { api, APIError, data, message, pages, requestKey, versionTag } from "./api.ts";
import { textDoc } from "./issues.ts";
import { dateAfter } from "./dates.ts";
import { issueCount } from "./naming.ts";
import { themes } from "./seed-content.ts";

type Priority = components["schemas"]["Priority"];
type Category = components["schemas"]["StatusCategory"];
type RelationKind = components["schemas"]["IssueRelationKind"];
type Issue = components["schemas"]["Issue"];

/** How much demo data /seed creates (ADR 0090). */
export type SeedSize = "small" | "medium" | "large";
export const seedSizes: Record<SeedSize, { issues: number; label: string }> = {
  small: { issues: 12, label: "Small (12 issues)" },
  medium: { issues: 36, label: "Medium (36 issues)" },
  large: { issues: 96, label: "Large (96 issues)" },
};

/** One issue to create; parent, relations and comments refer to other issues by their place in the plan. */
export type PlannedIssue = {
  title: string; type: string; priority: Priority; status: Category; labels: string[];
  description: string; comments: string[]; parent?: number; milestone?: number; startIn?: number; dueIn?: number;
  /** Assigned to the person seeding. */
  mine: boolean;
};
export type SeedPlan = {
  labels: string[];
  milestones: { name: string; targetIn: number }[];
  issues: PlannedIssue[];
  relations: { from: number; kind: RelationKind; to: number }[];
};

const labels = ["bug", "frontend", "backend", "ux", "performance", "docs", "security", "tech-debt"];
const priorities: Priority[] = ["none", "low", "medium", "high", "urgent"];
/** Spread over every status category, most work still open. */
const statuses: Category[] = ["backlog", "todo", "active", "backlog", "done", "todo", "active", "canceled", "backlog", "done"];
const notes = [
  "Reproduced on staging with a fresh account.",
  "Looks related to the caching change from last sprint.",
  "This can wait until after the release.",
  "Customers reported it twice this week.",
  "The steps to reproduce are in the description.",
];

/** The dates of the `at`-th issue: past work ends before today, active work runs across it (some of it late), planned work starts later. */
function dates(status: Category, at: number): Pick<PlannedIssue, "startIn" | "dueIn"> {
  if (status === "canceled" || at % 3 === 2) return {};
  const startIn = { done: -((at * 7) % 30) - 12, active: -((at * 5) % 18) - 1, todo: (at * 7) % 25 + 1, backlog: 0 }[status];
  const length = 3 + (at * 3) % 14;
  return status === "backlog" ? { dueIn: 20 + (at * 11) % 40 } : { startIn, dueIn: status === "done" ? Math.min(startIn + length, -1) : startIn + length };
}

/**
 * The demo data, deterministic for a size and the project's issue types: labels, two milestones, epics (when the project
 * has the epic type) each with children, issues of the other types over every priority and status category, dates around
 * today, relations and comments. No title is used twice; about a third of the issues belong to the person seeding.
 */
export function seedPlan(size: SeedSize, types: string[]): SeedPlan {
  const count = seedSizes[size].issues;
  const work = types.filter((type) => type !== "epic");
  const kinds = work.length > 0 ? work : types;
  const epicCount = types.includes("epic") ? Math.min(themes.length, Math.max(1, Math.round(count / 12))) : 0;
  const issues: PlannedIssue[] = themes.slice(0, epicCount).map((theme, at) => ({
    title: theme.epic, type: "epic", priority: priorities[(at + 2) % priorities.length] ?? "medium", status: at < 3 ? "active" : "todo", // those that have started
    labels: [], description: theme.goal, comments: [], milestone: at % 2, startIn: at * 7 - 21, dueIn: 21 + at * 14, mine: at % 2 === 0,
  }));
  const left = themes.map((theme) => ({ bugs: [...theme.bugs], work: [...theme.work] }));
  for (let at = 0; issues.length < count; at++) {
    const place = at % themes.length;
    const round = Math.floor(at / themes.length);
    const theme = themes[place];
    const titles = left[place];
    if (!theme || !titles) break;
    const type = kinds[(place + round) % kinds.length] ?? "task";
    const [own, other] = type === "bug" ? [titles.bugs, titles.work] : [titles.work, titles.bugs];
    const title = own.shift() ?? other.shift();
    if (title === undefined) break;
    const status = statuses[at % statuses.length] ?? "backlog";
    const area = theme.labels[round % 2 === 0 ? 0 : 1];
    issues.push({
      title, type, status,
      priority: priorities[(at * 3 + Math.floor(at / 10)) % priorities.length] ?? "none",
      labels: type === "bug" ? ["bug", area] : at % 7 === 5 ? [area, "tech-debt"] : [area],
      description: `${title}. Part of “${theme.epic}”: ${theme.goal}`,
      comments: at % 4 === 0 ? [notes[at % notes.length] ?? "Noted.", notes[(at + 2) % notes.length] ?? "Thanks."] : at % 4 === 2 ? [notes[at % notes.length] ?? "Noted."] : [],
      // Half of an epic's theme are its children, so every epic has some.
      ...(place < epicCount && round % 2 === 0 && { parent: place }),
      ...(at % 3 === 1 && { milestone: at % 2 }),
      ...dates(status, at),
      mine: at % 3 === 0,
    });
  }
  const relations: SeedPlan["relations"] = [];
  for (let at = epicCount; at + 3 < issues.length && relations.length < Math.ceil(count / 6); at += 5) {
    relations.push({ from: at, kind: relations.length % 2 === 0 ? "blocked-by" : "relates", to: at + 3 });
  }
  return {
    labels, issues, relations,
    milestones: [{ name: "Release 1.0", targetIn: 14 }, { name: "Release 1.1", targetIn: 42 }],
  };
}

const day = (offset: number) => dateAfter(offset);
const rank: Record<Category, number> = { backlog: 0, todo: 1, active: 2, done: 3, canceled: 3 };

export type SeedLog = (line: string) => void;

const count = (n: number, noun: string) => `${String(n)} ${noun}${n === 1 ? "" : "s"}`;

/** Nothing more can be done for now: no connection, or the session is over. Skipping step after step would only waste the plan (P27-020). */
const cutOff = (error: unknown) => !(error instanceof APIError) || error.status === 401 || error.status === 503;

/** How a run ended: `stopped` by the person, `failure` when it was cut off; `missing` of the `planned` issues could not be created. */
export type SeedResult = { project: string; key: string; stopped: boolean; failure?: string; planned: number; missing: number };

/**
 * What a run is offered to call its project: the first DEMO key not in use, and a name after the key, so that several
 * demo projects can be told apart in the navigator (P27-018).
 */
export function suggestDemo(taken: ReadonlySet<string>, key?: string): { key: string; name: string } {
  let free = key;
  for (let n = 1; free === undefined; n++) {
    const next = n === 1 ? "DEMO" : `DEMO${String(n)}`;
    if (!taken.has(next)) free = next;
  }
  const number = /^DEMO(\d*)$/u.exec(free)?.[1];
  return { key: free, name: number === undefined ? `Demo ${free}`.trim() : `Demo project ${number}`.trim() };
}

/** Ends a run between two steps, with what to say about it. */
class Ended extends Error {}

/**
 * Creates a project named `name` (key `key`, or the first free variant of it) in `workspace` and fills it from the plan,
 * through the normal API as the signed-in user: every permission, workflow and version check applies. A step that the
 * server refuses is logged and skipped; a lost connection ends the run. `stopped` is checked between steps, and the log says
 * what was made so far. Rejects only while there is no project yet: from then on the result names it, however the run ended.
 */
export async function runSeed({ workspace, name, key, size, log, stopped }: {
  workspace: string; name: string; key: string; size: SeedSize; log: SeedLog; stopped: () => boolean;
}): Promise<SeedResult> {
  const project = await createProject(workspace, name, key, log);
  const made: (Issue | undefined)[] = [];
  let planned = 0;
  let sofar = "creating the project";
  const result = (end: Pick<SeedResult, "stopped" | "failure">) => ({ project: project.id, key: project.key, planned, missing: planned - made.filter(Boolean).length, ...end });
  /** Runs one step: the server's refusal is logged as `skipped`, an interruption or a stop ends the run. */
  async function step<T>(skipped: string, action: () => Promise<T>): Promise<T | undefined> {
    if (stopped()) throw new Ended();
    try { return await action(); } catch (error) {
      if (cutOff(error)) throw error;
      log(`${skipped}: ${message(error)}`);
      return undefined;
    }
  }
  try {
    const types = data(await api.GET("/workspaces/{workspace}/projects/{project}/issue-types", { params: { path: { workspace, project: project.id } } })).items
      .filter((item) => item.active).map((item) => item.type.key);
    const me = data(await api.GET("/me")).id;
    const plan = seedPlan(size, types);
    planned = plan.issues.length;
    // A workspace label with one of these names already works in the project, and the server refuses a second one.
    const existing = await step("Could not look up the workspace’s labels", () => pages(async (cursor) => data(await api.GET("/workspaces/{workspace}/labels", {
      params: { path: { workspace }, query: { projectId: project.id, limit: 100, ...(cursor && { cursor }) } } }))));
    const labelIds = new Map((existing ?? []).map((label) => [label.name.toLowerCase(), label.id]));
    const missing = plan.labels.filter((label) => !labelIds.has(label));
    for (const label of missing) {
      const row = await step(`Skipped the label “${label}”`, async () => data(await api.POST("/workspaces/{workspace}/labels", { params: { path: { workspace } }, body: { projectId: project.id, name: label } })));
      if (row) labelIds.set(label, row.id);
    }
    log(`Created ${count(missing.filter((label) => labelIds.has(label)).length, "label")}.${missing.length < plan.labels.length ? " The workspace already has the others." : ""}`);
    const milestones: (string | undefined)[] = [];
    for (const milestone of plan.milestones) {
      const row = await step(`Skipped the milestone “${milestone.name}”`, async () => data(await api.POST("/workspaces/{workspace}/projects/{project}/milestones", {
        params: { path: { workspace, project: project.id } }, body: { name: milestone.name, targetDate: day(milestone.targetIn) },
      })));
      milestones.push(row?.id);
    }
    log(`Created ${count(milestones.filter(Boolean).length, "milestone")}.`);

    const created = () => made.filter(Boolean).length;
    for (const [at, issue] of plan.issues.entries()) {
      sofar = `creating ${String(created())} of ${issueCount(planned)}, all in their first status; no relations or comments were added`;
      const parentId = issue.parent === undefined ? undefined : made[issue.parent]?.id;
      const milestoneId = issue.milestone === undefined ? undefined : milestones[issue.milestone];
      const body = {
        projectId: project.id, title: issue.title, ...(types.includes(issue.type) && { type: issue.type }), priority: issue.priority,
        description: textDoc(issue.description), labelIds: issue.labels.flatMap((label) => labelIds.get(label) ?? []),
        ...(issue.mine && { assigneeIds: [me] }), ...(parentId && { parentId }), ...(milestoneId && { milestoneId }),
        ...(issue.startIn !== undefined && { startDate: day(issue.startIn) }), ...(issue.dueIn !== undefined && { dueDate: day(issue.dueIn) }),
      };
      made.push(await step(`Skipped “${issue.title}”`, async () =>
        data(await api.POST("/workspaces/{workspace}/issues", { params: { path: { workspace }, header: { "Idempotency-Key": requestKey() } }, body }))));
      if ((at + 1) % 12 === 0 && at + 1 < planned) log(`Creating issues: ${String(at + 1)} of ${String(planned)}…`);
    }
    log(`Created ${issueCount(created())}.`);

    let moved = 0;
    for (const [at, issue] of plan.issues.entries()) {
      sofar = `creating ${issueCount(created())} and moving ${String(moved)} of them to their statuses; no relations or comments were added`;
      const row = made[at];
      if (row && await step(`Left ${row.key} where it is`, () => moveTo(workspace, row, issue.status, log))) moved++;
    }
    log(`Moved ${issueCount(moved)} to ${moved === 1 ? "its status" : "their statuses"}.`);

    let related = 0;
    for (const relation of plan.relations) {
      const from = made[relation.from];
      const to = made[relation.to];
      sofar = `creating ${issueCount(created())} and adding ${count(related, "relation")}; no comments were added`;
      if (!from || !to) continue;
      if (await step(`Skipped a relation of ${from.key}`, async () => data(await api.POST("/workspaces/{workspace}/issues/{issue}/relations", {
        params: { path: { workspace, issue: from.id }, header: { "If-Match": versionTag((await fresh(workspace, from.id)).version), "Idempotency-Key": requestKey() } },
        body: { kind: relation.kind, issueId: to.id },
      })))) related++;
    }
    log(`Added ${count(related, "relation")}.`);

    let comments = 0;
    for (const [at, issue] of plan.issues.entries()) {
      const row = made[at];
      if (!row) continue;
      for (const text of issue.comments) {
        sofar = `creating ${issueCount(created())} and adding ${count(comments, "comment")}`;
        if (await step(`Skipped a comment on ${row.key}`, async () => data(await api.POST("/workspaces/{workspace}/issues/{issue}/comments", {
          params: { path: { workspace, issue: row.id }, header: { "If-Match": versionTag((await fresh(workspace, row.id)).version), "Idempotency-Key": requestKey() } },
          body: { body: textDoc(text) },
        })))) comments++;
      }
    }
    log(`Added ${count(comments, "comment")}.`);

    sofar = "adding everything but the dashboard";
    if (await step("Skipped the dashboard", () => createDashboard(workspace, project.id, project.name))) log("Created a dashboard.");
    return result({ stopped: false });
  } catch (error) {
    log(`Stopped after ${sofar}.`);
    return result(error instanceof Ended ? { stopped: true } : { stopped: false, failure: message(error) });
  }
}

/** A project dashboard over a view of the project's open issues: who has what, by status and priority, and what is due. */
async function createDashboard(workspace: string, project: string, name: string) {
  const view = data(await api.POST("/workspaces/{workspace}/views", {
    params: { path: { workspace }, header: { "Idempotency-Key": requestKey() } },
    body: {
      name: "Open issues", scope: "project", scopeId: project, display: { layout: "list", grouping: "status", columns: [] },
      query: {
        filter: { kind: "or", children: (["backlog", "todo", "active"] as const).map((value) => ({ kind: "status-category" as const, value })) },
        sort: { field: "due-date", direction: "asc" },
      },
    },
  }));
  return data(await api.POST("/workspaces/{workspace}/dashboards", {
    params: { path: { workspace } },
    body: {
      name: Array.from(`${name} overview`).slice(0, 200).join(""), scope: "project", scopeId: project, widgets: [
        { kind: "view_count", viewId: view.id, x: 0, y: 0, w: 4, h: 4, groupBy: "status_category" },
        { kind: "view_count", viewId: view.id, x: 4, y: 0, w: 4, h: 4, groupBy: "priority" },
        { kind: "my_work", x: 8, y: 0, w: 4, h: 4 },
        { kind: "calendar", viewId: view.id, x: 0, y: 4, w: 12, h: 4, days: 14 },
      ],
    },
  }));
}

async function fresh(workspace: string, issue: string) {
  return data(await api.GET("/workspaces/{workspace}/issues/{issue}", { params: { path: { workspace, issue } } }));
}

/** Creates the project; when the key or slug is taken, tries KEY2, KEY3… The name gets the same number, within its 200 characters. */
async function createProject(workspace: string, name: string, key: string, log: SeedLog) {
  for (let attempt = 1; attempt <= 9; attempt++) {
    const suffix = attempt === 1 ? "" : String(attempt);
    const tryKey = `${key.slice(0, 10 - suffix.length)}${suffix}`;
    const result = await api.POST("/workspaces/{workspace}/projects", {
      params: { path: { workspace } },
      body: { name: suffix ? `${Array.from(name).slice(0, 198).join("").trimEnd()} ${suffix}` : name, key: tryKey, slug: `${tryKey.toLowerCase()}-${String(Date.now() % 100000)}` },
    });
    if (result.response.status === 409) continue;
    const project = data(result);
    log(`Created project ${project.key} ${project.name}.`);
    return project;
  }
  throw new Error(`The keys ${key} to ${key}9 are all taken. Choose another key.`);
}

/**
 * Walks the workflow from the issue's status to one in `target`'s category, one allowed transition at a time (preferring
 * the target category, else the furthest step forward). Gives up after six steps or when nothing moves it closer, and says so.
 */
async function moveTo(workspace: string, issue: Issue, target: Category, log: SeedLog): Promise<boolean> {
  let current = issue;
  for (let step = 0; step < 6; step++) {
    const page = data(await api.GET("/workspaces/{workspace}/issues/{issue}/transitions", { params: { path: { workspace, issue: current.id } } }));
    const category = (status: string) => page.statuses.find((item) => item.id === status)?.category;
    if (category(current.status) === target) return true;
    const options = page.items.map((item) => ({ item, category: category(item.to) }));
    const pick = options.find((option) => option.category === target)
      ?? options.filter((option) => option.category && option.category !== "canceled" && rank[option.category] > rank[category(current.status) ?? "backlog"])
        .sort((a, b) => rank[b.category ?? "backlog"] - rank[a.category ?? "backlog"])[0];
    if (!pick) break;
    current = data(await api.POST("/workspaces/{workspace}/issues/{issue}/transition", {
      params: { path: { workspace, issue: current.id }, header: { "If-Match": versionTag(current.version), "Idempotency-Key": requestKey() } },
      body: { transitionId: pick.item.id, acknowledgedWarnings: ["blocked"] },
    }));
  }
  log(`Left ${current.key} where it is: the workflow has no way to its planned status.`);
  return false;
}
