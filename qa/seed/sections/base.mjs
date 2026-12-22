// Base dataset: port of apps/web/src/seed.ts runSeed (the /seed page, ADR 0090) through the API, no browser.
// Atlas Platform (ATL, "large" = 96 issues) and Marketing Site (MKT, "small" = 12 issues).
import { day } from "../lib.mjs";
import { plain } from "../docs.mjs";
import { moveToCategory } from "../issues.mjs";

const sizes = { small: 12, medium: 36, large: 96 };
const areas = ["Login", "Board", "Search", "Notifications", "Billing", "Import", "Settings", "Mobile app", "API", "Reports", "Onboarding", "Exports"];
const subjects = [
  "loops after the OIDC callback", "loses the scroll position on refresh", "is slow with 5,000 cards", "needs keyboard shortcuts",
  "shows the wrong time zone", "should remember the last filter", "times out on large files", "needs an empty state",
  "breaks in dark mode", "double-counts archived items", "should support bulk edit", "needs audit logging",
];
const epics = ["Q1 onboarding revamp", "Search that people trust", "Faster boards", "Billing v2", "Accessibility pass", "Mobile parity"];
const labels = ["bug", "frontend", "backend", "ux", "performance", "docs", "security", "tech-debt"];
const priorities = ["none", "low", "medium", "high", "urgent"];
const statuses = ["backlog", "todo", "active", "backlog", "done", "todo", "active", "canceled", "backlog", "done"];
const notes = ["Reproduced on staging with a fresh account.", "Looks related to the caching change from last sprint.", "I can take this after the release.", "Customer reported it twice this week.", "Added steps to reproduce in the description."];

export function seedPlan(size, types) {
  const count = sizes[size];
  const epic = types.includes("epic");
  const work = types.filter((t) => t !== "epic");
  const kinds = work.length > 0 ? work : types;
  const epicCount = epic ? Math.max(1, Math.round(count / 12)) : 0;
  const issues = [];
  for (let at = 0; at < epicCount; at++) issues.push({ title: epics[at % epics.length], type: "epic", priority: priorities[(at + 2) % 5], status: at === 0 ? "active" : "todo", labels: [], description: "The goals and the issues that make up this piece of work.", comments: [], milestone: at % 2, dueIn: 21 + at * 14 });
  for (let at = 0; issues.length < count; at++) {
    const type = kinds[at % kinds.length] ?? "task";
    const area = areas[at % areas.length], subject = subjects[(at * 5) % subjects.length], status = statuses[at % statuses.length];
    const startIn = status === "active" ? -((at % 5) + 1) : undefined;
    issues.push({
      title: `${area} ${subject}`, type, status, priority: priorities[(at * 3) % 5],
      labels: [labels[at % labels.length], ...(at % 3 === 0 ? [labels[(at + 3) % labels.length]] : [])],
      description: `${area}: ${subject}. Seen by several people; see the comments for details.`,
      comments: at % 4 === 0 ? [notes[at % notes.length], notes[(at + 2) % notes.length]] : at % 4 === 2 ? [notes[at % notes.length]] : [],
      ...(epicCount > 0 && at % 2 === 0 && { parent: at % epicCount }),
      ...(at % 3 === 1 && { milestone: at % 2 }),
      ...(startIn !== undefined && { startIn }),
      ...(at % 4 !== 3 && status !== "done" && status !== "canceled" && { dueIn: Math.max((at % 9) * 3 - 4, startIn ?? -Infinity) }),
    });
  }
  const relations = [];
  for (let at = epicCount; at + 3 < issues.length && relations.length < Math.ceil(count / 6); at += 5) relations.push({ from: at, kind: ["blocked-by", "relates", "duplicates"][relations.length % 3], to: at + 3 });
  return { labels, issues, relations, milestones: [{ name: "Release 1.0", targetIn: 14 }, { name: "Release 1.1", targetIn: 42 }] };
}

