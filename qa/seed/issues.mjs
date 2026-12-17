// Issue helpers shared by the sections (transitions, comments, attachments, relations).
import { sha256 } from "./lib.mjs";

/** Walks the issue through the listed status ids, skipping ones it is already in or that its workflow lacks. */
export async function transitionTo(c, id, path) {
  for (const target of path) {
    const is = await c.issue(id);
    if (is.status === target) continue;
    const tr = await c.get(c.w(`/issues/${id}/transitions`));
    if (tr.statuses && !tr.statuses.some((s) => s.id === target)) continue;
    const pick = tr.items.find((x) => x.to === target);
    const body = pick ? { transitionId: pick.id } : { toStatus: target };
    await c.post(c.w(`/issues/${id}/transition`), { ...body, acknowledgedWarnings: ["blocked"] }, { "If-Match": `"${is.version}"` });
  }
  return true;
}
const rank = { backlog: 0, todo: 1, active: 2, done: 3, canceled: 3 };
/** Moves an issue to a status of the given category one allowed transition at a time (port of runSeed moveTo). */
export async function moveToCategory(c, issue, target) {
  let current = issue;
  for (let step = 0; step < 6; step++) {
    const page = await c.get(c.w(`/issues/${current.id}/transitions`));
    const category = (status) => page.statuses?.find((s) => s.id === status)?.category;
    if (category(current.status) === target) return true;
    const options = page.items.map((item) => ({ item, category: category(item.to) }));
    const pick = options.find((o) => o.category === target)
      ?? options.filter((o) => o.category && o.category !== "canceled" && rank[o.category] > rank[category(current.status) ?? "backlog"])
        .sort((a, b) => rank[b.category] - rank[a.category])[0];
    if (!pick) return false;
    current = await c.post(c.w(`/issues/${current.id}/transition`), { transitionId: pick.item.id, acknowledgedWarnings: ["blocked"] }, { "If-Match": `"${current.version}"` });
  }
  return false;
}
export async function comment(c, id, body, parentId) {
  return c.post(c.w(`/issues/${id}/comments`), { body, ...(parentId && { parentId }) }, await c.ifMatch(id));
}
export async function attach(c, id, name, bytes) {
  const r = await c.post(c.w(`/issues/${id}/attachments/initiate`), { name, byteSize: bytes.length, sha256: sha256(bytes) }, await c.ifMatch(id));
  const put = await c.call("PUT", c.w(`/issues/${id}/attachments/${r.id}/content`), new Uint8Array(bytes), { "Content-Type": "application/octet-stream", "If-Match": `"${r.version}"` });
  return c.post(c.w(`/issues/${id}/attachments/${r.id}/complete`), undefined, { "If-Match": `"${put.version}"` });
}
export async function relate(c, from, kind, to) {
  return c.post(c.w(`/issues/${from}/relations`), { kind, issueId: to }, await c.ifMatch(from));
}
export async function patch(c, id, body) { return c.patch(c.w(`/issues/${id}`), body, await c.ifMatch(id)); }
export async function create(c, body) { return c.post(c.w("/issues"), body); }

/** Plain text of a rich-text document (for matching existing comments). */
export const docText = (node) => (node == null ? "" : typeof node === "string" ? node : (node.text ?? "") + (node.attrs?.label ?? "") + (node.content ?? []).map(docText).join(""));
/** Comments the issue already has, by author and text (to skip re-creating them when the out dir's state is gone). */
export async function hasComment(c, id, authorId, body, parentId) {
  const want = docText(body).slice(0, 15);
  const items = (await c.get(c.w(`/issues/${id}/comments?limit=100${parentId ? `&parentId=${parentId}` : ""}`))).items ?? [];
  const found = items.find((x) => (x.authorId ?? authorId) === authorId && docText(x.body).slice(0, 15) === want);
  return found && { id: found.id, existing: true };
}
export async function hasRelation(c, from, to) {
  const items = (await c.get(c.w(`/issues/${from}/relations`))).items ?? [];
  return items.some((x) => [x.issueId, x.otherIssueId, x.toIssueId, x.issue?.id, x.other?.id, x.target?.id].includes(to));
}
export async function hasAttachment(c, id, name) {
  const items = (await c.get(c.w(`/issues/${id}/attachments`))).items ?? [];
  return items.some((x) => x.name === name);
}
