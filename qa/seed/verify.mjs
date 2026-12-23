#!/usr/bin/env node
// Signs in as the owner in headless Chromium, visits the key pages and reports any that render an empty state.
//   node qa/seed/verify.mjs --url http://localhost:<port> [--out <dir>] [--owner-email <e> --owner-password-file <f>] [--workspace <name>]
// Writes <out>/verify.md and screenshots to <out>/shots/. Exit 0 when every page has content, 3 when some look empty,
// 1 when sign-in fails. Playwright is resolved from apps/web/node_modules (verification only; seeding needs none).
import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
import { parseArgs, KIT } from "./boot.mjs";

const env = parseArgs();
const require = createRequire(path.join(KIT, "../../apps/web/package.json"));
const { chromium } = require("@playwright/test");
const base = env.url;
const shots = path.join(env.out, "shots");
fs.mkdirSync(shots, { recursive: true });

const browser = await chromium.launch();
const ctx = await browser.newContext({ viewport: { width: 1440, height: 1000 } });
const page = await ctx.newPage();
try {
  await page.goto(base + "/login");
  await page.getByLabel("Email", { exact: true }).fill(env.owner.email);
  await page.getByLabel("Password", { exact: true }).fill(env.owner.password);
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  await page.waitForURL((u) => u.pathname !== "/login", { timeout: 20000 });
} catch (e) {
  console.error(`sign-in failed: ${e.message.split("\n")[0]}`);
  await browser.close(); process.exit(1);
}
// Ids come from the API with the browser's own session (same origin).
const api = async (p) => { const r = await page.request.get(`${base}/api/v4${p}`); return r.ok() ? r.json() : {}; };
const pages = async (p) => { const items = []; let cursor; do { const r = await api(p + (cursor ? `&cursor=${encodeURIComponent(cursor)}` : "")); items.push(...(r.items ?? [])); cursor = r.nextCursor; } while (cursor); return items; };
const wss = (await api("/workspaces")).items ?? [];
const ws = (env.workspace ? wss.find((w) => w.name === env.workspace || w.slug === env.workspace) : wss.find((w) => w.slug === "workspace")) ?? wss[0];
if (!ws) { console.error("no workspace"); await browser.close(); process.exit(1); }
const W = (p) => `/workspaces/${ws.id}${p}`;
const projects = (await api(W("/projects?includeArchived=true"))).items ?? [];
const ATL = projects.find((p) => p.key === "ATL")?.id, MKT = projects.find((p) => p.key === "MKT")?.id;
const atl = ATL ? await pages(W(`/issues?projectId=${ATL}&limit=100`)) : [];
const flag = atl.find((x) => x.title === "Checkout returns 500 when a coupon is applied");
const epic = atl.find((x) => x.title === "Checkout reliability");
const views = (await api(W("/views"))).items ?? [];
const view = (name) => views.find((v) => v.name === name)?.id;
const dash = ((await api(W("/dashboards"))).items ?? []).find((d) => d.name === "Engineering overview")?.id;
const pubs = ATL ? (await api(W(`/projects/${ATL}/publications`))).items ?? [] : [];
const pub = pubs.find((x) => x.name === "Atlas public roadmap");
const q = (s) => `${base}/?workspace=${ws.id}&${s}`;
const list = {
  board: ATL && q(`project=${ATL}`), issues: ATL && q(`project=${ATL}&tab=issues`), "issue (every field)": flag && q(`project=${ATL}&tab=issues&issue=${flag.key}`),
  epics: ATL && q(`project=${ATL}&tab=epics`), epic: epic && q(`project=${ATL}&tab=epics&item=${epic.id}`),
  milestones: ATL && q(`project=${ATL}&tab=milestones`), "MKT milestones": MKT && q(`project=${MKT}&tab=milestones`), trash: ATL && q(`project=${ATL}&tab=issues&trash=1`), "MKT board": MKT && q(`project=${MKT}`),
  "home (My work)": q("page=home"), "my issues": q("page=my-issues"), "all issues": q("page=issues"), labels: q("page=labels"), inbox: q("page=inbox"), approvals: q("page=approvals"), agents: q("page=agents"),
  dashboards: q("page=dashboards"), dashboard: dash && q(`page=dashboards&item=${dash}`),
  "view sprint board": view("Atlas sprint board") && q(`view=${view("Atlas sprint board")}`), "view urgent": view("Urgent and high bugs") && q(`view=${view("Urgent and high bugs")}`),
  "view severity": view("Severity by field") && q(`view=${view("Severity by field")}`), calendar: view("Roadmap (dates)") && q(`view=${view("Roadmap (dates)")}&as=calendar`),
  timeline: view("Roadmap (dates)") && q(`view=${view("Roadmap (dates)")}&as=timeline`), "personal board": view("My personal board") && q(`view=${view("My personal board")}`),
  ...Object.fromEntries(["projects", "workspace", "members", "audit", "fields", "workflows", "github", "plugins", "service-identities", "ai-providers", "budgets", "agent-profiles", "data", "backups", "notifications"].map((s) => [`settings ${s}`, q(`settings=${s}`)])),
  "project settings": ATL && q(`settings=projects&item=${ATL}`), account: `${base}/account`, admin: `${base}/admin`,
  "public board": pub && `${base}/p/s/${pub.slug ?? "atlas-roadmap"}`,
};
const empty = /\b(No [a-z ]+ yet|Nothing (waits|here|to show)|No issues|No results|is empty|No plugins installed|No connections|No runs)\b[^.\n]*\.?/gi;
const rows = []; let flagged = 0;
for (const [name, url] of Object.entries(list)) {
  if (!url) { rows.push([name, "-", "MISSING (object not found via API)"]); flagged++; continue; }
  try {
    await page.goto(url); await page.waitForLoadState("networkidle", { timeout: 15000 }).catch(() => {}); await page.waitForTimeout(700);
    const main = page.locator("#main-content, main").first();
    const text = (await main.count()) ? await main.innerText() : await page.locator("body").innerText();
    const hits = [...new Set(text.match(empty) ?? [])];
    await page.screenshot({ path: path.join(shots, `${name.replace(/\W+/g, "-")}.png`) });
    if (hits.length || text.length < 80) flagged++;
    rows.push([name, text.length, hits.length ? `EMPTY? ${hits.join(" | ")}` : text.length < 80 ? "EMPTY? (almost no text)" : "ok"]);
  } catch (e) { flagged++; rows.push([name, "-", `ERROR ${e.message.split("\n")[0].slice(0, 120)}`]); }
  const [n, c, s] = rows.at(-1); console.log(`${String(n).padEnd(28)} ${String(c).padStart(6)}  ${s}`);
}
await browser.close();
fs.writeFileSync(path.join(env.out, "verify.md"), [`# Page check ${new Date().toISOString()} ${base}`, "", "| page | chars | result |", "|---|---:|---|", ...rows.map((r) => `| ${r.join(" | ")} |`), "", `${flagged} of ${rows.length} pages flagged. Screenshots: ${shots}`, ""].join("\n"));
console.log(`\n${flagged} of ${rows.length} pages flagged; ${path.join(env.out, "verify.md")}`);
process.exit(flagged ? 3 : 0);
