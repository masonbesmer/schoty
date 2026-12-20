#!/usr/bin/env node
// Seed kit entry point: recreates a fully populated Schoty instance through the HTTP API.
//   node qa/seed/seed.mjs --url http://localhost:<port> [--setup-token <t>] [--out <dir>] [--only base,s1] [--skip s13]
//        [--owner-email <e> --owner-password-file <f>] [--workspace <name>] [--api <api base>]
// Exit codes: 0 seeded (individual steps may be recorded as unsupported/failed), 1 bootstrap failed, 2 usage.
import fs from "node:fs";
import path from "node:path";
import { parseArgs, bootstrap } from "./boot.mjs";
import { inventory } from "./inventory.mjs";

const SECTIONS = [
  ["base", "base dataset (ATL 96, MKT 12 issues)"],
  ["s1", "people, roles, grants, invites", "s1-people"],
  ["s2", "labels, types, fields, workflows", "s2-config"],
  ["s3", "milestones", "s3-milestones"],
  ["s4", "enrich base issues", "s4-enrich"],
  ["s5", "showcase issues", "s5-showcase"],
  ["s6", "templates, recurrences, automations, MKT, trash, archive", "s6-project"],
  ["s7", "views, dashboards, public board", "s7-views"],
  ["s8", "agents, AI providers, budgets, pipelines, runs", "s8-agents"],
  ["s9", "personal settings, tokens, plugins, Git, backups", "s9-personal"],
  ["s10", "releases", "s10-release"],
  ["s11", "daily recurrence", "s11-daily"],
  ["s12", "epic children", "s12-epics"],
  ["s13", "big attachment", "s13-bigfile"],
];

const env = parseArgs();
const started = Date.now();
let ctx;
try {
  ctx = await bootstrap(env);
} catch (e) {
  console.error(`bootstrap failed: ${e.message}`);
  process.exit(1);
}
console.log(`Schoty ${ctx.version} at ${env.url} (API ${env.api}), workspace ${ctx.ws}, out ${env.out}`);
const wanted = SECTIONS.filter(([id]) => (!env.only || env.only.includes(id)) && !env.skip.includes(id));
for (const [id, title, file = id] of wanted) {
  console.log(`\n== ${id}: ${title}`);
  ctx.begin(id);
  const t0 = Date.now();
  try {
    const mod = await import(`./sections/${file}.mjs`);
    await mod.default(ctx);
  } catch (e) {
    // A step outside ctx.attempt threw: the rest of this section is skipped, the next section still runs.
    ctx.record(`section ${id} aborted`, e);
  }
  ctx.s.seconds = Math.round((Date.now() - t0) / 1000);
  ctx.save();
}

const inv = await inventory(ctx).catch((e) => [["inventory", `failed: ${e.message}`]]);
const pad = (s, n) => String(s).padEnd(n);
const lines = [
  `# Seed summary`, ``,
  `- Instance: ${env.url} (API ${env.api}), Schoty version ${ctx.version}`,
  `- Run: ${new Date(started).toISOString()}, ${Math.round((Date.now() - started) / 1000)} s`,
  `- Out dir: ${env.out}`, ``,
  `| section | created | applied | skipped (exists) | skipped (unsupported) | failed | s | notes |`,
  `|---|---:|---:|---:|---:|---:|---:|---|`,
  ...wanted.map(([id]) => { const s = ctx.stats[id] ?? {}; return `| ${id} | ${s.created ?? 0} | ${s.applied ?? 0} | ${s.existing ?? 0} | ${s.unsupported ?? 0} | ${s.failed ?? 0} | ${s.seconds ?? 0} | ${(s.notes ?? []).join("; ").replace(/\|/g, "/")} |`; }),
  ``, `## Inventory after the run`, ``, `| what | count |`, `|---|---|`,
  ...inv.map(([k, v]) => `| ${k} | ${v} |`),
  ``, `Failures and unsupported steps: ${path.join(env.out, "failures.log")} (this run: ${ctx.failures.length}).`,
  `Accounts: ${path.join(env.out, "accounts.txt")}`, ``,
];
fs.writeFileSync(path.join(env.out, "summary.md"), lines.join("\n"));
console.log(`\n${pad("section", 8)}${pad("created", 9)}${pad("applied", 9)}${pad("exists", 8)}${pad("unsupp", 8)}${pad("failed", 8)}`);
for (const [id] of wanted) { const s = ctx.stats[id] ?? {}; console.log(`${pad(id, 8)}${pad(s.created ?? 0, 9)}${pad(s.applied ?? 0, 9)}${pad(s.existing ?? 0, 8)}${pad(s.unsupported ?? 0, 8)}${pad(s.failed ?? 0, 8)}`); }
console.log(`\nversion ${ctx.version}; ${Math.round((Date.now() - started) / 1000)} s; summary: ${path.join(env.out, "summary.md")}`);
