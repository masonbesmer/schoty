// Milestones: past, current, future and closed ones in ATL and MKT; descriptions for the base Release 1.0/1.1.
import { day, etag } from "../lib.mjs";

export default async function milestones(ctx) {
  const { o, P } = ctx;
  const plan = {
    ATL: [
      { name: "Beta 0.9", description: "Private beta for design partners.", startDate: day(-60), targetDate: day(-21) },
      { name: "Sprint 41", description: "Two-week sprint focused on search quality.", startDate: day(-19), targetDate: day(-5) },
      { name: "Q3 hardening", description: "Security and reliability backlog burn-down.", startDate: day(-120), targetDate: day(-80), state: "closed" },
      { name: "Release 2.0", description: "Major release: new workflow engine, dashboards and agents.", startDate: day(10), targetDate: day(75) },
      { name: "Release 1.0", update: { description: "First general-availability release.", startDate: day(-30) } },
      { name: "Release 1.1", update: { description: "Follow-up release with polish and mobile parity.", startDate: day(14) } },
    ],
    MKT: [
      { name: "Spring campaign", description: "Landing pages and emails for the spring launch.", startDate: day(-90), targetDate: day(-40) },
      { name: "Site relaunch", description: "New marketing site on the design system.", startDate: day(-30), targetDate: day(-2) },
      { name: "Holiday promo", description: "Holiday offer pages and banners.", startDate: day(1), targetDate: day(20) },
      { name: "Brand refresh", description: "Logo and typography update, parked.", targetDate: day(-150), state: "closed" },
    ],
  };
  for (const [p, list] of Object.entries(plan)) {
    if (!P[p]) continue;
    const base = o.w(`/projects/${P[p]}/milestones`);
    const ms = await ctx.list(o, base);
    for (const m of list) {
      const cur = ms.find((x) => x.name === m.name);
      if (!cur && !m.update) { await ctx.attempt(`milestone ${m.name}`, () => o.post(base, { name: m.name, description: m.description, ...(m.startDate && { startDate: m.startDate }), targetDate: m.targetDate, state: m.state ?? "open" })); continue; }
      if (!cur) { ctx.note(`milestone ${p}/${m.name} missing (base data); not updated`); continue; }
      if (m.update && !cur.description) await ctx.attempt(`update ${m.name}`, async () => o.put(`${base}/${cur.id}`, { name: cur.name, targetDate: cur.targetDate, state: cur.state, ...m.update }, { "If-Match": (await etag(o, `${base}/${cur.id}`))["If-Match"] }));
      else ctx.exists();
    }
  }
  await ctx.refs();
}
