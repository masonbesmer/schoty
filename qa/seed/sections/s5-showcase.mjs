// Showcase issues in ATL: an epic > story > flagship bug > tasks hierarchy, a flagship bug with every field, a rich
// description, all relation kinds, attachments, threaded/edited/deleted comments, watchers, approvals, status history,
// an issue walked to Done, issues waiting in review, one issue per custom type, and notifications for the owner.
import { day, at } from "../lib.mjs";
import { transitionTo, comment, attach, relate, patch, create, hasComment, hasRelation, hasAttachment } from "../issues.mjs";
import { doc, p, h, ol, tasks, code, quote, hr, mention, ref, link, math, bmath, table, t, plain } from "../docs.mjs";
import { chartPng } from "../png.mjs";

export default async function showcase(ctx) {
  const { o, P: PR, state } = ctx;
  const ATL = PR.ATL; if (!ATL) { ctx.note("no ATL project"); return; }
  const P = await ctx.persons(["ava", "ben", "carla", "dmitri", "hana"]);
  const U = state.people, OWNER = o.me.id, ON = o.me.displayName;
  const L = state.labels.ATL ?? {}, F = state.fields, M = state.milestones;
  const as = (k) => P[k] ?? o;
  state.show ??= {};
  const S = state.show;
  const ids = (...xs) => xs.filter(Boolean);
  let atl = await ctx.issues("ATL");
  const byTitle = new Map(atl.map((x) => [x.title, x]));
  // Issues found by title but not in this out dir's state were seeded elsewhere: they get no status moves or approvals.
  const adopted = new Set();
  async function make(slug, c, body) {
    const found = S[slug] ? await o.issue(S[slug]).catch(() => undefined) : byTitle.get(body.title);
    if (found && !S[slug]) adopted.add(found.id);
    if (found) { S[slug] = found.id; ctx.exists(); return found; }
    const clean = { ...body, labelIds: ids(...(body.labelIds ?? [])), assigneeIds: ids(...(body.assigneeIds ?? [])), ...(body.customFields && { customFields: body.customFields.filter(Boolean) }) };
    if (!clean.milestoneId) delete clean.milestoneId;
    if (!clean.parentId) delete clean.parentId;
    const is = await ctx.attempt(`create ${slug}`, () => create(c, { projectId: ATL, ...clean }));
    if (is?.id) { S[slug] = is.id; ctx.save(); return is; }
    return undefined;
  }
  const once = (flag, fn) => ctx.once(flag, fn);
  const flow = (flag, c, is, path) => ctx.once(flag, async () => (adopted.has(is.id) ? "adopted" : transitionTo(c, is.id, path)));
  const cmt = (flag, c, id, body, parent) => ctx.once(flag, async () => (await hasComment(c, id, c.me.id, body, parent)) ?? comment(c, id, body, parent));
  const rel = (flag, c, from, kind, to) => ctx.once(flag, async () => ((await hasRelation(c, from, to)) ? "exists" : relate(c, from, kind, to)));
  const att = (flag, c, id, name, bytes) => ctx.once(flag, async () => ((await hasAttachment(c, id, name)) ? "exists" : attach(c, id, name, bytes)));
  const fv = (name, value) => (F[name] ? { fieldId: F[name].id, value } : undefined);
  const opt = (name, i) => F[name]?.options[i];
  const allFields = () => [
    fv("Story points", { decimal: "8" }),
    fv("Customer", { text: "Acme Corp (enterprise plan)" }),
    fv("Acceptance notes", { text: "Applying any valid coupon at checkout succeeds.\nInvalid coupons show an inline error, never a 500.\nTotals match the invoice to the cent." }),
    fv("Affected users", { integer: 1843 }),
    fv("Regression", { boolean: true }),
    fv("Target date", { date: day(3) }),
    fv("Deployed at", { dateTime: at(-48) }),
    fv("Severity", { ids: ids(opt("Severity", 0)) }),
    fv("Platforms", { ids: ids(opt("Platforms", 0), opt("Platforms", 1), opt("Platforms", 3)) }),
    fv("QA owner", { ids: ids(U.carla) }),
    fv("Reviewers", { ids: ids(U.ava, U.hana) }),
    fv("Design link", { text: "https://www.figma.com/file/checkout-coupon-states" }),
  ];
  // ---- hierarchy
  const epic = await make("epic", o, { type: "epic", title: "Checkout reliability", priority: "high", labelIds: [L["customer-reported"], L["backend"]], milestoneId: M["ATL:Release 1.0"], startDate: day(-20), dueDate: day(25), assigneeIds: [OWNER, U.ava] });
  const story = await make("story", as("ava"), { type: "story", title: "Harden the coupon flow", priority: "high", parentId: epic?.id, labelIds: [L["frontend"], L["backend"]], milestoneId: M["ATL:Release 1.0"], assigneeIds: [U.ben, OWNER], startDate: day(-10), dueDate: day(6) });
  const flag = await make("flagship", as("ben"), { type: "bug", title: "Checkout returns 500 when a coupon is applied", priority: "urgent", parentId: story?.id,
    labelIds: [L["regression"], L["customer-reported"], L["api"], L["backend"], L["release-note"]], milestoneId: M["ATL:Release 1.0"], startDate: day(-3), dueDate: day(2),
    assigneeIds: [OWNER, U.dmitri, U.ben], customFields: allFields(), description: plain("Placeholder, replaced below.") });
  const t1 = await make("task-tests", as("dmitri"), { type: "task", title: "Add coupon validation unit tests", priority: "medium", parentId: flag?.id, assigneeIds: [U.dmitri], dueDate: day(1), labelIds: [L["backend"]] });
  const t2 = await make("task-rounding", as("dmitri"), { type: "task", title: "Fix price rounding for percentage coupons", priority: "high", parentId: flag?.id, assigneeIds: [U.ben, OWNER], dueDate: day(0), labelIds: [L["backend"], L["api"]] });
  const t3 = await make("task-prop", as("ben"), { type: "task", title: "Write property-based test for rounding", priority: "low", parentId: t2?.id, assigneeIds: [U.ben], dueDate: day(4) });
  const t4 = await make("task-monitor", o, { type: "task", title: "Alert on checkout 5xx rate above 1%", priority: "medium", parentId: story?.id, assigneeIds: [U.hana], startDate: day(0), dueDate: day(9), labelIds: [L["infra"]] });
  const blocker = await make("blocker", as("hana"), { type: "incident", title: "Payment provider sandbox is down", priority: "urgent", assigneeIds: [U.hana, OWNER], startDate: day(-1), labelIds: [L["blocked-external"], L["infra"]] });
  const blocked = await make("blocked", o, { type: "task", title: "Release 1.0 go-live checklist", priority: "high", milestoneId: M["ATL:Release 1.0"], assigneeIds: [OWNER], dueDate: day(13), labelIds: [L["release-note"]] });
  const dup = await make("dup", as("carla"), { type: "bug", title: "Coupon BLACKFRIDAY errors at checkout", priority: "high", labelIds: [L["customer-reported"]], assigneeIds: [U.carla] });
  const dup2 = await make("dup2", as("ben"), { type: "bug", title: "Customers see an error page when paying", priority: "medium", labelIds: [L["customer-reported"]] });
  const relatedSeed = atl.find((x) => x.number === 5) ?? atl[0];
  // ---- rich description on the flagship
  if (flag) await once("flag-desc", () => adopted.has(flag.id) ? "adopted" : patch(o, flag.id, { description: doc(
    h(2, "Summary"),
    p("Applying a coupon on the payment step returns ", t("HTTP 500", ["bold"]), " from ", t("POST /api/checkout/apply-coupon", ["code"]), ". Reported by ", ...(U.carla ? [mention(U.carla, "Carla Mendes")] : ["Carla"]), " and confirmed by ", mention(OWNER, ON), "."),
    h(3, "Steps to reproduce"),
    ol("Add any product to the cart", "Go to checkout and choose card payment", "Enter coupon BLACKFRIDAY and press Apply"),
    h(3, "Expected vs actual"),
    table(["Check", "Expected", "Actual"], ["Status code", "200", "500"], ["Total", "$90.00", "—"], ["Error shown", "None", "Generic error page"]),
    h(3, "Stack trace"),
    code("go", "panic: runtime error: invalid memory address or nil pointer dereference\n  at checkout.applyCoupon (coupon.go:142)\n  at checkout.(*Handler).Apply (handler.go:88)"),
    h(3, "Root cause"),
    p("Percentage coupons compute ", math("total \\times (1 - r)"), " with floats; for ", math("r = 0.1"), " the rounding drifts. The fix rounds half-even:"),
    bmath("\\text{price} = \\operatorname{round}_{\\frac{1}{100}}\\left(\\sum_i q_i p_i \\cdot (1 - r)\\right)"),
    quote(p(t("Customers on the enterprise plan hit this on every renewal.", ["italic"]), " — Acme support ticket")),
    h(3, "Checklist"),
    tasks(["Reproduce on staging", true], ["Add a failing test", true], ["Fix rounding and nil coupon", false], ["Verify on all platforms", false], ["Write release note", false]),
    hr(),
    p("Related: ", ...(story ? [ref(story)] : []), " and ", ...(blocker ? [ref(blocker)] : []), ". Runbook: ", link("payments runbook", "https://wiki.example.test/runbooks/payments"), "."),
  ) }));
  // ---- relations (every kind)
  if (flag) {
    if (blocked) await rel("rel-blocks", o, flag.id, "blocks", blocked.id);
    if (blocker) await rel("rel-blockedby", o, flag.id, "blocked-by", blocker.id);
    if (relatedSeed) await rel("rel-relates", o, flag.id, "relates", relatedSeed.id);
    if (dup) await rel("rel-dupby", o, flag.id, "duplicated-by", dup.id);
    if (dup2) await rel("rel-dups", as("ben"), dup2.id, "duplicates", flag.id);
    if (story && t4) await rel("rel-story-relates", o, story.id, "relates", t4.id);
  }
  // ---- attachments
  if (flag) {
    const logStart = Date.now() - 2 * 864e5;
    await att("att-png", as("carla"), flag.id, "checkout-error.png", chartPng(3));
    await att("att-log", as("dmitri"), flag.id, "server-log.txt", Buffer.from(Array.from({ length: 40 }, (_, i) => `${new Date(logStart + i * 60e3).toISOString().replace(/\.\d+Z$/, "Z")} ${i % 7 === 3 ? "ERROR" : "INFO "} checkout: ${i % 7 === 3 ? "apply-coupon failed: nil coupon rule" : "request ok in " + (40 + i) + "ms"}`).join("\n") + "\n"));
    await att("att-md", o, flag.id, "repro-steps.md", Buffer.from("# Repro\n\n1. Cart with 1 item\n2. Coupon BLACKFRIDAY\n3. Apply -> 500\n"));
    await att("att-csv", as("ben"), flag.id, "coupon-rules.csv", Buffer.from("code,kind,value\nBLACKFRIDAY,percent,10\nWELCOME5,fixed,5\nVIP,percent,25\n"));
    if (story) await att("att-png-story", as("ava"), story.id, "coupon-flow.png", chartPng(7));
  }
  // ---- comments with threads, mentions, an edit and a deletion
  if (flag) {
    const pm = (k, name) => (U[k] ? mention(U[k], name) : t(name));
    const c1 = await cmt("c1", as("carla"), flag.id, doc(p(mention(OWNER, ON), " can you confirm the coupon service logs from last night? Three enterprise customers hit this.")));
    const parent = typeof c1 === "string" ? c1 : c1?.id;
    if (parent) {
      await cmt("c2", o, flag.id, doc(p("Confirmed — the ", t("coupon_rules", ["code"]), " lookup returns nil for expired codes. Attaching the log.")), parent);
      await cmt("c3", as("ben"), flag.id, doc(p("I'll pair with ", pm("dmitri", "Dmitri Volkov"), " on the fix today.")), parent);
    }
    if (adopted.has(flag.id)) for (const f of ["c4", "c5"]) ctx.state.done[f] ??= "adopted";
    await once("c4", async () => { const d = as("dmitri"); const c = await comment(d, flag.id, doc(p("Draft fix is up; it also touches ", ...(t2 ? [ref(t2)] : []), "."))); await d.patch(d.w(`/issues/${flag.id}/comments/${c.id}`), { body: doc(p("Draft fix is up (edited: now with tests); it also touches ", ...(t2 ? [ref(t2)] : []), ". See ", link("PR #412", "https://git.example.test/atlas/pull/412"), ".")) }, { "If-Match": `"${c.version}"` }); return c; });
    await once("c5", async () => { const hn = as("hana"); const c = await comment(hn, flag.id, doc(p("Wrong issue, sorry — ignore this."))); await hn.del(hn.w(`/issues/${flag.id}/comments/${c.id}`), { "If-Match": `"${c.version}"` }); return c; });
    await cmt("c6", as("ava"), flag.id, doc(p(t("Approved for QA", ["bold"]), " once the property test lands. ", mention(OWNER, ON), " please sign off too.")));
    if (story) await cmt("c7", as("carla"), story.id, doc(p("Story-level note: we also need copy for the inline coupon error. ", mention(OWNER, ON))));
  }
  // ---- watchers
  if (flag) for (const k of ["owner", "ava", "carla", "hana"]) { const c = k === "owner" ? o : P[k]; if (c) await once(`watch-${k}`, async () => { await c.put(c.w(`/issues/${flag.id}/watch`)); return adopted.has(flag.id) ? "exists" : true; }); }
  // ---- status history and approvals
  const approve = (k, id) => once(`${id === flag?.id ? "flag" : "full"}-appr-${k}`, async () => { const c = P[k]; if (adopted.has(id)) return "adopted"; return c.post(c.w(`/issues/${id}/approvals`), undefined, await c.ifMatch(id)); });
  if (flag) {
    await flow("flag-flow", as("ben"), flag, ["triage", "todo", "active", "in-review", "active", "in-review"]);
    if (P.ava) await approve("ava", flag.id);
    if (P.carla) await approve("carla", flag.id);
    if (t1) await flow("t1-flow", as("dmitri"), t1, ["todo", "active"]);
    if (t2) await flow("t2-flow", as("ben"), t2, ["todo", "active"]);
    if (t3) await flow("t3-flow", as("ben"), t3, ["todo"]);
    if (story) await flow("story-flow", as("ava"), story, ["triage", "todo", "active"]);
    if (epic) await flow("epic-flow", o, epic, ["todo", "active"]);
    if (blocker) await flow("blocker-flow", as("hana"), blocker, ["todo", "active"]);
    if (dup) await flow("dup-flow", as("carla"), dup, ["triage", "wont-fix"]);
    if (dup2) await flow("dup2-flow", o, dup2, ["canceled"]);
  }
  // ---- an issue walked through the whole engineering flow to Done
  const full = await make("fullflow", as("dmitri"), { type: "bug", title: "Session cookie is missing the SameSite attribute", priority: "high", labelIds: [L["security"] ?? L["auth"], L["auth"]], assigneeIds: [U.dmitri, OWNER], milestoneId: M["ATL:Release 1.0"], customFields: allFields().slice(0, 6) });
  if (full) {
    await flow("full-1", as("dmitri"), full, ["triage", "todo", "active", "in-review"]);
    if (P.ava) await approve("ava", full.id);
    await flow("full-2", as("dmitri"), full, ["qa", "done"]);
    await cmt("full-c", as("ava"), full.id, doc(p("Verified in QA, cookies now carry ", t("SameSite=Lax", ["code"]), ". Shipping.")));
  }
  // ---- issues waiting in review for the owner's approval
  for (const [slug, title, who] of [["rev1", "Rate-limit the password reset endpoint", "hana"], ["rev2", "Paginate the audit log API", "ben"], ["rev3", "Story: bulk-assign issues from the list", "carla"]]) {
    const n = Number(slug.at(-1));
    const is = await make(slug, as(who), { type: slug === "rev3" ? "story" : "bug", title, priority: ["high", "medium", "low"][n - 1], assigneeIds: [U[who], OWNER], labelIds: [L["api"]], dueDate: day(n * 2), milestoneId: M["ATL:Release 1.1"] });
    if (is) await flow(`${slug}-flow`, as(who), is, ["triage", "todo", "active", "in-review"]);
  }
  // ---- one issue of every custom type
  const ty = [["spike", "Spike: evaluate Postgres table partitioning", "dmitri", ["triage"]], ["design", "Design: empty states for boards and lists", "ava", ["todo", "active"]], ["incident", "INC-231: API latency spike in eu-west", "hana", ["todo", "active", "done"]], ["incident", "INC-232: Elevated error rate on login", "hana", ["todo", "active"]], ["spike", "Spike: CRDT editor feasibility", "ben", ["triage", "todo", "active"]], ["design", "Design: dark mode palette audit", "carla", ["todo"]]];
  for (const [i, [type, title, who, path]] of ty.entries()) {
    const c = as(who);
    const is = await make(`type-${i}`, c, { type, title, priority: ["urgent", "high", "medium", "low", "none"][i % 5], assigneeIds: [U[who], ...(i % 2 ? [OWNER] : [])], labelIds: [L[["infra", "needs-design", "api", "auth", "database", "needs-design"][i]]], startDate: day(-i), dueDate: day(i * 3 + 2), customFields: allFields().slice(i, i + 5), description: plain(`${title}.\n\nOwner: ${c.me.displayName}. Follow-up in the weekly sync.`) });
    if (is) await flow(`type-${i}-flow`, c, is, path);
  }
  // ---- owner notifications: assignments and mentions from others on base issues
  for (const [i, x] of atl.filter((x) => x.type !== "epic").slice(0, 8).entries()) {
    const who = ["ava", "ben", "carla", "dmitri"][i % 4]; const c = P[who]; if (!c) continue;
    await once(`notify-${x.key}`, async () => {
      const q = doc(p(mention(OWNER, ON), ` quick question on ${x.key}: is this still planned for this sprint?`));
      if (i % 2 === 0) return (await hasComment(c, x.id, c.me.id, q)) ?? comment(c, x.id, q);
      const cur = await c.issue(x.id);
      if (cur.assigneeIds.includes(OWNER)) return "exists";
      return c.patch(c.w(`/issues/${x.id}`), { assigneeIds: [...cur.assigneeIds, OWNER] }, { "If-Match": `"${cur.version}"` });
    });
  }
  ctx.save();
}
