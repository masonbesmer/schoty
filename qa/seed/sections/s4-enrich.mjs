// Enrichment: assignees, extra labels, custom field values, milestones and dates on the base issues
// (issues that already have assignees or field values are left alone, so a re-run changes nothing).
import { day } from "../lib.mjs";

export default async function enrich(ctx) {
  const { o, P, state } = ctx;
  const F = state.fields;
  if (!F["Story points"]) { ctx.note("custom fields missing (s2); field values skipped"); }
  const has = (n) => Boolean(F[n]);
  const customers = ["Acme Corp", "Globex", "Initech", "Umbrella Health", "Stark Logistics", "Wayne Retail", "Hooli"];
  for (const p of ["ATL", "MKT"]) {
    const pid = P[p]; if (!pid) continue;
    const users = (await ctx.list(o, o.w(`/projects/${pid}/assignable-users`))).map((u) => u.id ?? u.userId);
    const labels = Object.values(state.labels[p] ?? {});
    const ms = (await ctx.list(o, o.w(`/projects/${pid}/milestones`))).filter((m) => m.state === "open").map((m) => m.id);
    // Only the base issues: the ones this out dir created, else the first N numbers (what the base plan makes).
    const baseIds = new Set((state.base?.[p]?.issues ?? []).filter(Boolean));
    const issues = (await ctx.issues(p)).filter((x) => (baseIds.size ? baseIds.has(x.id) : x.number <= (p === "ATL" ? 96 : 12)));
    let n = 0;
    for (const [i, is] of issues.entries()) {
      if (is.assigneeIds.length > 0 || (is.customFields ?? []).length > 0) { ctx.exists(); continue; }
      const pick = (arr, k) => arr[(i * 7 + k * 3) % arr.length];
      const assignees = i % 6 === 5 || !users.length ? [] : [...new Set([pick(users, 0), ...(i % 3 === 0 ? [pick(users, 1)] : []), ...(i % 5 === 0 ? [pick(users, 2)] : [])])];
      const lab = [...new Set([...is.labelIds, ...(labels.length && i % 2 === 0 ? [pick(labels, 1)] : []), ...(labels.length && i % 4 === 1 ? [pick(labels, 2)] : [])])];
      const cf = [];
      const add = (name, value) => { if (has(name)) cf.push({ fieldId: F[name].id, value }); };
      const full = i % 2 === 0;
      add("Story points", { decimal: ["1", "2", "3", "5", "8", "13", "0.5"][i % 7] });
      if ((full || i % 3 === 0) && has("Severity")) add("Severity", { ids: [F["Severity"].options[i % 4]] });
      if (full) {
        add("Customer", { text: customers[i % customers.length] });
        if (has("Platforms")) add("Platforms", { ids: [F["Platforms"].options[i % 5], F["Platforms"].options[(i + 2) % 5]] });
        add("Affected users", { integer: (i * 137) % 5000 });
        add("Regression", { boolean: i % 4 === 0 });
        add("Target date", { date: day((i % 40) - 10) });
        if (users.length) add("QA owner", { ids: [pick(users, 3)] });
      }
      if (i % 4 === 0) {
        if (users.length) add("Reviewers", { ids: [...new Set([pick(users, 4), pick(users, 5)])] });
        add("Design link", { text: `https://www.figma.com/file/demo${i}/atlas-${is.number}` });
        add("Deployed at", { dateTime: new Date(Date.now() - i * 3600e3 * 7).toISOString().replace(/\.\d+Z$/, "Z") });
        add("Acceptance notes", { text: `Given a signed-in user\nWhen they open ${is.title.toLowerCase()}\nThen it works within 200 ms and is accessible.` });
      }
      const body = { assigneeIds: assignees, labelIds: lab, customFields: cf };
      if (is.type !== "epic" && !is.milestoneId && i % 5 === 2 && ms.length) body.milestoneId = { value: pick(ms, 0) };
      if (!is.startDate && i % 7 === 3) body.startDate = { value: day(-(i % 10)) };
      if (!is.dueDate && i % 7 === 4) body.dueDate = { value: day(0) };
      if (!is.dueDate && i % 7 === 6) body.dueDate = { value: day(-(i % 9) - 1) };
      if (body.dueDate && is.startDate && body.dueDate.value < is.startDate) delete body.dueDate;
      if (await ctx.attempt(`enrich ${is.key}`, () => o.patch(o.w(`/issues/${is.id}`), body, { "If-Match": `"${is.version}"` }))) n++;
    }
    console.log(`  ${p} enriched ${n} of ${issues.length}`);
  }
}
