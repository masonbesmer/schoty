import type { components } from "@schoty/sdk";
import { api, data, message, pages, requestKey, versionTag } from "./api.ts";
import { textDoc } from "./issues.ts";
import { dateAfter } from "./dates.ts";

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
};
export type SeedPlan = {
  labels: string[];
  milestones: { name: string; targetIn: number }[];
  issues: PlannedIssue[];
  relations: { from: number; kind: RelationKind; to: number }[];
};

const areas = ["Login", "Board", "Search", "Notifications", "Billing", "Import", "Settings", "Mobile app", "API", "Reports", "Onboarding", "Exports"];
const subjects = [
  "loops after the OIDC callback", "loses the scroll position on refresh", "is slow with 5,000 cards", "needs keyboard shortcuts",
  "shows the wrong time zone", "should remember the last filter", "times out on large files", "needs an empty state",
  "breaks in dark mode", "double-counts archived items", "should support bulk edit", "needs audit logging",
];
const epics = ["Q1 onboarding revamp", "Search that people trust", "Faster boards", "Billing v2", "Accessibility pass", "Mobile parity"];
const labels = ["bug", "frontend", "backend", "ux", "performance", "docs", "security", "tech-debt"];
const priorities: Priority[] = ["none", "low", "medium", "high", "urgent"];
/** Spread over every status category, most work still open. */
const statuses: Category[] = ["backlog", "todo", "active", "backlog", "done", "todo", "active", "canceled", "backlog", "done"];
const notes = [
  "Reproduced on staging with a fresh account.",
  "Looks related to the caching change from last sprint.",
  "I can take this after the release.",
  "Customer reported it twice this week.",
  "Added steps to reproduce in the description.",
];

/**
 * The demo data, deterministic for a size and the project's issue types: labels, two milestones, epics (when the project
 * has the epic type) with children, issues of the other types over every priority and status category, some start and
 * due dates, a few relations and comments.
 */
export function seedPlan(size: SeedSize, types: string[]): SeedPlan {
  const count = seedSizes[size].issues;
  const epic = types.includes("epic");
  const work = types.filter((type) => type !== "epic");
  const kinds = work.length > 0 ? work : types;
  const epicCount = epic ? Math.max(1, Math.round(count / 12)) : 0;
  const issues: PlannedIssue[] = [];
  for (let at = 0; at < epicCount; at++) {
    issues.push({
      title: epics[at % epics.length] ?? "Epic", type: "epic", priority: priorities[(at + 2) % priorities.length] ?? "medium", status: at === 0 ? "active" : "todo",
      labels: [], description: "The goals and the issues that make up this piece of work.", comments: [], milestone: at % 2, dueIn: 21 + at * 14,
    });
  }
  for (let at = 0; issues.length < count; at++) {
    const type = kinds[at % kinds.length] ?? "task";
    const area = areas[at % areas.length] ?? "App";
    const subject = subjects[(at * 5) % subjects.length] ?? "needs work";
    const status = statuses[at % statuses.length] ?? "backlog";
    const startIn = status === "active" ? -((at % 5) + 1) : undefined;
    issues.push({
      title: `${area} ${subject}`, type, status,
      priority: priorities[(at * 3) % priorities.length] ?? "none",
      labels: [labels[at % labels.length], ...(at % 3 === 0 ? [labels[(at + 3) % labels.length]] : [])].filter((label): label is string => Boolean(label)),
      description: `${area}: ${subject}. Seen by several people; see the comments for details.`,
      comments: at % 4 === 0 ? [notes[at % notes.length] ?? "Noted.", notes[(at + 2) % notes.length] ?? "Thanks."] : at % 4 === 2 ? [notes[at % notes.length] ?? "Noted."] : [],
      ...(epicCount > 0 && at % 2 === 0 && { parent: at % epicCount }),
      ...(at % 3 === 1 && { milestone: at % 2 }),
      ...(startIn !== undefined && { startIn }),
      // Some open work is overdue, but never due before it starts (A14-1).
      ...(at % 4 !== 3 && status !== "done" && status !== "canceled" && { dueIn: Math.max((at % 9) * 3 - 4, startIn ?? -Infinity) }),
    });
  }
  const first = epicCount;
  const relations: SeedPlan["relations"] = [];
  for (let at = first; at + 3 < issues.length && relations.length < Math.ceil(count / 6); at += 5) {
    const kinds: RelationKind[] = ["blocked-by", "relates", "duplicates"];
    relations.push({ from: at, kind: kinds[relations.length % kinds.length] ?? "relates", to: at + 3 });
  }
  return {
    labels, issues, relations,
    milestones: [{ name: "Release 1.0", targetIn: 14 }, { name: "Release 1.1", targetIn: 42 }],
  };
}