async function seedProject(ctx, { name, key, size }) {
  const { o, state } = ctx;
  state.base ??= {};
  const st = (state.base[key] ??= { issues: [] });
  let project = ctx.projects.find((p) => p.key === key);
  if (project && !st.project) {
    // Made by someone else (the /seed page, or another out dir): use it as is when it is already full.
    const n = (await ctx.issues(key)).length;
    if (n >= sizes[size]) { ctx.exists(); ctx.note(`${key} already has ${n} issues; base data left as is`); return; }
    if (n > 0) { ctx.note(`${key} exists with ${n} issues not made by this out dir; base data left as is`); return; }
  }
  if (!project) {
    project = await ctx.attempt(`project ${key}`, () => o.post(o.w("/projects"), { name, key, slug: `${key.toLowerCase()}-${String(Date.now() % 100000)}` }));
    if (!project) return;
    await ctx.refreshProjects();
  } else ctx.exists();
  st.project = project.id; ctx.save();
  const pid = project.id;
  const types = (await ctx.list(o, o.w(`/projects/${pid}/issue-types`))).filter((t) => t.active).map((t) => t.type.key);
  const plan = seedPlan(size, types);
  const have = await ctx.list(o, o.w(`/labels?projectId=${pid}`), { paged: true });
  // A workspace label of the same name works in the project too; a second one is refused.
  const labelIds = new Map(have.map((l) => [l.name, l.id]));
  for (const l of plan.labels) {
    if (labelIds.has(l)) { ctx.exists(); continue; }
    const r = await ctx.attempt(`label ${key}/${l}`, () => o.post(o.w("/labels"), { projectId: pid, name: l }));
    if (r?.id) labelIds.set(l, r.id);
  }
  const ms = await ctx.list(o, o.w(`/projects/${pid}/milestones`));
  const milestones = [];
  for (const m of plan.milestones) {
    let cur = ms.find((x) => x.name === m.name);
    if (cur) ctx.exists();
    else cur = await ctx.attempt(`milestone ${key}/${m.name}`, () => o.post(o.w(`/projects/${pid}/milestones`), { name: m.name, targetDate: day(m.targetIn) }));
    milestones.push(cur?.id);
  }
  for (const [i, pl] of plan.issues.entries()) {
    if (st.issues[i]) { ctx.exists(); continue; }
    const parentId = pl.parent === undefined ? undefined : st.issues[pl.parent];
    const milestoneId = pl.milestone === undefined ? undefined : milestones[pl.milestone];
    const r = await ctx.attempt(`create ${key} #${i}`, () => o.post(o.w("/issues"), {
      projectId: pid, title: pl.title, ...(types.includes(pl.type) && { type: pl.type }), priority: pl.priority,
      description: plain(pl.description), labelIds: pl.labels.flatMap((l) => labelIds.get(l) ?? []),
      ...(parentId && { parentId }), ...(milestoneId && { milestoneId }),
      ...(pl.startIn !== undefined && { startDate: day(pl.startIn) }), ...(pl.dueIn !== undefined && { dueDate: day(pl.dueIn) }),
    }));
    st.issues[i] = r?.id ?? null; ctx.save();
  }
  for (const [i, pl] of plan.issues.entries()) {
    const id = st.issues[i]; if (!id) continue;
    await ctx.once(`base-${key}-move-${i}`, async () => { await moveToCategory(o, await o.issue(id), pl.status); return true; });
  }
  for (const [i, r] of plan.relations.entries()) {
    const from = st.issues[r.from], to = st.issues[r.to]; if (!from || !to) continue;
    await ctx.once(`base-${key}-rel-${i}`, async () => o.post(o.w(`/issues/${from}/relations`), { kind: r.kind, issueId: to }, await o.ifMatch(from)));
  }
  for (const [i, pl] of plan.issues.entries()) {
    const id = st.issues[i]; if (!id) continue;
    for (const [k, text] of pl.comments.entries()) await ctx.once(`base-${key}-comment-${i}-${k}`, async () => o.post(o.w(`/issues/${id}/comments`), { body: plain(text) }, await o.ifMatch(id)));
  }
}

export default async function base(ctx) {
  await seedProject(ctx, { name: "Atlas Platform", key: "ATL", size: "large" });
  await seedProject(ctx, { name: "Marketing Site", key: "MKT", size: "small" });
  await ctx.refreshProjects();
}
