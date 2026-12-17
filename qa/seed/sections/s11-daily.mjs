// A daily recurrence whose first occurrence is a few minutes after the kit runs, so the scheduler makes an issue live.
import { doc, p, tasks } from "../docs.mjs";

export default async function daily(ctx) {
  const { o, P } = ctx;
  if (!P.ATL) return;
  const base = o.w(`/projects/${P.ATL}/templates`);
  let tpl = (await ctx.list(o, base)).find((x) => x.name === "Daily standup notes");
  if (tpl) ctx.exists();
  else tpl = await ctx.attempt("template Daily standup notes", () => o.post(base, { name: "Daily standup notes", type: "task", title: "Standup notes", priority: "low", assigneeIds: [o.me.id], description: doc(p("Yesterday / today / blockers."), tasks(["Post notes", false])), dueOffsetDays: 0 }));
  if (!tpl) return;
  const recs = await ctx.list(o, o.w(`/projects/${P.ATL}/recurrences`));
  if (recs.some((r) => r.templateId === tpl.id)) { ctx.exists(); return; }
  const at = new Date(Date.now() + 3 * 60e3);
  const time = `${String(at.getUTCHours()).padStart(2, "0")}:${String(at.getUTCMinutes()).padStart(2, "0")}`;
  await ctx.attempt("daily recurrence", () => o.post(o.w(`/projects/${P.ATL}/recurrences`), { templateId: tpl.id, frequency: "daily", interval: 1, startDate: at.toISOString().slice(0, 10), time, timeZone: "UTC" }));
}
