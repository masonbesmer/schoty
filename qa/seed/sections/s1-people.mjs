// People: 8 workspace members over every role, project grants, pending invitations, accounts.txt.
import fs from "node:fs";
import path from "node:path";
import { Client, PEOPLE, PEOPLE_PASSWORD, etag } from "../lib.mjs";

export default async function people(ctx) {
  const { o, P } = ctx;
  await o.reauth();
  const members = await ctx.list(o, o.w("/members"));
  for (const p of PEOPLE) {
    if (members.some((x) => x.email === p.email)) { ctx.exists(); continue; }
    await ctx.attempt(`invite ${p.email}`, async () => {
      const inv = await o.post(o.w("/invites"), { email: p.email, role: p.role === "owner" ? "admin" : p.role });
      const c = new Client(ctx.env, p.key);
      return c.post(o.w("/invites/redeem"), { token: inv.token, displayName: p.name, password: PEOPLE_PASSWORD });
    });
  }
  const now = await ctx.list(o, o.w("/members"));
  for (const p of PEOPLE) {
    const m = now.find((x) => x.email === p.email); if (!m) continue;
    if (m.role !== p.role) await ctx.attempt(`role ${p.key}`, async () => o.patch(o.w(`/members/${m.userId}`), { role: p.role }, { "If-Match": (await etag(o, o.w("")))["If-Match"] }));
    for (const [proj, role] of Object.entries(p.grants)) {
      if (!P[proj]) continue;
      const grants = await ctx.list(o, o.w(`/projects/${P[proj]}/grants`));
      const g = grants.find((x) => x.userId === m.userId);
      if (g?.role === role) { ctx.exists(); continue; }
      await ctx.attempt(`grant ${p.key} ${proj}`, async () => {
        const tag = { "If-Match": await ctx.projectTag(proj) };
        return g ? o.patch(o.w(`/projects/${P[proj]}/grants/${g.id}`), { role }, tag) : o.post(o.w(`/projects/${P[proj]}/grants`), { userId: m.userId, role }, tag);
      });
    }
  }
  const invites = await ctx.list(o, o.w("/invites"));
  for (const [email, role] of [["new.hire@example.test", "member"], ["design.contractor@example.test", "guest"]]) {
    if (invites.some((i) => i.email === email)) ctx.exists();
    else await ctx.attempt(`pending invite ${email}`, () => o.post(o.w("/invites"), { email, role }));
  }
  const ainv = await ctx.list(o, "/admin/invites");
  if (ainv.some((i) => i.email === "instance.guest@example.test")) ctx.exists();
  else await ctx.attempt("pending instance invite", () => o.post("/admin/invites", { email: "instance.guest@example.test" }));
  const ow = ctx.env.owner;
  fs.writeFileSync(path.join(ctx.env.out, "accounts.txt"), [
    `# Schoty fixture accounts for ${ctx.env.url} (seed kit). Test-only values.`,
    ow.passwordFromFile ? `owner: ${ow.email} (password from --owner-password-file)` : `${ow.email}\t${ow.password}\t${o.me.displayName} (workspace owner, instance admin)`,
    ...PEOPLE.map((p) => `${p.email}\t${PEOPLE_PASSWORD}\t${p.name} (workspace ${p.role}; ${Object.entries(p.grants).map(([k, v]) => `${k}:${v}`).join(", ") || "no project grants"})`),
    "Pending invitations (not redeemed): new.hire@example.test (member), design.contractor@example.test (guest), instance.guest@example.test (instance)",
  ].join("\n") + "\n");
  await ctx.refs();
}
