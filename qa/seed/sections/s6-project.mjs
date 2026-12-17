// Project features: templates, recurrences (with catch-up history, one paused), automations (published, enabled,
// draft, disabled) and issues that fire them, MKT showcase issues, trashed issues, an archived LEGACY project.
import { day } from "../lib.mjs";
import { doc, p, h, ul, tasks, plain, mention } from "../docs.mjs";
import { create, transitionTo, comment } from "../issues.mjs";

export default async function project(ctx) {
  const { o, P, state } = ctx;
  await o.reauth();
  const U = state.people, F = state.fields, OWNER = o.me.id, ON = o.me.displayName;
  const ATL = P.ATL, MKT = P.MKT;
  if (!ATL || !MKT) { ctx.note("ATL or MKT missing"); return; }
  const LA = state.labels.ATL ?? {}, LM = state.labels.MKT ?? {}, MS = state.milestones;
  const ids = (...xs) => xs.filter(Boolean);
  const fv = (name, value) => (F[name] ? [{ fieldId: F[name].id, value }] : []);
  // ---------- templates
  const tplBase = (pid) => o.w(`/projects/${pid}/templates`);
  const tpls = { ATL: await ctx.list(o, tplBase(ATL)), MKT: await ctx.list(o, tplBase(MKT)) };
  const mkTpl = async (proj, body) => {
    const f = tpls[proj].find((x) => x.name === body.name);
    if (f) { ctx.exists(); return f; }
    return ctx.attempt(`template ${body.name}`, () => o.post(tplBase(P[proj]), { ...body, assigneeIds: ids(...body.assigneeIds), labelIds: ids(...body.labelIds) }));
  };
  const bugTpl = await mkTpl("ATL", { name: "Bug report", type: "bug", title: "Bug: ", priority: "high", labelIds: [LA["customer-reported"]], assigneeIds: [U.hana],
    customFields: [...fv("Severity", { ids: ids(F["Severity"]?.options[1]) }), ...fv("Regression", { boolean: false })],
    description: doc(h(3, "What happened"), p("Describe the problem."), h(3, "Steps to reproduce"), ul("Step one", "Step two"), h(3, "Triage"), tasks(["Reproduced", false], ["Severity set", false], ["Owner assigned", false])), dueOffsetDays: 7 });
  const opsTpl = await mkTpl("ATL", { name: "Weekly ops review", type: "task", title: "Weekly ops review", priority: "medium", assigneeIds: [OWNER, U.hana], labelIds: [LA["infra"]],
    description: doc(p("Review on-call notes, error budgets and open incidents."), tasks(["Check error budget", false], ["Review incidents", false], ["Update runbooks", false])), startOffsetDays: 0, dueOffsetDays: 2 });
  const depTpl = await mkTpl("ATL", { name: "Dependency upgrade", type: "task", title: "Monthly dependency upgrades", priority: "low", assigneeIds: [U.dmitri], labelIds: [LA["tech-debt"]], description: plain("Run the upgrade script and fix breakages."), dueOffsetDays: 5 });
  const blogTpl = await mkTpl("MKT", { name: "Blog post", type: "task", title: "Blog: ", priority: "medium", assigneeIds: [U.carla], labelIds: [LM["copy"], LM["seo"]], description: doc(h(3, "Outline"), ul("Hook", "Problem", "Solution", "Call to action"), tasks(["Draft", false], ["Edit", false], ["SEO check", false], ["Publish", false])), dueOffsetDays: 10 });
  const nlTpl = await mkTpl("MKT", { name: "Newsletter", type: "task", title: "Monthly newsletter", priority: "medium", assigneeIds: [U.gus], labelIds: [LM["copy"]], description: plain("Collect product updates and customer stories."), dueOffsetDays: 3 });
  let atlIssues = await ctx.issues("ATL");
  const fromTplTitle = "Bug: export button does nothing in Safari";
  if (atlIssues.some((x) => x.title === fromTplTitle)) ctx.exists();
  else if (bugTpl) await ctx.attempt("issue from template", () => create(o, { projectId: ATL, templateId: bugTpl.id, title: fromTplTitle }));
  // ---------- recurrences (with history via catch-up)
  const recBase = (pid) => o.w(`/projects/${pid}/recurrences`);
  const recs = { ATL: await ctx.list(o, recBase(ATL)), MKT: await ctx.list(o, recBase(MKT)) };
  async function rec(proj, tpl, body, catchUp, pause) {
    if (!tpl) return;
    let r = recs[proj].find((x) => x.templateId === tpl.id);
    if (r) ctx.exists();
    else r = await ctx.attempt(`recurrence ${tpl.name}`, () => o.post(recBase(P[proj]), { templateId: tpl.id, ...body }));
    if (!r) return;
    const url = `${recBase(P[proj])}/${r.id}`;
    if (catchUp) await ctx.once(`catchup-${r.id}`, async () => {
      const res = await o.req("POST", `${url}/catch-up`, { limit: catchUp }, { "If-Match": `"${(await o.get(url)).version}"` });
      if (res.status === 409) return "exists"; // the server already made the past occurrences
      if (!res.ok) { const e = new Error(`POST ${url}/catch-up -> ${res.status} ${JSON.stringify(res.json).slice(0, 300)}`); e.status = res.status; throw e; }
      return true;
    });
    if (pause && r.state !== "paused") await ctx.once(`pause-${r.id}`, async () => o.put(`${url}/state`, { state: "paused" }, { "If-Match": `"${(await o.get(url)).version}"` }));
  }
  await rec("ATL", opsTpl, { frequency: "weekly", interval: 1, byDay: ["MO"], startDate: day(-35), time: "09:00", timeZone: "Europe/Berlin" }, 5);
  await rec("ATL", depTpl, { frequency: "monthly", interval: 1, byMonthDay: [1], startDate: day(-100), time: "10:30", timeZone: "America/New_York" }, 3, true);
  await rec("MKT", nlTpl, { frequency: "monthly", interval: 1, byMonthDay: [15], startDate: day(-70), time: "08:00", timeZone: "UTC" }, 2);
  await rec("MKT", blogTpl, { frequency: "weekly", interval: 2, byDay: ["TU", "TH"], startDate: day(-20), time: "14:00", timeZone: "Europe/London" }, 2);
  // ---------- automations
  const autoBase = (pid) => o.w(`/projects/${pid}/automations`);
  const autos = { ATL: await ctx.list(o, autoBase(ATL)), MKT: await ctx.list(o, autoBase(MKT)) };
  async function auto(proj, name, draft, { publish = true, enable = true } = {}) {
    let a = autos[proj].find((x) => x.name === name);
    if (a) ctx.exists();
    else a = await ctx.attempt(`automation ${name}`, () => o.post(autoBase(P[proj]), { name, draft }));
    if (!a) return;
    const url = `${autoBase(P[proj])}/${a.id}`;
    if (publish && !a.publishedVersion) await ctx.once(`pub-${a.id}`, async () => o.post(`${url}/publish`, undefined, { "If-Match": `"${(await o.get(url)).version}"` }));
    if (publish && enable && !a.enabled) await ctx.once(`en-${a.id}`, async () => o.post(`${url}/state`, { enabled: true }, { "If-Match": `"${(await o.get(url)).version}"` }));
  }
  await auto("ATL", "Triage urgent bugs", { schemaVersion: 1, trigger: { type: "issue.created" }, nodes: [
    { id: "is-urgent", type: "condition", label: "Urgent bug?", condition: { all: [{ field: "priority", op: "in", values: ["urgent"] }, { field: "type", op: "in", values: ["bug"] }] } },
    { id: "label", type: "action", label: "Label and assign on-call", action: { type: "issue.update", addLabelIds: ids(LA["customer-reported"]), addAssigneeIds: ids(U.hana), dueInDays: 1 } },
    { id: "notify", type: "action", label: "Notify the team", action: { type: "notify", recipients: ["assignees", "creator"], userIds: [OWNER], text: "An urgent bug was filed." } },
    { id: "comment", type: "action", label: "Explain", action: { type: "issue.comment", text: "Auto-triaged: urgent bug, on-call assigned and due tomorrow." } }],
    edges: [{ from: "trigger", to: "is-urgent" }, { from: "is-urgent", to: "label", when: "true" }, { from: "label", to: "notify" }, { from: "notify", to: "comment" }] });
  await auto("ATL", "Post transitions to chat webhook", { schemaVersion: 1, trigger: { type: "issue.transitioned" }, nodes: [
    { id: "wait", type: "delay", label: "Wait a minute", delaySeconds: 60 },
    { id: "hook", type: "action", label: "Send to chat", action: { type: "webhook", url: "https://hooks.example.invalid/atlas/transitions" } }], edges: [{ from: "trigger", to: "wait" }, { from: "wait", to: "hook" }] });
  if (opsTpl) await auto("ATL", "Weekly stale-issue sweep", { schemaVersion: 1, trigger: { type: "schedule", schedule: { frequency: "weekly", interval: 1, byDay: ["FR"], startDate: day(-10), time: "16:00", timeZone: "Europe/Berlin" } }, nodes: [
    { id: "create", type: "action", label: "Create review issue", action: { type: "issue.create", templateId: opsTpl.id } }], edges: [{ from: "trigger", to: "create" }] });
  if (bugTpl) await auto("ATL", "Inbound alert webhook (draft)", { schemaVersion: 1, trigger: { type: "webhook" }, nodes: [
    { id: "mk", type: "action", label: "Open incident", action: { type: "issue.create", templateId: bugTpl.id } }], edges: [{ from: "trigger", to: "mk" }] }, { publish: false });
  await auto("ATL", "Close done children (disabled)", { schemaVersion: 1, trigger: { type: "issue.updated" }, nodes: [
    { id: "c", type: "condition", condition: { field: "statusCategory", op: "in", values: ["done"] } }, { id: "n", type: "action", action: { type: "notify", recipients: ["creator"], text: "Done." } }], edges: [{ from: "trigger", to: "c" }, { from: "c", to: "n", when: "true" }] }, { enable: false });
  await auto("MKT", "Auto-label SEO tasks", { schemaVersion: 1, trigger: { type: "issue.created" }, nodes: [
    { id: "c", type: "condition", condition: { field: "title", op: "contains", values: ["SEO"] } }, { id: "a", type: "action", action: { type: "issue.update", addLabelIds: ids(LM["seo"]), priority: "medium" } }], edges: [{ from: "trigger", to: "c" }, { from: "c", to: "a", when: "true" }] });
  // fire automations with matching issues
  const PP = await ctx.persons(["ben", "carla"]);
  let mktIssues = await ctx.issues("MKT");
  const fire = [["ATL", PP.ben, { type: "bug", title: "Signup form crashes on iOS 18 Safari", priority: "urgent", assigneeIds: ids(U.ben) }], ["MKT", PP.carla, { type: "task", title: "SEO audit of the pricing page", assigneeIds: ids(U.carla) }]];
  for (const [proj, c, body] of fire) {
    if ((proj === "ATL" ? atlIssues : mktIssues).some((x) => x.title === body.title)) { ctx.exists(); continue; }
    await ctx.attempt(`fire automation ${proj}`, () => create(c ?? o, { projectId: P[proj], ...body }));
  }
  // ---------- MKT showcase issues
  const mk = [
    ["Launch the holiday landing page", "story", "urgent", [U.carla, OWNER], [LM["landing-page"], LM["brand"]], "MKT:Holiday promo", day(-2), day(5)],
    ["Write case study with Globex", "task", "high", [U.gus], [LM["copy"]], "MKT:Holiday promo", day(1), day(12)],
    ["Fix broken hreflang tags", "bug", "high", [U.ben], [LM["seo"]], "MKT:Site relaunch", day(-12), day(-3)],
    ["Hero illustration for pricing page", "design", "medium", [U.ava, U.carla], [LM["brand"]], "MKT:Site relaunch", day(-6), day(0)],
    ["Set up conversion tracking for trials", "task", "medium", [OWNER], [LM["analytics"]], undefined, day(0), day(7)],
    ["Plan Q1 webinar series", "epic", "low", [U.carla], [LM["copy"]], undefined, day(5), day(60)],
  ];
  for (const [i, [title, type, priority, assigneeIds, labelIds, ms, startDate, dueDate]] of mk.entries()) {
    if (mktIssues.some((x) => x.title === title)) { ctx.exists(); continue; }
    const c = i % 2 ? PP.carla ?? o : o;
    const is = await ctx.attempt(`mkt ${title}`, () => create(c, { projectId: MKT, type, title, priority, assigneeIds: ids(...assigneeIds), labelIds: ids(...labelIds), ...(ms && MS[ms] && { milestoneId: MS[ms] }), startDate, dueDate,
      customFields: [...fv("Story points", { decimal: String([3, 5, 2, 8, 1, 13][i]) }), ...fv("Platforms", { ids: ids(F["Platforms"]?.options[0]) }), ...fv("Design link", { text: `https://www.figma.com/file/mkt-${i}` })],
      description: doc(p(title + ". ", mention(OWNER, ON), " owns the final sign-off."), tasks(["Brief", true], ["Draft", i % 2 === 0], ["Review", false])) }));
    if (!is) continue;
    if (i < 4) await ctx.attempt(`mkt flow ${i}`, () => transitionTo(c, is.id, [["todo", "active"], ["todo"], ["todo", "active", "done"], ["todo", "active", "in-review"]][i]));
    if (PP.carla) await ctx.attempt(`mkt comment ${i}`, () => comment(PP.carla, is.id, doc(p("Copy draft is in the shared folder. ", mention(OWNER, ON), " can you review?"))));
  }
  // ---------- trash a few base issues (restorable from the trash)
  atlIssues = await ctx.issues("ATL"); mktIssues = await ctx.issues("MKT");
  for (const [list, numbers] of [[atlIssues, [95, 96, 97]], [mktIssues, [7]]]) for (const n of numbers) {
    const is = list.find((x) => x.number === n && x.type !== "epic");
    if (!is) { ctx.exists(); continue; }
    await ctx.once(`trash-${is.key}`, () => o.del(o.w(`/issues/${is.id}`), { "If-Match": `"${is.version}"` }));
  }
  // ---------- archived project
  let leg = ctx.projects.find((x) => x.key === "LEGACY");
  if (leg) ctx.exists();
  else leg = await ctx.attempt("legacy project", () => o.post(o.w("/projects"), { name: "Legacy Intranet", key: "LEGACY", slug: "legacy-intranet" }));
  if (leg) {
    await ctx.once("legacy-issues", async () => {
      const have = (await o.req("GET", o.w(`/issues?projectId=${leg.id}&limit=100`))).json?.items ?? [];
      let made = 0;
      for (const title of ["Migrate wiki pages to Notion", "Decommission the old VPN", "Export HR forms archive"]) if (!have.some((x) => x.title === title) && !leg.archivedAt) { await create(o, { projectId: leg.id, title, priority: "low" }); made++; }
      return made ? true : "exists";
    });
    if (!leg.archivedAt) await ctx.once("legacy-archive", async () => o.post(o.w(`/projects/${leg.id}/archive`), undefined, { "If-Match": await ctx.projectTag(leg.id) }));
    await ctx.refreshProjects();
  }
  ctx.save();
}
