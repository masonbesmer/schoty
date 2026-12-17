// API client and run context for the seed kit. Node built-ins only (global fetch).
import { randomUUID, createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";

export const OWNER = { email: "owner@example.test", password: "owner keyboard fixture only", name: "Riley Owner" };
export const PEOPLE_PASSWORD = "seedfull person fixture password";
export const PEOPLE = [
  { key: "ava", name: "Ava Chen", email: "ava.chen@example.test", role: "admin", grants: { ATL: "manager", MKT: "manager" } },
  { key: "ben", name: "Ben Okafor", email: "ben.okafor@example.test", role: "member", grants: { ATL: "contributor", MKT: "contributor" } },
  { key: "carla", name: "Carla Mendes", email: "carla.mendes@example.test", role: "member", grants: { ATL: "contributor", MKT: "manager" } },
  { key: "dmitri", name: "Dmitri Volkov", email: "dmitri.volkov@example.test", role: "member", grants: { ATL: "contributor" } },
  { key: "elena", name: "Elena Rossi", email: "elena.rossi@example.test", role: "guest", grants: { ATL: "guest-commenter", MKT: "viewer" } },
  { key: "farah", name: "Farah Haddad", email: "farah.haddad@example.test", role: "owner", grants: {} },
  { key: "gus", name: "Gus Lindqvist", email: "gus.lindqvist@example.test", role: "member", grants: { ATL: "viewer", MKT: "contributor" } },
  { key: "hana", name: "Hana Sato", email: "hana.sato@example.test", role: "admin", grants: { ATL: "contributor" } },
];
/** Statuses that mean "this server does not have that endpoint or method": recorded as unsupported, never fatal. */
export const UNSUPPORTED = new Set([404, 405, 501]);
const sleep = (ms) => new Promise((ok) => setTimeout(ok, ms));

export class HttpError extends Error {
  constructor(msg, status, body) { super(msg); this.status = status; this.body = body; }
}

export class Client {
  constructor(env, name) { this.env = env; this.name = name; this.cookies = new Map(); }
  async req(method, p, body, headers = {}) {
    const h = { Origin: this.env.origin, Accept: "application/json", ...headers };
    if (this.cookies.size) h.Cookie = [...this.cookies].map(([k, v]) => `${k}=${v}`).join("; ");
    if (this.bearer) h.Authorization = `Bearer ${this.bearer}`;
    let payload;
    if (body instanceof Uint8Array || body instanceof FormData || (typeof body === "string" && headers["Content-Type"])) payload = body;
    else if (body !== undefined) { payload = JSON.stringify(body); h["Content-Type"] = "application/json"; }
    if (["POST", "PUT", "PATCH", "DELETE"].includes(method) && !h["Idempotency-Key"]) h["Idempotency-Key"] = randomUUID();
    let res;
    for (let i = 0; ; i++) {
      try { res = await fetch(this.env.api + p, { method, headers: h, body: payload, redirect: "manual" }); break; }
      catch (e) { if (i >= 2) throw new HttpError(`${this.name} ${method} ${p} -> network error ${e.cause?.code ?? e.message}`, 0); await sleep(1000); }
    }
    for (const c of res.headers.getSetCookie?.() ?? []) { const [kv] = c.split(";"); const i = kv.indexOf("="); this.cookies.set(kv.slice(0, i), kv.slice(i + 1)); }
    const text = await res.text();
    let json; try { json = text ? JSON.parse(text) : undefined; } catch { json = text; }
    return { status: res.status, ok: res.ok, json, headers: res.headers };
  }
  async call(method, p, body, headers) {
    for (let i = 0; ; i++) {
      const r = await this.req(method, p, body, headers);
      if (r.status === 429 && i < 4) { await sleep(Number(r.headers.get("retry-after") ?? 5) * 1000 || 5000); continue; }
      if (!r.ok) throw new HttpError(`${this.name} ${method} ${p} -> ${r.status} ${(JSON.stringify(r.json) ?? "").slice(0, 600)}`, r.status, r.json);
      return r.json;
    }
  }
  get(p) { return this.call("GET", p); }
  post(p, b, h) { return this.call("POST", p, b, h); }
  put(p, b, h) { return this.call("PUT", p, b, h); }
  patch(p, b, h) { return this.call("PATCH", p, b, h); }
  del(p, h) { return this.call("DELETE", p, undefined, h); }
  /** Signs in, reusing the session stored in <out>/sessions when it still works. */
  async login(email, password) {
    this.password = password;
    const file = path.join(this.env.out, "sessions", `${email.replace(/\W/g, "_")}.json`);
    try { this.cookies = new Map(JSON.parse(fs.readFileSync(file, "utf8"))); const me = await this.req("GET", "/me"); if (me.ok) { this.me = me.json; return; } } catch {}
    this.cookies = new Map();
    for (let i = 0; ; i++) {
      const r = await this.req("POST", "/auth/login", { email, password });
      if (r.status === 429 && i < 8) { await sleep(15000); continue; }
      if (!r.ok) throw new HttpError(`login ${email} -> ${r.status} ${JSON.stringify(r.json)}`, r.status, r.json);
      this.me = r.json.user ?? (await this.get("/me"));
      break;
    }
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, JSON.stringify([...this.cookies]));
  }
  async reauth() { if (this.password) await this.req("POST", "/auth/reauthenticate", { password: this.password }); }
  w(p) { return `/workspaces/${this.env.ws}${p}`; }
  issue(id) { return this.get(this.w(`/issues/${id}`)); }
  async ifMatch(id) { const i = await this.issue(id); return { "If-Match": `"${i.version}"` }; }
}

