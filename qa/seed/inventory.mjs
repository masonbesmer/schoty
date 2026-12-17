// Read-only counts of what an instance holds (used for the seed summary and to compare two instances).
// Standalone: node qa/seed/inventory.mjs --url http://localhost:<port> [--api ...] [--out ...] [--owner-email ... --owner-password-file ...]
import { pathToFileURL } from "node:url";
import { all } from "./lib.mjs";

export async function inventory(ctx) {
  const { o } = ctx;
  const rows = [];
  const count = async (name, fn) => { try { rows.push([name, await fn()]); } catch (e) { rows.push([name, `n/a (${e.status ?? e.message.slice(0, 40)})`]); } };
  const items = async (p) => (await o.get(o.w(p))).items ?? [];
  const paged = (p) => all(o, o.w(p));
  await ctx.refreshProjects();
  const P = ctx.P;
  await count("members (by role)", async () => { const m = await items("/members"); const by = {}; for (const x of m) by[x.role] = (by[x.role] ?? 0) + 1; return `${m.length} (${Object.entries(by).sort().map(([k, v]) => `${k} ${v}`).join(", ")})`; });
  await count("pending invites (workspace)", async () => (await items("/invites")).length);
  await count("projects (incl. archived)", async () => ctx.projects.map((p) => p.key).sort().join(" "));
  for (const k of ["ATL", "MKT", "START"]) if (P[k]) await count(`issues ${k}`, async () => (await paged(`/issues?projectId=${P[k]}&limit=100`)).length);
  await count("labels (workspace)", async () => (await paged("/labels")).length);
  for (const k of ["ATL", "MKT"]) if (P[k]) await count(`labels ${k} (incl. workspace)`, async () => (await paged(`/labels?projectId=${P[k]}`)).length);
  await count("custom fields", async () => (await items("/fields")).length);
  await count("issue types", async () => (await items("/issue-types")).length);
  await count("workflows", async () => (await items("/workflows")).length);
  for (const k of ["ATL", "MKT"]) if (P[k]) {
    await count(`milestones ${k}`, async () => (await items(`/projects/${P[k]}/milestones`)).length);
    await count(`templates ${k}`, async () => (await items(`/projects/${P[k]}/templates`)).length);
    await count(`recurrences ${k}`, async () => (await items(`/projects/${P[k]}/recurrences`)).length);
    await count(`automations ${k}`, async () => (await items(`/projects/${P[k]}/automations`)).length);
  }
  if (P.ATL) await count("publications ATL", async () => (await items(`/projects/${P.ATL}/publications`)).length);
  if (P.ATL) await count("pipelines ATL", async () => (await items(`/projects/${P.ATL}/pipelines`)).length);
  await count("views (owner sees)", async () => (await items("/views")).length);
  await count("dashboards", async () => (await items("/dashboards")).length);
  await count("service identities", async () => (await items("/service-identities")).length);
  await count("agent profiles", async () => (await items("/agent-profiles")).length);
  await count("model providers", async () => (await items("/model-providers")).length);
  await count("budgets", async () => (await items("/budgets")).length);
  await count("agent runs (by state)", async () => {
    const runs = await paged("/agent-runs?limit=100");
    const by = {}; for (const r of runs) by[r.state ?? r.status] = (by[r.state ?? r.status] ?? 0) + 1;
    return `${runs.length} (${Object.entries(by).sort().map(([k, v]) => `${k} ${v}`).join(", ")})`;
  });
  await count("approvals (pending for owner)", async () => (await items("/approvals")).length);
  await count("notifications owner (unread)", async () => { const n = await paged("/notifications?limit=100"); return `${n.length} (${n.filter((x) => !x.readAt && !x.read).length})`; });
  await count("owner API tokens", async () => (await items("/me/api-tokens")).length);
  await count("plugins", async () => (await items("/plugins")).length);
  await count("git connections", async () => (await items("/git/connections")).length);
  return rows;
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  const { parseArgs, bootstrap } = await import("./boot.mjs");
  const env = parseArgs(); env.setupToken = undefined;
  const ctx = await bootstrap(env);
  console.log(`version ${ctx.version}`);
  for (const [k, v] of await inventory(ctx)) console.log(`${k.padEnd(34)} ${v}`);
}
