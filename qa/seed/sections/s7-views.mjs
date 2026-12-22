// Views (boards with column mappings, lists, personal, field filters, background image, another person's
// view), dashboards with every widget kind, the public-boards setting and two publications (one revoked).
import { day } from "../lib.mjs";
import { png } from "../png.mjs";

export default async function views(ctx) {
  const { o, P, state } = ctx;
  await o.reauth();
  const ATL = P.ATL, MKT = P.MKT, F = state.fields, L = state.labels.ATL ?? {};
  if (!ATL || !MKT) { ctx.note("ATL or MKT missing"); return; }
  state.views ??= {};
  const existing = await ctx.list(o, o.w("/views"));
  const allCols = ["key", "title", "type", "status", "priority", "assignees", "labels", "start-date", "due-date", "updated-at"];
  const cards = ["type", "status", "priority", "assignees", "labels", "milestone", "dates", "children", "blocked"];
  const and = (...children) => ({ kind: "and", children: children.filter(Boolean) });
  const or = (...children) => ({ kind: "or", children: children.filter(Boolean) });
  const typesOf = {};
  for (const pid of [ATL, MKT]) typesOf[pid] = await ctx.list(o, o.w(`/projects/${pid}/issue-types`));
  function boardColumns(pids, layout) {
    const cols = layout.map(([name]) => ({ name, mappings: [] }));
    for (const pid of pids) for (const t of typesOf[pid]) for (const [i, [, ids]] of layout.entries()) {
      ids.filter((id) => t.statuses?.some((s) => s.id === id)).forEach((status, k) => cols[i].mappings.push({ projectId: pid, type: t.type.key, status, default: k === 0 }));
    }
    return cols.filter((c) => c.mappings.length);
  }
  const setColumns = (v, columns, c = o) => ctx.attempt(`columns ${v.name}`, async () => {
    const cur = await c.req("GET", c.w(`/views/${v.id}/columns`));
    return c.put(c.w(`/views/${v.id}/columns`), { columns }, { "If-Match": cur.headers.get("etag") ?? `"${cur.json?.version ?? v.version}"` });
  });
  async function view(slug, body, columns, c = o, list = existing) {
    let v = list.find((x) => x.name === body.name);
    if (v) ctx.exists();
    else {
      v = await ctx.attempt(`view ${body.name}`, () => c.post(c.w("/views"), body));
      if (v && columns?.length) await setColumns(v, columns, c);
    }
    if (v && slug) { state.views[slug] = v.id; ctx.save(); }
    return v;
  }
  const flow = [["Triage", ["triage"]], ["Ready", ["todo"]], ["In progress", ["active"]], ["In review", ["in-review"]], ["QA", ["qa"]], ["Done", ["done"]], ["Closed", ["canceled", "wont-fix"]]];
  const notBacklog = { kind: "not", children: [{ kind: "status-category", value: "backlog" }] };
  const open = { kind: "not", children: [or({ kind: "status-category", value: "done" }, { kind: "status-category", value: "canceled" })] };
  // ATL's own Board was made with the project, before its types got statuses of their own: without this they show as unmapped.
  const main = existing.find((v) => v.scopeId === ATL && v.name === "Board");
  if (main) await setColumns(main, boardColumns([ATL], [["To do", ["todo", "triage"]], ["In progress", ["active", "in-review", "qa"]], ["Done", ["done"]], ["Canceled", ["canceled", "wont-fix"]]]));
  await view("sprint", { name: "Atlas sprint board", scope: "project", scopeId: ATL, query: { filter: and({ kind: "project", id: ATL }, notBacklog), sort: { field: "priority", direction: "desc" } },
    display: { layout: "board", grouping: "none", columns: allCols, cardFields: cards, hideClosedAfterDays: 30, background: "sky" } }, boardColumns([ATL], flow));
  await view("delivery", { name: "Atlas delivery board", scope: "project", scopeId: ATL, query: { filter: and({ kind: "project", id: ATL }, notBacklog) },
    display: { layout: "board", grouping: "none", columns: allCols, cardFields: cards, background: "lavender" } }, boardColumns([ATL], flow.slice(1, 6)));
  await view("mktboard", { name: "Marketing kanban", scope: "project", scopeId: MKT, query: { filter: { kind: "project", id: MKT } },
    display: { layout: "board", grouping: "none", columns: allCols, cardFields: ["type", "priority", "assignees", "labels", "milestone", "dates"], background: "sage" } }, boardColumns([MKT], [["Backlog", ["backlog"]], ...flow.slice(1)]));
  await view("cross", { name: "All projects board", scope: "workspace", query: { filter: or({ kind: "project", id: ATL }, { kind: "project", id: MKT }) },
    display: { layout: "board", grouping: "none", columns: allCols, cardFields: cards, background: "dusk" } }, boardColumns([ATL, MKT], [["To do", ["todo", "triage"]], ["Doing", ["active", "in-review", "qa"]], ["Done", ["done"]]]));
  await view("urgent", { name: "Urgent and high bugs", scope: "workspace", query: { filter: and(or({ kind: "priority", value: "urgent" }, { kind: "priority", value: "high" }), { kind: "type", value: "bug" }), sort: { field: "due-date", direction: "asc" } },
    display: { layout: "list", grouping: "priority", columns: allCols } });
  await view("mine", { name: "My open work", scope: "personal", query: { filter: and({ kind: "assigned-to-me" }, open), sort: { field: "priority", direction: "desc" } },
    display: { layout: "list", grouping: "status", columns: ["key", "title", "status", "priority", "due-date", "labels"] } });
  if (L["customer-reported"]) await view("customer", { name: "Customer-reported", scope: "project", scopeId: ATL, query: { filter: and({ kind: "project", id: ATL }, { kind: "label", id: L["customer-reported"] }), sort: { field: "updated-at", direction: "desc" } },
    display: { layout: "list", grouping: "assignee", columns: allCols } });
  if (state.milestones["ATL:Release 1.0"]) await view("release", { name: "Release 1.0 scope", scope: "project", scopeId: ATL, query: { filter: and({ kind: "project", id: ATL }, { kind: "milestone", id: state.milestones["ATL:Release 1.0"] }), sort: { field: "id", direction: "asc" } },
    display: { layout: "list", grouping: "status", columns: allCols, hideReleased: true } });
  // Relative date filters keep "overdue" meaningful whenever the kit runs.
  await view("overdue", { name: "Overdue", scope: "workspace", query: { filter: and({ kind: "due-date", operator: "lt", value: day(0) }, open), sort: { field: "due-date", direction: "asc" } },
    display: { layout: "list", grouping: "project", columns: ["key", "title", "status", "assignees", "due-date", "priority"] } });
  if (F["Severity"] && F["Story points"]) {
    await view("s1", { name: "Severity by field", scope: "workspace", query: { filter: { kind: "custom-field", id: F["Severity"].id, operator: "eq", value: F["Severity"].options[0] }, sort: { field: "custom-field", fieldId: F["Story points"].id, direction: "desc" } },
      display: { layout: "list", grouping: "field", groupFieldId: F["Severity"].id, columns: allCols } });
    await view("points", { name: "Estimated work by severity", scope: "personal", query: { filter: and({ kind: "project", id: ATL }, { kind: "custom-field", id: F["Story points"].id, operator: "gte", value: "5" }) },
      display: { layout: "list", grouping: "label", columns: allCols } });
  }
  await view("schedule", { name: "Roadmap (dates)", scope: "workspace", query: { filter: or({ kind: "start-date", operator: "gte", value: day(-60) }, { kind: "due-date", operator: "gte", value: day(-30) }), sort: { field: "due-date", direction: "asc" } },
    display: { layout: "list", grouping: "none", columns: ["key", "title", "status", "start-date", "due-date", "assignees"] } });
  const myBoard = await view("myboard", { name: "My personal board", scope: "personal", query: { filter: { kind: "assigned-to-me" } },
    display: { layout: "board", grouping: "none", columns: allCols, cardFields: cards } }, boardColumns([ATL, MKT], [["Next", ["todo", "triage", "backlog"]], ["Now", ["active", "in-review", "qa"]], ["Done", ["done"]]]));
  if (myBoard) await ctx.once("bgimage", async () => {
    const cur = await o.get(o.w(`/views/${myBoard.id}`));
    if (cur.display?.backgroundImage || cur.backgroundImage || cur.display?.backgroundImageUrl) return "exists";
    const fd = new FormData();
    fd.append("file", new Blob([png(640, 360, (x, y) => [40 + ((x * 80) / 640 | 0), 90 + ((y * 100) / 360 | 0), 160])], { type: "image/png" }), "bg.png");
    return o.post(o.w(`/views/${myBoard.id}/background-image`), fd, { "If-Match": `"${cur.version}"` });
  });
  // a view another person (Ava) shares at project scope
  const { ava } = await ctx.persons(["ava"]);
  if (ava) await view(null, { name: "Ava: design reviews", scope: "project", scopeId: ATL, query: { filter: and({ kind: "project", id: ATL }, or({ kind: "type", value: "design" }, L["needs-design"] && { kind: "label", id: L["needs-design"] })) }, display: { layout: "list", grouping: "status", columns: allCols } }, undefined, ava, await ctx.list(ava, ava.w("/views")));
  // ---------- dashboards: every widget kind
  const V = state.views;
  const dashes = await ctx.list(o, o.w("/dashboards"));
  const w = (...xs) => xs.filter((x) => !("viewId" in x) || x.viewId);
  async function dash(body) {
    const d = dashes.find((x) => x.name === body.name);
    if (d) { ctx.exists(); return d; }
    return ctx.attempt(`dashboard ${body.name}`, () => o.post(o.w("/dashboards"), body));
  }
  const eng = await dash({ name: "Engineering overview", scope: "workspace", widgets: w(
    { kind: "view_count", viewId: V.urgent, x: 0, y: 0, w: 4, h: 3, groupBy: "priority" },
    { kind: "view_count", viewId: V.overdue, x: 4, y: 0, w: 4, h: 3, groupBy: "assignee" },
    { kind: "view_count", viewId: V.cross, x: 8, y: 0, w: 4, h: 3, groupBy: "status_category" },
    { kind: "view_list", viewId: V.urgent, x: 0, y: 3, w: 6, h: 6, limit: 10 },
    { kind: "calendar", viewId: V.schedule, x: 6, y: 3, w: 6, h: 6, days: 21 },
    { kind: "my_work", x: 0, y: 9, w: 6, h: 5 },
    // A count cannot group by a custom field (ADR 0050): the plain total needs no more room than this (QA P05-021).
    { kind: "view_count", viewId: V.s1, x: 6, y: 9, w: 6, h: 2 }) });
  await dash({ name: "My day", scope: "personal", widgets: w({ kind: "my_work", x: 0, y: 0, w: 6, h: 6 }, { kind: "view_list", viewId: V.mine, x: 6, y: 0, w: 6, h: 6, limit: 15 }, { kind: "calendar", viewId: V.mine, x: 0, y: 6, w: 12, h: 4, days: 14 }) });
  await dash({ name: "Atlas release health", scope: "project", scopeId: ATL, widgets: w({ kind: "view_count", viewId: V.release, x: 0, y: 0, w: 6, h: 4, groupBy: "status_category" }, { kind: "view_list", viewId: V.customer, x: 6, y: 0, w: 6, h: 4, limit: 8 }, { kind: "view_count", viewId: V.sprint, x: 0, y: 4, w: 12, h: 3, groupBy: "assignee" }) });
  await dash({ name: "Marketing pulse", scope: "project", scopeId: MKT, widgets: w({ kind: "view_list", viewId: V.mktboard, x: 0, y: 0, w: 8, h: 6, limit: 12 }, { kind: "view_count", viewId: V.mktboard, x: 8, y: 0, w: 4, h: 6, groupBy: "priority" }) });
  if (eng?.id) state.dashboard = eng.id;
  // ---------- public board share (needs SCHOTY_PUBLIC_BOARDS=true on the instance)
  const ws = await o.req("GET", o.w(""));
  if (ws.ok && (!ws.json.publicBoards || ws.json.publicBoards === "off")) await ctx.attempt("public boards setting", () => o.patch(o.w(""), { name: ws.json.name, publicBoards: "managers" }, { "If-Match": ws.headers.get("etag") ?? `"${ws.json.version}"` }));
  else ctx.exists();
  const pubs = await ctx.list(o, o.w(`/projects/${ATL}/publications`));
  const showIds = Object.values(state.show ?? {});
  if (!showIds.length) ctx.note("no showcase issues (s5); publications skipped");
  const pub = pubs.find((x) => x.name === "Atlas public roadmap");
  if (pub) { ctx.exists(); state.publicSlug = pub.slug ?? state.publicSlug; }
  else if (showIds.length) {
    const r = await ctx.attempt("publication", () => o.post(o.w(`/projects/${ATL}/publications`), { name: "Atlas public roadmap", layout: "board", fields: ["key", "status", "priority", "labels", "startDate", "dueDate", "assignees"], issueIds: showIds.slice(0, 12), slug: "atlas-roadmap", indexable: false, active: true }));
    if (r) state.publicSlug = r.slug ?? "atlas-roadmap";
  }
  if (pubs.some((x) => x.name === "Release 1.0 status (revoked)")) ctx.exists();
  else if (showIds.length) await ctx.attempt("publication 2", () => o.post(o.w(`/projects/${ATL}/publications`), { name: "Release 1.0 status (revoked)", layout: "list", fields: ["key", "status"], issueIds: showIds.slice(0, 4), active: false }));
  ctx.save();
}
