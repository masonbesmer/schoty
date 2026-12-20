// Epics: every childless epic gets four free issues as children; showcase issues join the "Checkout reliability" epic.
import { patch } from "../issues.mjs";

export default async function epics(ctx) {
  const { o, state } = ctx;
  const show = Object.values(state.show ?? {});
  for (const proj of ["ATL", "MKT"]) {
    const issues = await ctx.issues(proj);
    const epicList = issues.filter((x) => x.type === "epic");
    const free = issues.filter((x) => x.type !== "epic" && !x.parentId && !show.includes(x.id) && !(x.childCounts?.total > 0));
    let k = 0;
    for (const e of epicList) {
      if (issues.some((x) => x.parentId === e.id)) { ctx.exists(); continue; }
      for (const is of free.slice(k, k + 4)) await ctx.attempt(`parent ${is.key}->${e.key}`, () => patch(o, is.id, { parentId: { value: e.id } }));
      k += 4;
    }
  }
  const epic = state.show?.epic;
  if (!epic) { ctx.note("showcase epic missing (s5)"); return; }
  for (const s of ["fullflow", "rev1", "rev2", "blocker", "dup", "blocked"]) {
    if (!state.show[s]) continue;
    const is = await o.issue(state.show[s]);
    if (is.parentId) { ctx.exists(); continue; }
    await ctx.attempt(`epic child ${s}`, () => patch(o, is.id, { parentId: { value: epic } }));
  }
}