/** Calendar date `n` days from the day the kit runs (YYYY-MM-DD, local). */
export const day = (n) => { const d = new Date(); d.setDate(d.getDate() + n); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`; };
/** An RFC 3339 instant `hours` from now, whole seconds. */
export const at = (hours) => new Date(Date.now() + hours * 3600e3).toISOString().replace(/\.\d+Z$/, "Z");
export const sha256 = (bytes) => createHash("sha256").update(bytes).digest("hex");

export async function all(c, p) {
  const items = []; let cursor;
  do {
    const sep = p.includes("?") ? "&" : "?";
    const r = await c.get(p + (cursor ? `${sep}cursor=${encodeURIComponent(cursor)}` : ""));
    items.push(...(r.items ?? [])); cursor = r.nextCursor;
  } while (cursor);
  return items;
}
export async function etag(c, p) {
  const r = await c.req("GET", p);
  if (!r.ok) throw new HttpError(`${c.name} GET ${p} -> ${r.status}`, r.status, r.json);
  return { "If-Match": r.headers.get("etag") ?? `"${r.json.version}"`, json: r.json };
}

/**
 * Per-run context: stats per section, state persisted in <out>/state.json, failures in <out>/failures.log.
 * Sections call ctx.attempt / ctx.once / ctx.exists / ctx.list so every step is counted and never fatal.
 */
export class Context {
  constructor(env) {
    this.env = env; this.stats = {}; this.section = "bootstrap"; this.failures = [];
    this.stateFile = path.join(env.out, "state.json");
    this.state = fs.existsSync(this.stateFile) ? JSON.parse(fs.readFileSync(this.stateFile, "utf8")) : {};
    this.state.done ??= {};
    this.people = {};
  }
  save() { fs.writeFileSync(this.stateFile, JSON.stringify(this.state, null, 1)); }
  get s() { return (this.stats[this.section] ??= { created: 0, applied: 0, existing: 0, unsupported: 0, failed: 0, notes: [] }); }
  begin(name) { this.section = name; void this.s; }
  record(label, e) {
    const kind = UNSUPPORTED.has(e.status) ? "unsupported" : "failed";
    this.s[kind]++;
    const line = `${new Date().toISOString()} [${this.section}] ${kind.toUpperCase()} ${label}: ${e.message}`;
    this.failures.push(line);
    fs.appendFileSync(path.join(this.env.out, "failures.log"), line + "\n");
    console.log(`  ${kind === "failed" ? "FAIL" : "SKIP"} ${label}: ${e.message.slice(0, 300)}`);
  }
  /** Runs one step; success counts as created, an error is recorded (unsupported or failed) and yields undefined. */
  async attempt(label, fn) {
    try {
      const r = await fn();
      // Helpers return "exists"/"adopted" or { existing: true } when they found the object already there.
      if (r === "exists" || r === "adopted" || r?.existing === true) this.s.existing++; else this.s.created++;
      return r ?? true;
    } catch (e) { this.record(label, e); return undefined; }
  }
  /** An idempotent settings write (PUT/PATCH to a fixed value): counted as applied, not created. */
  async apply(label, fn) {
    try { const r = await fn(); this.s.applied++; return r ?? true; } catch (e) { this.record(label, e); return undefined; }
  }
  /** A step done at most once per out dir (state.done[flag]); returns the stored result id or true when already done. */
  async once(flag, fn) {
    if (this.state.done[flag]) { this.s.existing++; return this.state.done[flag]; }
    const r = await this.attempt(flag, fn);
    if (r !== undefined) { this.state.done[flag] = r?.id ?? true; this.save(); }
    return r;
  }
  exists(n = 1) { this.s.existing += n; }
  note(text) { this.s.notes.push(text); console.log(`  note: ${text}`); }
  /** GET a list; an unsupported endpoint or other error is recorded and yields []. */
  async list(c, p, { paged = false } = {}) {
    try { return paged ? await all(c, p) : ((await c.get(p)).items ?? []); } catch (e) { this.record(`list ${p.replace(/\/workspaces\/[^/]+/, "")}`, e); return []; }
  }
  async person(key) {
    if (this.people[key]) return this.people[key];
    const p = PEOPLE.find((x) => x.key === key);
    const c = new Client(this.env, key); await c.login(p.email, PEOPLE_PASSWORD); c.id = c.me.id;
    return (this.people[key] = c);
  }
  /** Signed-in clients for the given people; people who cannot sign in are left out (recorded). */
  async persons(keys) {
    const out = {};
    for (const k of keys) { try { out[k] = await this.person(k); } catch (e) { this.record(`sign in ${k}`, e); } }
    return out;
  }
}