const day = (offset: number) => dateAfter(offset);
const rank: Record<Category, number> = { backlog: 0, todo: 1, active: 2, done: 3, canceled: 3 };

export type SeedLog = (line: string) => void;

/**
 * Creates a project named `name` (key `key`, or the first free variant of it) in `workspace` and fills it from the plan,
 * through the normal API as the signed-in user: every permission, workflow and version check applies. A step that the
 * server refuses is logged and skipped. `stopped` is checked between steps; a stop logs what was made. Resolves to the new
 * project's id and whether it stopped early.
 */
export async function runSeed({ workspace, name, key, size, log, stopped }: {
  workspace: string; name: string; key: string; size: SeedSize; log: SeedLog; stopped: () => boolean;
}): Promise<{ project: string; stopped: boolean }> {
  const project = await createProject(workspace, name, key, log);
  const types = data(await api.GET("/workspaces/{workspace}/projects/{project}/issue-types", { params: { path: { workspace, project: project.id } } })).items
    .filter((item) => item.active).map((item) => item.type.key);
  const plan = seedPlan(size, types);
  // A workspace label with one of these names already works in the project, and the server refuses a second one.
  const existing = await pages(async (cursor) => data(await api.GET("/workspaces/{workspace}/labels", {
    params: { path: { workspace }, query: { projectId: project.id, limit: 100, ...(cursor && { cursor }) } } })));
  const labelIds = new Map(existing.map((label) => [label.name.toLowerCase(), label.id]));
  for (const label of plan.labels) {
    if (!labelIds.has(label)) labelIds.set(label, data(await api.POST("/workspaces/{workspace}/labels", { params: { path: { workspace } }, body: { projectId: project.id, name: label } })).id);
  }
  log(`Created ${String(plan.labels.length)} labels.`);
  const milestones: string[] = [];
  for (const milestone of plan.milestones) {
    milestones.push(data(await api.POST("/workspaces/{workspace}/projects/{project}/milestones", {
      params: { path: { workspace, project: project.id } }, body: { name: milestone.name, targetDate: day(milestone.targetIn) },
    })).id);
  }
  log(`Created ${String(milestones.length)} milestones.`);

  const halt = (summary: string) => {
    log(`Stopped after ${summary}.`);
    return { project: project.id, stopped: true };
  };
  const made: (Issue | undefined)[] = [];
  const created = () => made.filter(Boolean).length;
  for (const planned of plan.issues) {
    if (stopped()) return halt(`creating ${String(created())} of ${String(plan.issues.length)} issues, all in their first status; no relations or comments were added`);
    const parentId = planned.parent === undefined ? undefined : made[planned.parent]?.id;
    const milestoneId = planned.milestone === undefined ? undefined : milestones[planned.milestone];
    const body = {
      projectId: project.id, title: planned.title, ...(types.includes(planned.type) && { type: planned.type }), priority: planned.priority,
      description: textDoc(planned.description), labelIds: planned.labels.flatMap((label) => labelIds.get(label) ?? []),
      ...(parentId && { parentId }), ...(milestoneId && { milestoneId }),
      ...(planned.startIn !== undefined && { startDate: day(planned.startIn) }), ...(planned.dueIn !== undefined && { dueDate: day(planned.dueIn) }),
    };
    try {
      made.push(data(await api.POST("/workspaces/{workspace}/issues", { params: { path: { workspace }, header: { "Idempotency-Key": requestKey() } }, body })));
    } catch (error) {
      log(`Skipped “${planned.title}”: ${message(error)}`);
      made.push(undefined);
    }
  }
  log(`Created ${String(created())} issues.`);

  let moved = 0;
  for (const [at, planned] of plan.issues.entries()) {
    const issue = made[at];
    if (stopped()) return halt(`creating ${String(created())} issues and moving ${String(moved)} of them to their statuses; no relations or comments were added`);
    if (issue && await moveTo(workspace, issue, planned.status, log)) moved++;
  }
  log(`Moved ${String(moved)} issues to their statuses.`);

  let related = 0;
  for (const relation of plan.relations) {
    const from = made[relation.from];
    const to = made[relation.to];
    if (stopped()) return halt(`creating ${String(created())} issues and adding ${String(related)} relations; no comments were added`);
    if (!from || !to) continue;
    try {
      const current = await fresh(workspace, from.id);
      data(await api.POST("/workspaces/{workspace}/issues/{issue}/relations", {
        params: { path: { workspace, issue: from.id }, header: { "If-Match": versionTag(current.version), "Idempotency-Key": requestKey() } },
        body: { kind: relation.kind, issueId: to.id },
      }));
      related++;
    } catch (error) { log(`Skipped a relation of ${from.key}: ${message(error)}`); }
  }
  log(`Added ${String(related)} relations.`);

  let comments = 0;
  for (const [at, planned] of plan.issues.entries()) {
    const issue = made[at];
    if (stopped()) return halt(`creating ${String(created())} issues and adding ${String(comments)} comments`);
    if (!issue) continue;
    for (const text of planned.comments) {
      try {
        const current = await fresh(workspace, issue.id);
        data(await api.POST("/workspaces/{workspace}/issues/{issue}/comments", {
          params: { path: { workspace, issue: issue.id }, header: { "If-Match": versionTag(current.version), "Idempotency-Key": requestKey() } },
          body: { body: textDoc(text) },
        }));
        comments++;
      } catch (error) { log(`Skipped a comment on ${issue.key}: ${message(error)}`); }
    }
  }
  log(`Added ${String(comments)} comments.`);
  return { project: project.id, stopped: false };
}

