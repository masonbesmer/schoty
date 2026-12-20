// Releases: finished issues moved into Beta 0.9 (ATL) and Spring campaign (MKT), then both milestones released with notes.
import { etag } from "../lib.mjs";
import { patch } from "../issues.mjs";

export default async function release(ctx) {
  const { o, P, state } = ctx;
  for (const [proj, ms, rel] of [["ATL", "Beta 0.9", { releaseName: "v0.9.0", releaseNotes: "Private beta for design partners.\n\nHighlights: faster boards, SSO for partners, issue relations. Fixes: time zones in reports, CSV formula escaping." }], ["MKT", "Spring campaign", { releaseName: "Spring campaign", releaseNotes: "Four landing pages, the new pricing page and the spring email series." }]]) {
    const id = state.milestones[`${proj}:${ms}`];
    if (!id || !P[proj]) { ctx.note(`milestone ${proj}/${ms} missing`); continue; }
    const base = o.w(`/projects/${P[proj]}/milestones/${id}`);
    const m = await o.get(base);
    if (m.state !== "open") { ctx.exists(); continue; }
    const done = (await ctx.issues(proj)).filter((x) => ["done", "canceled"].includes(x.status) && x.type !== "epic").slice(0, proj === "ATL" ? 8 : 3);
    for (const is of done) await ctx.attempt(`milestone ${is.key}`, () => patch(o, is.id, { milestoneId: { value: id } }));
    await ctx.attempt(`release ${ms}`, async () => o.post(`${base}/release`, rel, { "If-Match": (await etag(o, base))["If-Match"] }));
  }
}
