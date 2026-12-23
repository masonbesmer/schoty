// Personal and admin settings: API tokens, preferences, notification preferences and per-project rules, status-change
// notifications from others, half the inbox marked read, two plugins (installed and pinged), a Git connection
// attempt (needs a real token), backup schedule and a backup run.

export default async function personal(ctx) {
  const { o, P } = ctx;
  await o.reauth();
  const ATL = P.ATL, MKT = P.MKT;
  // API tokens
  const toks = await ctx.list(o, o.w("/me/api-tokens"));
  for (const [name, scopes, days] of [["CLI on laptop", ["issues:read", "issues:write"], 90], ["MCP for Claude Code", ["mcp", "issues:read"], 30], ["Read-only dashboard", ["issues:read"], 365]]) {
    if (toks.some((x) => x.name === name)) ctx.exists();
    else await ctx.attempt(`api token ${name}`, () => o.post(o.w("/me/api-tokens"), { name, scopes, expiresAt: new Date(Date.now() + days * 864e5).toISOString() }));
  }
  // preferences (idempotent PUT/PATCH)
  await ctx.apply("preferences", () => o.patch("/me/preferences", { accent: "purple", timeZone: "Europe/Berlin" }));
  await ctx.apply("notification preferences", () => o.put(o.w("/notification-preferences"), { items: [
    { kind: "assigned", inApp: true, email: true }, { kind: "mentioned", inApp: true, email: true }, { kind: "commented", inApp: true, email: false },
    { kind: "status_changed", inApp: true, email: false }, { kind: "automation", inApp: true, email: false }, { kind: "agent", inApp: true, email: true },
    { kind: "approval", inApp: true, email: true }, { kind: "approved", inApp: true, email: false }, { kind: "created", inApp: false, email: false }] }));
  if (ATL) await ctx.apply("rule ATL", () => o.put(o.w(`/me/notification-rules/projects/${ATL}`), { level: "all" }));
  if (MKT) await ctx.apply("rule MKT", () => o.put(o.w(`/me/notification-rules/projects/${MKT}`), { level: "participating" }));
  if (P.START) await ctx.apply("rule START", () => o.put(o.w(`/me/notification-rules/projects/${P.START}`), { level: "mute" }));
  // status-change notifications: Ava moves backlog tasks assigned to the owner to todo
  const { ava } = await ctx.persons(["ava"]);
  const notes0 = await ctx.list(o, o.w("/notifications?limit=100"), { paged: true });
  const avaMoved = new Set(notes0.filter((n) => n.kind === "status_changed" && n.actorId === ava?.id).map((n) => n.issueKey));
  if (ava && ATL && (avaMoved.size >= 3 || Object.keys(ctx.state.done).some((k) => k.startsWith("statusnotif-")))) { ctx.exists(); }
  else if (ava && ATL) {
    const mine = (await ctx.issues("ATL")).filter((x) => x.assigneeIds.includes(o.me.id) && x.type === "task" && x.status === "backlog").slice(0, 4);
    for (const is of mine) await ctx.once(`statusnotif-${is.key}`, async () => {
      const cur = await ava.issue(is.id); const tr = await ava.get(ava.w(`/issues/${is.id}/transitions`)); const pick = tr.items.find((x) => x.to === "todo");
      return ava.post(ava.w(`/issues/${is.id}/transition`), pick ? { transitionId: pick.id, acknowledgedWarnings: ["blocked"] } : { toStatus: "todo", acknowledgedWarnings: ["blocked"] }, { "If-Match": `"${cur.version}"` });
    });
  }
  // mark about half of the notifications read (once per out dir)
  if (ctx.state.done.notifRead) ctx.exists();
  else {
    const notes = await ctx.list(o, o.w("/notifications?limit=100"), { paged: true });
    let read = 0;
    for (const [i, n] of notes.entries()) if (i % 2 === 1 && !n.readAt && !n.read) { if (await ctx.attempt("read notification", () => o.put(o.w(`/notifications/${n.id}`), { read: true }))) read++; }
    ctx.state.done.notifRead = true; ctx.save();
    console.log(`  notifications ${notes.length}, marked read ${read}`);
  }
  // plugins
  const manifest = (id, name, endpoint, events, extra = {}) => ({ manifestVersion: 1, id, name, publisher: "Example Publisher", version: "1.2.0", description: `${name} for the Atlas team (test fixture).`, apiVersion: 4, endpoint, scopes: ["issues:read", "issues:write"], events, ...extra });
  const plugins = await ctx.list(o, o.w("/plugins"));
  const preexisting = new Set(plugins.map((x) => x.id));
  for (const [m, config, projects, grant] of [
    [manifest("com.example.hello", "Hello plugin", "https://hello.example.test/webhooks", ["issue.created", "plugin.ping"], { configSchema: { type: "object", properties: { greeting: { type: "string", title: "Greeting", maxLength: 50 }, tone: { type: "string", title: "Tone", enum: ["short", "long"] }, retries: { type: "number", title: "Retries", minimum: 0, maximum: 5 }, loud: { type: "boolean", title: "Loud" } }, required: ["greeting"] }, links: [{ label: "Open in Hello", url: "https://hello.example.test/issues/{issue}?workspace={workspace}" }] }), { greeting: "Thanks for filing!", tone: "short", retries: 2, loud: false }, [ATL, MKT], "contributor"],
    [manifest("com.example.timetracker", "Time tracker", "https://time.example.test/hooks/schoty", ["issue.created", "issue.updated", "issue.transitioned", "comment.created", "plugin.ping"], { configSchema: { type: "object", properties: { rate: { type: "number", title: "Hourly rate", minimum: 0 } } }, links: [{ label: "Log time", url: "https://time.example.test/log/{issue}" }] }), { rate: 90 }, [ATL], "viewer"],
  ]) {
    if (plugins.some((x) => x.pluginId === m.id || x.manifest?.id === m.id)) { ctx.exists(); continue; }
    await ctx.attempt(`plugin ${m.name}`, async () => { await o.post(o.w("/plugins/review"), { manifest: m }); return o.post(o.w("/plugins"), { manifest: m, scopes: m.scopes, events: m.events, projects: projects.filter(Boolean), grant, config }); });
  }
  for (const pl of await ctx.list(o, o.w("/plugins"))) await ctx.once(`ping-${pl.id}`, () => preexisting.has(pl.id) ? "exists" : o.post(o.w(`/plugins/${pl.id}/ping`), undefined, { "If-Match": `"${pl.version}"` }));
  // Git: the server checks the token against GitHub, so a fake token is always rejected (known gap).
  const conns = await ctx.list(o, o.w("/git/connections"));
  if (conns.length) ctx.exists();
  else {
    const r = await o.req("POST", o.w("/git/connections"), { name: "GitHub (fixture)", provider: "github", kind: "pat", token: "github_pat_test_0000000000000000_notreal", pollIntervalSeconds: 300 }, {});
    if (r.ok) ctx.s.created++;
    else { ctx.s.unsupported++; ctx.note(`Git connection not possible without a real token (${r.status} ${r.json?.code ?? ""})`); }
  }
  // backups
  await ctx.apply("backup settings", () => o.put("/admin/backups/settings", { enabled: true, time: "02:00", keepDaily: 7, keepWeekly: 4 }));
  await ctx.once("backup-run", async () => ((await o.get("/admin/backups")).runs?.length ? "exists" : o.post("/admin/backups/runs")));
  ctx.save();
}
