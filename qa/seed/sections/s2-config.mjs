// Config: labels (workspace + project), custom issue types, 13 custom fields (one per kind), type/field bindings,
// the "Engineering flow" workflow with approval/role/blocker rules, a draft workflow, workflow bindings.
import { randomUUID } from "node:crypto";

export default async function config(ctx) {
  const { o, P } = ctx;
  await o.reauth();
  await ctx.refs();
  // --- labels
  const wsLabels = ["customer-reported", "regression", "needs-design", "good-first-issue", "blocked-external", "release-note"];
  const projLabels = { ATL: ["api", "infra", "database", "auth"], MKT: ["copy", "seo", "landing-page", "analytics", "brand"] };
  const have = (proj) => ctx.list(o, o.w(`/labels${proj ? `?projectId=${P[proj]}` : ""}`), { paged: true });
  let existing = await have();
  for (const n of wsLabels) {
    if (existing.some((l) => l.name === n && !l.projectId)) ctx.exists();
    else await ctx.attempt(`label ${n}`, () => o.post(o.w("/labels"), { name: n }));
  }
  for (const [p, names] of Object.entries(projLabels)) {
    if (!P[p]) continue;
    existing = await have(p);
    for (const n of names) {
      if (existing.some((l) => l.name === n)) ctx.exists();
      else await ctx.attempt(`label ${p}/${n}`, () => o.post(o.w("/labels"), { projectId: P[p], name: n }));
    }
  }
  // --- issue types
  const types = await ctx.list(o, o.w("/issue-types"));
  for (const [key, name] of [["incident", "Incident"], ["spike", "Spike"], ["design", "Design"]]) {
    if (types.some((t) => t.key === key)) ctx.exists();
    else await ctx.attempt(`type ${key}`, () => o.post(o.w("/issue-types"), { key, settings: { name, icon: key } }));
  }
  // --- fields, one per kind
  const opt = (names) => names.map((name) => ({ id: randomUUID(), name, active: true }));
  const fieldSpecs = [
    { name: "Story points", kind: "decimal", minimum: "0", maximum: "100" },
    { name: "Customer", kind: "short-text", maxLength: 120 },
    { name: "Acceptance notes", kind: "long-text", maxLength: 4000 },
    { name: "Affected users", kind: "integer", minimum: "0" },
    { name: "Regression", kind: "boolean" },
    { name: "Target date", kind: "date" },
    { name: "Deployed at", kind: "datetime" },
    { name: "Severity", kind: "single-select", options: opt(["S1 - Critical", "S2 - Major", "S3 - Minor", "S4 - Cosmetic"]) },
    { name: "Platforms", kind: "multi-select", options: opt(["Web", "iOS", "Android", "API", "Desktop"]) },
    { name: "QA owner", kind: "user" },
    { name: "Reviewers", kind: "multi-user" },
    { name: "Design link", kind: "url" },
    { name: "Legacy ticket", kind: "short-text", active: false },
  ];
  let fields = await ctx.list(o, o.w("/fields"));
  for (const f of fieldSpecs) {
    if (fields.some((x) => x.definition.name === f.name)) ctx.exists();
    else await ctx.attempt(`field ${f.name}`, () => o.post(o.w("/fields"), { active: true, ...f }));
  }
  fields = await ctx.list(o, o.w("/fields"));
  // --- bind active fields to every type of ATL and MKT (Incident stays off in MKT)
  const bindable = fields.filter((f) => f.definition.active);
  const wsTypes = await ctx.list(o, o.w("/issue-types"));
  for (const p of ["ATL", "MKT"]) {
    if (!P[p]) continue;
    const listed = await ctx.list(o, o.w(`/projects/${P[p]}/issue-types`));
    const pts = [...listed, ...wsTypes.filter((x) => !listed.some((l) => l.type.key === x.key)).map((x) => ({ type: x, active: false, fields: [] }))];
    for (const t of pts) {
      if (p === "MKT" && t.type.key === "incident") continue;
      const want = bindable.map((f) => ({ fieldId: f.id, required: false, ...(f.definition.name === "Story points" && t.type.key === "story" && { default: { decimal: "3" } }) }));
      if (t.active && t.fields.length >= want.length) { ctx.exists(); continue; }
      await ctx.attempt(`bind ${p}/${t.type.key}`, async () => o.put(o.w(`/projects/${P[p]}/issue-types/${t.type.key}`), { active: true, fields: want }, { "If-Match": await ctx.projectTag(p) }));
    }
  }
  // --- custom workflow with approvals and role rules
  const S = (id, name, category, color) => ({ id, name, category, color });
  const statuses = [S("backlog", "Backlog", "backlog", "#64748b"), S("triage", "Triage", "todo", "#a855f7"), S("todo", "Ready", "todo", "#475569"),
    S("active", "In progress", "active", "#2563eb"), S("in-review", "In review", "active", "#f59e0b"), S("qa", "QA", "active", "#0ea5e9"),
    S("done", "Done", "done", "#15803d"), S("canceled", "Canceled", "canceled", "#64748b"), S("wont-fix", "Won't fix", "canceled", "#9ca3af")];
  const T = (name, from, to, extra = {}) => ({ id: randomUUID(), name, from, to, ...extra });
  const transitions = [
    T("Triage", "backlog", "triage"), T("Accept", "triage", "todo"), T("Plan", "backlog", "todo"), T("Start work", "todo", "active"),
    T("Send to review", "active", "in-review"), T("Request changes", "in-review", "active"),
    T("Approve for QA", "in-review", "qa", { condition: { kind: "approvals", count: 1 } }),
    T("QA failed", "qa", "active"), T("Ship", "qa", "done", { condition: { kind: "no-open-blockers" } }),
    T("Reopen", "done", "todo"), T("Cancel", "todo", "canceled", { condition: { kind: "role", role: "manager" } }),
    T("Cancel from backlog", "backlog", "canceled"), T("Won't fix", "triage", "wont-fix"), T("Restore", "canceled", "backlog"), T("Restore", "wont-fix", "backlog"),
    T("Back to backlog", "todo", "backlog"),
  ];
  const flows = await ctx.list(o, o.w("/workflows"));
  let wf = flows.find((w) => w.name === "Engineering flow");
  if (wf) ctx.exists();
  else wf = await ctx.attempt("create workflow", () => o.post(o.w("/workflows"), { name: "Engineering flow", definition: { initialStatus: "backlog", statuses, transitions } }));
  if (wf && !(wf.latestVersion >= 1)) await ctx.attempt("publish workflow", async () => {
    const cur = await o.get(o.w(`/workflows/${wf.id}`));
    const tag = { "If-Match": `"${cur.revision}"` };
    const pv = await o.post(o.w(`/workflows/${wf.id}/preview`), { mappings: [] }, tag);
    return o.post(o.w(`/workflows/${wf.id}/publish`), { mappings: [], previewToken: pv.previewToken }, tag);
  });
  if (wf) { wf = await o.get(o.w(`/workflows/${wf.id}`)); ctx.state.workflow = wf.id; }
  if (flows.some((w) => w.name === "Content review (draft)")) ctx.exists();
  else await ctx.attempt("draft workflow", () => o.post(o.w("/workflows"), { name: "Content review (draft)", definition: {
    initialStatus: "idea", statuses: [S("idea", "Idea", "backlog", "#94a3b8"), S("drafting", "Drafting", "active", "#6366f1"), S("edit", "Editing", "active", "#ec4899"), S("published", "Published", "done", "#16a34a"), S("dropped", "Dropped", "canceled", "#6b7280")],
    transitions: [T("Start draft", "idea", "drafting"), T("Send to editor", "drafting", "edit"), T("Publish", "edit", "published", { condition: { kind: "approvals", count: 2 } }), T("Drop", "idea", "dropped")] } }));
  // --- bind Engineering flow to ATL bug/story/spike and MKT story
  for (const [p, type] of [["ATL", "bug"], ["ATL", "story"], ["MKT", "story"], ["ATL", "spike"]]) {
    if (!wf || !(wf.latestVersion >= 1) || !P[p]) break;
    const cur = (await ctx.list(o, o.w(`/projects/${P[p]}/issue-types`))).find((t) => t.type.key === type);
    if (!cur) { ctx.note(`type ${type} not in ${p}; workflow not bound`); continue; }
    if (cur.workflow?.workflowId === wf.id) { ctx.exists(); continue; }
    await ctx.attempt(`bind workflow ${p}/${type}`, async () => o.put(o.w(`/projects/${P[p]}/issue-types/${cur.type.id ?? type}/workflow`), { workflowId: wf.id, version: wf.latestVersion }, { "If-Match": await ctx.projectTag(p) }));
  }
  ctx.save();
  await ctx.refs();
}
