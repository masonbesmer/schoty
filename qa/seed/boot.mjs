// Argument parsing and bootstrap (reach the instance, first-run setup, sign in, find the workspace and projects).
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { Client, Context, OWNER, all, etag } from "./lib.mjs";

export const KIT = path.dirname(fileURLToPath(import.meta.url));
export const WORKSPACE = { slug: "workspace", name: "Workspace" };

export function parseArgs(argv = process.argv.slice(2)) {
  const a = {};
  for (let i = 0; i < argv.length; i++) {
    const k = argv[i];
    if (!k.startsWith("--")) continue;
    const [name, inline] = k.slice(2).split("=", 2);
    a[name] = inline ?? (argv[i + 1] && !argv[i + 1].startsWith("--") ? argv[++i] : true);
  }
  if (!a.url || a.url === true) { console.error("usage: node qa/seed/seed.mjs --url http://localhost:<port> [--setup-token <t>] [--out <dir>] [--only s1,s5] [--skip s13] [--api <api base>] [--owner-email <e> --owner-password-file <f>] [--workspace <name>]"); process.exit(2); }
  const url = new URL(a.url);
  const origin = url.origin;
  // The API is reached on 127.0.0.1 when the URL says localhost (Docker publishes on IPv4); Origin stays the public URL.
  const api = (a.api && a.api !== true ? a.api : origin.replace("//localhost", "//127.0.0.1")).replace(/\/+$/, "").replace(/(\/api\/v2)?$/, "/api/v2");
  const out = path.resolve(a.out && a.out !== true ? a.out : path.join(KIT, "out", `${url.hostname}-${url.port || (url.protocol === "https:" ? 443 : 80)}`));
  fs.mkdirSync(out, { recursive: true });
  const list = (v) => (v && v !== true ? String(v).split(",").map((s) => s.trim()).filter(Boolean) : undefined);
  const str = (v) => (v && v !== true ? String(v) : undefined);
  const owner = { ...OWNER, custom: false };
  if (str(a["owner-email"])) { owner.email = str(a["owner-email"]); owner.custom = owner.email !== OWNER.email; }
  if (str(a["owner-password-file"])) {
    // Read once; never printed, logged or written to the out dir.
    owner.password = fs.readFileSync(str(a["owner-password-file"]), "utf8").replace(/\r?\n$/, "");
    owner.passwordFromFile = true; owner.custom = true;
  }
  return { url: origin, origin, api, out, owner, workspace: str(a.workspace), setupToken: str(a["setup-token"]), only: list(a.only), skip: list(a.skip) ?? [] };
}

/** Throws (fatal) only when the instance cannot be reached or the owner cannot sign in. */
export async function bootstrap(env) {
  const ctx = new Context(env);
  const anon = new Client(env, "anon");
  const health = await anon.req("GET", "/health").catch((e) => ({ ok: false, json: e.message }));
  if (!health.ok) throw new Error(`cannot reach ${env.api}/health: ${health.status ?? ""} ${JSON.stringify(health.json)}`);
  ctx.version = health.json?.version ?? "unknown";
  const o = new Client(env, "owner");
  if (env.setupToken) {
    const r = await anon.req("POST", "/setup", { setupToken: env.setupToken, email: env.owner.email, displayName: env.owner.name, password: env.owner.password });
    console.log(r.ok ? `first-run setup done: ${env.owner.email}` : `setup not performed (${r.status} ${r.json?.code ?? ""}); signing in`);
  }
  try { await o.login(env.owner.email, env.owner.password); }
  catch (e) { throw new Error(`cannot sign in as ${env.owner.email}: HTTP ${e.status ?? "?"} ${e.body?.code ?? ""}`); }
  await o.reauth();
  ctx.o = o;
  // Workspace: the one named Workspace (what SCHOTY_SEED_STARTER makes), else create it.
  const wss = (await o.get("/workspaces")).items ?? [];
  let ws = env.workspace
    ? wss.find((w) => w.name === env.workspace || w.slug === env.workspace)
    : wss.find((w) => w.slug === WORKSPACE.slug) ?? wss.find((w) => w.name === WORKSPACE.name) ?? (env.owner.custom ? wss[0] : undefined);
  if (!ws && env.workspace) throw new Error(`workspace ${env.workspace} not found for ${env.owner.email}`);
  if (!ws) {
    ws = await o.post("/workspaces", WORKSPACE).catch(async (e) => {
      if (e.status === 409) return (await o.get("/workspaces")).items.find((w) => w.slug === WORKSPACE.slug);
      throw e;
    });
    console.log(`created workspace ${ws.name}`);
  }
  if (!ws) throw new Error("no workspace available");
  env.ws = ws.id; ctx.ws = ws.id;
  await ctx.refreshProjects();
  return ctx;
}

Context.prototype.refreshProjects = async function () {
  const items = await this.list(this.o, this.o.w("/projects?includeArchived=true"));
  this.projects = items; this.P = Object.fromEntries(items.map((p) => [p.key, p.id]));
  return this.P;
};

/**
 * Reloads the ids later sections refer to, by name, from the API (so any out dir works on any seeded instance):
 * people (key -> user id), labels per project, fields, milestones, and the showcase issues by title.
 */
Context.prototype.refs = async function () {
  const { o, state } = this;
  await this.refreshProjects();
  const members = await this.list(o, o.w("/members"));
  const { PEOPLE } = await import("./lib.mjs");
  state.people = Object.fromEntries(PEOPLE.flatMap((p) => { const m = members.find((x) => x.email === p.email); return m ? [[p.key, m.userId]] : []; }));
  state.labels = {};
  for (const k of ["ATL", "MKT"]) if (this.P[k]) state.labels[k] = Object.fromEntries((await this.list(o, o.w(`/labels?projectId=${this.P[k]}`), { paged: true })).map((l) => [l.name, l.id]));
  const fields = await this.list(o, o.w("/fields"));
  state.fields = Object.fromEntries(fields.map((f) => [f.definition.name, { id: f.id, kind: f.definition.kind, options: (f.definition.options ?? []).map((x) => x.id) }]));
  state.milestones = {};
  for (const k of ["ATL", "MKT"]) if (this.P[k]) for (const m of await this.list(o, o.w(`/projects/${this.P[k]}/milestones`))) state.milestones[`${k}:${m.name}`] = m.id;
  this.save();
  return state;
};

/** Issues of a project (not trashed), paged. */
Context.prototype.issues = async function (key, c = this.o) {
  if (!this.P[key]) return [];
  return all(c, c.w(`/issues?projectId=${this.P[key]}&limit=100`));
};

Context.prototype.projectTag = async function (key) { return (await etag(this.o, this.o.w(`/projects/${this.P[key] ?? key}`)))["If-Match"]; };
