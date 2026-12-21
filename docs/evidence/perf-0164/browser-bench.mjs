// Browser page-load benchmark used for ADR 0164 (docs/evidence/perf-0164/README.md). Needs playwright-core and Chrome;
// edit W (workspace) and P (project) for your instance. Usage: node browser-bench.mjs <label> [runs] > out.json
import { chromium } from "playwright-core";
const base = "http://localhost:18099", W = "01a296b2-8bac-73ec-af25-8ecbf7098cf5", P = "01a296b2-8c91-7ffa-b41d-78849451c5a3";
const label = process.argv[2], runs = Number(process.argv[3] ?? 5);
const pages = {
  home: { path: `/?workspace=${W}`, ready: () => !!document.querySelector(".workspace-main h1, .workspace-main h2") && ![...document.querySelectorAll('[role="status"]')].some((e) => /^Loading/.test(e.textContent ?? "")) && document.querySelectorAll(".workspace-main a").length > 3 },
  board: { path: `/?workspace=${W}&project=${P}`, ready: () => { const counts = [...document.querySelectorAll(".board .column-head .count")]; return counts.length > 0 && counts.every((c) => c.textContent !== "…") && document.querySelectorAll(".board .card").length > 0; } },
  issues: { path: `/?workspace=${W}&project=${P}&tab=issues`, ready: () => document.querySelectorAll(".issue-row").length > 10 && ![...document.querySelectorAll('[role="status"]')].some((e) => /^Loading/.test(e.textContent ?? "")) },
};
const profiles = { lan: null, remote: { offline: false, latency: 40, downloadThroughput: 10e6 / 8, uploadThroughput: 5e6 / 8 } };
const browser = await chromium.launch({ executablePath: "/usr/bin/google-chrome" });
const out = {};
for (const [pname, cond] of Object.entries(profiles)) for (const [name, pg] of Object.entries(pages)) {
  const times = [], reqs = [], bytes = [];
  for (let i = 0; i < runs; i++) {
    const ctx = await browser.newContext();
    const page = await ctx.newPage();
    await page.request.post(base + "/api/v2/auth/login", { headers: { origin: base }, data: { email: "owner@example.test", password: "owner keyboard fixture only" } });
    const cdp = await ctx.newCDPSession(page);
    await cdp.send("Network.enable");
    if (cond) await cdp.send("Network.emulateNetworkConditions", cond);
    let n = 0, b = 0;
    cdp.on("Network.loadingFinished", (e) => { n++; b += e.encodedDataLength; });
    const t0 = Date.now();
    await page.goto(base + pg.path);
    await page.waitForFunction(pg.ready, null, { timeout: 120000, polling: 20 });
    times.push(Date.now() - t0);
    await page.waitForTimeout(1500); // let trailing requests (refetches) finish before counting
    reqs.push(n); bytes.push(b);
    await ctx.close();
  }
  const med = (a) => [...a].sort((x, y) => x - y)[Math.floor(a.length / 2)];
  out[`${pname} ${name}`] = { ms: med(times), all: times, requests: med(reqs), kB: Math.round(med(bytes) / 1024) };
  console.error(label, pname, name, JSON.stringify(out[`${pname} ${name}`]));
}
await browser.close();
console.log(JSON.stringify({ label, results: out }, null, 1));
