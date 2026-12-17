// Agents and AI: service identities with tokens and grants (one disabled), model providers with fake test keys,
// budgets at every scope, agent profiles, pipelines (published and draft), and 8 agent runs driven through the
// agent protocol into succeeded / failed / running / waiting-for-approval / ready / canceled / plan-approval states.
import { Client } from "../lib.mjs";
import { create } from "../issues.mjs";
import { plain } from "../docs.mjs";

export default async function agents(ctx) {
  const { o, P, state } = ctx;
  await o.reauth();
  const ATL = P.ATL, MKT = P.MKT, U = state.people;
  if (!ATL) { ctx.note("no ATL project"); return; }
  state.agents ??= {};
  const A = state.agents;
  // ---- service identities + tokens + grants
  const sis = await ctx.list(o, o.w("/service-identities"));
  for (const [key, name, description, projects] of [["coder", "Coding agent", "Implements well-scoped issues and opens pull requests.", [ATL, MKT]], ["releaser", "Release bot", "Ships approved changes to staging and production.", [ATL]], ["triager", "Triage bot", "Labels and routes new issues.", [ATL, MKT]], ["retired", "Old CI bot", "Disabled; kept for history.", []]]) {
    let si = sis.find((x) => x.name === name);
    if (si) ctx.exists();
    else si = await ctx.attempt(`service identity ${name}`, () => o.post(o.w("/service-identities"), { name, description }));
    if (!si) continue;
    if (A[key]?.id !== si.id) A[key] = { id: si.id };
    for (const pid of projects.filter(Boolean)) {
      const g = await ctx.list(o, o.w(`/projects/${pid}/grants`));
      if (g.some((x) => x.userId === si.id)) { ctx.exists(); continue; }
      await ctx.attempt(`grant ${key}`, async () => o.post(o.w(`/projects/${pid}/grants`), { userId: si.id, role: "contributor" }, { "If-Match": await ctx.projectTag(pid) }));
    }
    const toks = await ctx.list(o, o.w(`/service-identities/${si.id}/tokens`));
    if (key !== "retired") {
      if (A[key].secret) ctx.exists();
      else if (toks.some((x) => x.name === "adapter")) { ctx.exists(); ctx.note(`${name}: token secret not in this out dir; agent runs need it`); }
      else {
        const tk = await ctx.attempt(`token ${name}`, () => o.post(o.w(`/service-identities/${si.id}/tokens`), { name: toks.some((x) => x.name === "adapter") ? "adapter (rotated)" : "adapter", scopes: key === "triager" ? ["issues:read", "issues:write", "mcp"] : ["agent", "issues:read"], expiresAt: new Date(Date.now() + 180 * 864e5).toISOString() }));
        if (tk?.secret) A[key].secret = tk.secret;
      }
    }
    if (key === "coder") {
      if (toks.some((x) => x.name === "local dev (expired soon)")) ctx.exists();
      else await ctx.attempt("token local dev", () => o.post(o.w(`/service-identities/${si.id}/tokens`), { name: "local dev (expired soon)", scopes: ["issues:read"], expiresAt: new Date(Date.now() + 3 * 864e5).toISOString() }));
    }
    if (key === "retired" && si.active !== false) await ctx.attempt("disable service identity", async () => o.patch(o.w(`/service-identities/${si.id}`), { active: false }, { "If-Match": `"${si.version}"` }));
  }
  ctx.save();
  // ---- model / assist providers (obviously fake keys)
  const mps = await ctx.list(o, o.w("/model-providers"));
  for (const mp of [
    { name: "Claude (assist)", kind: "anthropic", baseUrl: "https://api.anthropic.com", model: "claude-sonnet-4-5", apiKey: "test-key-anthropic-0000-not-real", inputPriceMinor: 300, outputPriceMinor: 1500, currency: "USD", priceVersion: "2026-12", allowedFields: ["title", "description", "labels", "status", "comments"], enabled: true },
    { name: "OpenAI (agents)", kind: "openai", baseUrl: "https://api.openai.com/v1", model: "gpt-5", apiKey: "test-key-openai-0000-not-real", inputPriceMinor: 125, outputPriceMinor: 1000, currency: "USD", allowedFields: ["title", "description"], enabled: true },
    { name: "Gemini (disabled)", kind: "gemini", baseUrl: "https://generativelanguage.googleapis.com", model: "gemini-2.5-pro", apiKey: "test-key-gemini-0000-not-real", inputPriceMinor: 125, outputPriceMinor: 500, currency: "EUR", allowedFields: ["title"], enabled: false },
    { name: "Self-hosted Llama", kind: "openai_compatible", baseUrl: "https://llm.internal.example.test/v1", model: "llama-3.3-70b", apiKey: "test-key-selfhosted-0000", inputPriceMinor: 0, outputPriceMinor: 0, currency: "USD", allowedFields: ["title", "description", "labels"], enabled: true },
  ]) {
    if (mps.some((x) => x.name === mp.name)) ctx.exists();
    else await ctx.attempt(`provider ${mp.name}`, () => o.post(o.w("/model-providers"), mp));
  }
  // ---- budgets
  const bs = await ctx.list(o, o.w("/budgets"));
  for (const b of [
    { scope: "workspace", period: "monthly", limitMinor: 50000, limitTokens: 20000000, currency: "USD" },
    { scope: "project", scopeId: ATL, period: "monthly", limitMinor: 20000, currency: "USD" },
    { scope: "project", scopeId: MKT, period: "total", limitTokens: 2000000, currency: "USD" },
    { scope: "user", scopeId: U.ben, period: "monthly", limitMinor: 2500, currency: "USD" },
    { scope: "agent", scopeId: A.coder?.id, period: "monthly", limitMinor: 10000, limitTokens: 5000000, currency: "USD" },
  ]) {
    if (b.scope !== "workspace" && !b.scopeId) continue;
    if (bs.some((x) => x.scope === b.scope && (x.scopeId ?? null) === (b.scopeId ?? null) && x.period === b.period)) ctx.exists();
    else await ctx.attempt(`budget ${b.scope}`, () => o.post(o.w("/budgets"), b));
  }
  // ---- agent profiles
  const aps = await ctx.list(o, o.w("/agent-profiles"));
  for (const [key, body] of [["coder", { displayName: "Coder", avatarColor: "#7c3aed", capabilities: ["coding", "review"], harness: "claude-code", concurrency: 3, startApproval: false, mergePolicy: "manual", enabled: true }],
    ["releaser", { displayName: "Releaser", avatarColor: "#0891b2", capabilities: ["coding", "review", "deploy"], harness: "custom-runner", concurrency: 1, startApproval: true, mergePolicy: "auto", enabled: true }],
    ["triager", { displayName: "Triager", avatarColor: "#ea580c", capabilities: ["triage"], harness: "mcp", concurrency: 5, startApproval: false, mergePolicy: "manual", enabled: false }]]) {
    if (!A[key]) continue;
    let ap = aps.find((x) => x.serviceIdentityId === A[key].id);
    if (ap) ctx.exists();
    else ap = await ctx.attempt(`profile ${key}`, () => o.post(o.w("/agent-profiles"), { serviceIdentityId: A[key].id, ...body }));
    if (ap) A[key].profile = ap.id;
  }
  // ---- pipelines
  const stage = (id, name, capability, needs, extra = {}) => ({ id, name, capability, needs, timeoutSeconds: 1800, approval: false, retries: 1, inputs: [], outputs: [], workspace: "repository", plan: false, ...extra });
  const pls = await ctx.list(o, o.w(`/projects/${ATL}/pipelines`));
  async function pipeline(key, name, stages, publish = true) {
    let pl = pls.find((x) => x.name === name);
    if (pl) ctx.exists();
    else pl = await ctx.attempt(`pipeline ${name}`, () => o.post(o.w(`/projects/${ATL}/pipelines`), { name, draft: { schemaVersion: 1, stages } }));
    if (!pl) return;
    if (publish && !pl.publishedVersion) await ctx.once(`pl-pub-${pl.id}`, async () => o.post(o.w(`/projects/${ATL}/pipelines/${pl.id}/publish`), undefined, { "If-Match": `"${(await o.get(o.w(`/projects/${ATL}/pipelines/${pl.id}`))).version}"` }));
    A[`pl_${key}`] = pl.id;
  }
  await pipeline("fix", "Fix the issue", [stage("stage1", "Implement", "coding", [], { outputs: [{ name: "pr", type: "pull_request" }] })]);
  await pipeline("ship", "Review and ship", [stage("stage1", "Implement", "coding", [], { outputs: [{ name: "pr", type: "pull_request" }] }), stage("stage2", "Review", "review", ["stage1"], { workspace: "none" }), stage("stage3", "Ship to staging", "deploy", ["stage2"], { approval: true, workspace: "none" })]);
  await pipeline("plan", "Plan then act", [stage("plan", "Plan", "coding", [], { plan: true, workspace: "none" }), stage("act", "Act", "coding", ["plan"], { approval: true })]);
  await pipeline("draft", "Nightly refactor (draft)", [stage("s", "Refactor", "coding", [])], false);
  ctx.save();
  // ---- runs in several states, driven through the agent protocol with the service tokens
  if (!A.coder?.secret || !A.releaser?.secret || !A.coder?.profile || !A.releaser?.profile) { ctx.note("no agent token secrets or profiles in this out dir; agent runs skipped"); return; }
  const atl = await ctx.issues("ATL");
  const issues = [];
  for (const title of ["Search ignores accents in titles", "Add retry to webhook delivery", "Upgrade the Go toolchain to 1.26", "Flaky test in board drag and drop", "Deduplicate notification emails", "Document the public API rate limits", "Remove the legacy v1 importer", "Tune Postgres autovacuum for issues table"]) {
    const found = atl.find((x) => x.title === title);
    if (found) { ctx.exists(); issues.push(found.id); continue; }
    const r = await ctx.attempt(`agent issue ${title}`, () => create(o, { projectId: ATL, type: "task", title, priority: "medium", assigneeIds: [A.coder.id, U.ben].filter(Boolean), description: plain(`${title}. Picked for an agent run.`) }));
    issues.push(r?.id);
  }
  const agent = (key) => { const c = new Client(ctx.env, `agent-${key}`); c.bearer = A[key].secret; return c; };
  const queue = (i, profile, pl) => o.post(o.w(`/issues/${issues[i]}/agent-runs`), { agentProfileId: A[profile].profile, pipelineId: A[`pl_${pl}`], budgetEstimate: { minor: 200, tokens: 50000, currency: "USD" } });
  async function drive(profileKey, run, steps) {
    const c = agent(profileKey);
    const call = (p, b) => c.post(c.w(`/agent-runs/${run.id}/${p}`), b);
    const lease = await call("claim", {});
    const proof = { fence: lease.fence, leaseSecret: lease.leaseSecret };
    for (const [p, b] of steps) await call(p, { ...proof, ...b });
    return true;
  }
  const firstApproval = async (r) => r.approvals?.[0]?.id ?? (await o.get(o.w(`/agent-runs/${r.id}`))).approvals?.[0]?.id;
  const run = (flag, i, fn) => (issues[i] ? ctx.once(flag, async () => {
    const existing = (await o.get(o.w(`/issues/${issues[i]}/agent-runs`))).items ?? [];
    return existing.length ? "exists" : fn();
  }) : undefined);
  await run("run-succeeded", 0, async () => { const r = await queue(0, "coder", "fix"); await drive("coder", r, [["heartbeat", {}], ["events", { seq: 1, stageId: "stage1", stageState: "running", message: "Reading the search tokenizer" }],
    ["events", { seq: 2, stageId: "stage1", stageState: "succeeded", message: "Opened a pull request", artifacts: [{ kind: "log", url: "https://ci.example.test/build/901", label: "Build log" }], pullRequest: { url: "https://git.example.test/atlas/pull/431", number: 431 } }],
    ["usage", { usageId: "u1", inputTokens: 18200, outputTokens: 4100 }], ["complete", { outcome: "succeeded", outputs: { pr: "https://git.example.test/atlas/pull/431" } }]]); return r; });
  await run("run-failed", 1, async () => { const r = await queue(1, "coder", "fix"); await drive("coder", r, [["events", { seq: 1, stageId: "stage1", stageState: "running", message: "Running the test suite" }], ["events", { seq: 2, stageId: "stage1", stageState: "failed", message: "3 tests failed in webhook_test.go" }], ["usage", { usageId: "u1", inputTokens: 9000, outputTokens: 1200 }], ["complete", { outcome: "failed", error: "Tests failed after 2 retries" }]]); return r; });
  await run("run-running", 2, async () => { const r = await queue(2, "coder", "fix"); await drive("coder", r, [["heartbeat", {}], ["events", { seq: 1, stageId: "stage1", stageState: "running", message: "Bumping go.mod and fixing vet warnings" }], ["usage", { usageId: "u1", inputTokens: 4000, outputTokens: 800 }]]); return r; });
  await run("run-start-approval", 3, () => queue(3, "releaser", "ship"));
  await run("run-ready", 4, async () => { const r = await queue(4, "releaser", "ship"); await o.post(o.w(`/approvals/${await firstApproval(r)}/approve`), { comment: "Go ahead, low risk." }); return r; });
  await run("run-stage-approval", 5, async () => { const r = await queue(5, "releaser", "ship"); await o.post(o.w(`/approvals/${await firstApproval(r)}/approve`), { comment: "Approved" });
    await drive("releaser", r, [["events", { seq: 1, stageId: "stage1", stageState: "running" }], ["events", { seq: 2, stageId: "stage1", stageState: "succeeded", message: "PR ready", pullRequest: { url: "https://git.example.test/atlas/pull/440", number: 440 } }],
      ["events", { seq: 3, stageId: "stage2", stageState: "running", message: "Reviewing diff" }], ["approval-requests", { kind: "question", stageId: "stage2", summary: "Should the docs go to /api or /reference?", payload: { question: "Should the rate-limit docs live under /api or /reference?" } }]]); return r; });
  await run("run-canceled", 6, async () => { const r = await queue(6, "coder", "fix"); await o.post(o.w(`/agent-runs/${r.id}/cancel`), {}); return r; });
  await run("run-plan", 7, async () => { const r = await queue(7, "coder", "plan"); await drive("coder", r, [["events", { seq: 1, stageId: "plan", stageState: "running" }], ["events", { seq: 2, stageId: "plan", stageState: "succeeded" }],
    ["approval-requests", { kind: "plan", stageId: "act", summary: "Approve the autovacuum tuning plan", payload: { summary: "Lower autovacuum_vacuum_scale_factor on issues", steps: ["Measure bloat", "Apply ALTER TABLE settings", "Watch for a day"], grants: [{ tool: "mcp__schoty__update_issue", why: "post results" }, { tool: "Bash", why: "run psql" }] } }]]); return r; });
  ctx.save();
}