async function fresh(workspace: string, issue: string) {
  return data(await api.GET("/workspaces/{workspace}/issues/{issue}", { params: { path: { workspace, issue } } }));
}

/** Creates the project; when the key or slug is taken, tries KEY2, KEY3… */
async function createProject(workspace: string, name: string, key: string, log: SeedLog) {
  for (let attempt = 1; attempt <= 9; attempt++) {
    const suffix = attempt === 1 ? "" : String(attempt);
    const tryKey = `${key.slice(0, 10 - suffix.length)}${suffix}`;
    const result = await api.POST("/workspaces/{workspace}/projects", {
      params: { path: { workspace } }, body: { name: attempt === 1 ? name : `${name} ${suffix}`, key: tryKey, slug: `${tryKey.toLowerCase()}-${String(Date.now() % 100000)}` },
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
 * the target category, else the furthest step forward). Gives up after six steps or when nothing moves it closer.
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
    if (!pick) return false;
    try {
      current = data(await api.POST("/workspaces/{workspace}/issues/{issue}/transition", {
        params: { path: { workspace, issue: current.id }, header: { "If-Match": versionTag(current.version), "Idempotency-Key": requestKey() } },
        body: { transitionId: pick.item.id, acknowledgedWarnings: ["blocked"] },
      }));
    } catch (error) {
      log(`Left ${current.key} where it is: ${message(error)}`);
      return false;
    }
  }
  return false;
}
