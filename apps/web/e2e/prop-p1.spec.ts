import { expect, test, type Page } from "@playwright/test";
import { base, login } from "./helpers.ts";

// Server proposals from the 2026-12-14 QA run, batch P1 (ADRs 0098, 0099): the inverse duplicate is refused, the
// Markdown export names milestone, parent and relations, a publication PUT needs `active`, and a workspace's audit log
// names an instance administrator who acted without joining.
test.describe.configure({ mode: "serial", timeout: 120_000 });

const run = Date.now().toString(36).slice(-6);

type Method = "GET" | "POST" | "PUT" | "PATCH" | "DELETE";

async function call<T>(page: Page, method: Method, path: string, body?: object, headers: Record<string, string> = {}, status = 200): Promise<T> {
  const response = await page.request.fetch(`/api/v2${path}`, { method, headers: { Origin: base, ...headers }, ...(body && { data: body }) });
  expect(response.status(), `${method} ${path}: ${await response.text()}`).toBe(status);
  return (response.status() === 204 ? undefined : await response.json()) as T;
}

async function etag(page: Page, path: string) {
  const response = await page.request.get(`/api/v2${path}`);
  expect(response.status(), path).toBe(200);
  return response.headers().etag ?? "";
}

type Issue = { id: string; key: string; title: string; version: number };

let projects = 0;

async function setup(page: Page) {
  projects += 1;
  const suffix = `${run}${String(projects)}`;
  await page.goto("/login");
  await login(page);
  await expect(page.getByRole("button", { name: /^Account: / }).first()).toBeAttached();
  const workspaces = (await call<{ items: { id: string; slug: string }[] }>(page, "GET", "/workspaces")).items;
  const workspace = workspaces.find((item) => item.slug === "workspace")?.id ?? workspaces[0]?.id ?? "";
  const project = (await call<{ id: string }>(page, "POST", `/workspaces/${workspace}/projects`,
    { slug: `prop1-${suffix}`, key: `P${suffix.toUpperCase()}`, name: `Proposals ${suffix}`, visibility: "private" }, {}, 201)).id;
  const issue = (title: string, extra: object = {}) => call<Issue>(page, "POST", `/workspaces/${workspace}/issues`,
    { projectId: project, title, ...extra }, { "Idempotency-Key": crypto.randomUUID() }, 201);
  return { workspace, project, issue };
}

test("A04-11: the inverse of a duplicate link is refused with a message that says why", async ({ page }) => {
  const { workspace, issue } = await setup(page);
  const original = await issue(`Original ${run}`);
  const copy = await issue(`Copy ${run}`);
  // Copy duplicates Original.
  await call(page, "POST", `/workspaces/${workspace}/issues/${copy.id}/relations`, { kind: "duplicates", issueId: original.id },
    { "If-Match": `"${String(copy.version)}"`, "Idempotency-Key": crypto.randomUUID() }, 201);

  // Original "Duplicates" Copy is the other way round.
  await page.goto(`/?workspace=${workspace}&issue=${original.key}`);
  const view = page.getByRole("region", { name: `${original.key} ${original.title}` });
  await expect(view).toBeVisible();
  await view.locator(".issue-tools").getByRole("button", { name: `Actions for ${original.key}` }).click();
  await page.getByRole("menuitem", { name: "Add relation…" }).click();
  const form = page.getByRole("dialog", { name: `Add relation: ${original.key}` }).locator("form.relation-form");
  await form.getByLabel("Relation").selectOption({ label: "Duplicates" });
  await form.getByRole("combobox", { name: "Issue" }).fill(copy.key.toLowerCase());
  await form.getByRole("option").filter({ has: page.locator(".select-detail", { hasText: new RegExp(`^${copy.key}$`, "iu") }) }).click();
  await form.getByRole("button", { name: "Add relation" }).click();
  await expect(form.getByRole("alert")).toContainText("already linked as duplicates the other way round");
  const relations = await call<{ items: { kind: string }[] }>(page, "GET", `/workspaces/${workspace}/issues/${original.id}/relations`);
  expect(relations.items.map((item) => item.kind)).toEqual(["duplicated-by"]);
});

test("A04-10: Download as Markdown names the milestone, the parent and the relations", async ({ page }) => {
  const { workspace, project, issue } = await setup(page);
  const milestone = await call<{ id: string }>(page, "POST", `/workspaces/${workspace}/projects/${project}/milestones`, { name: `Release ${run}` }, {}, 201);
  const epic = await issue(`Epic ${run}`);
  const blocker = await issue(`Blocker ${run}`);
  const child = await issue(`Child ${run}`, { parentId: epic.id, milestoneId: milestone.id });
  await call(page, "POST", `/workspaces/${workspace}/issues/${child.id}/relations`, { kind: "blocked-by", issueId: blocker.id },
    { "If-Match": `"${String(child.version)}"`, "Idempotency-Key": crypto.randomUUID() }, 201);

  await page.goto(`/?workspace=${workspace}&issue=${child.key}`);
  const view = page.getByRole("region", { name: `${child.key} ${child.title}` });
  await expect(view).toBeVisible();
  await view.locator(".issue-tools").getByRole("button", { name: `Actions for ${child.key}` }).click();
  const download = page.waitForEvent("download");
  await page.getByRole("menuitem", { name: "Download as Markdown" }).click();
  const file = await (await download).path();
  const { readFile } = await import("node:fs/promises");
  const text = await readFile(file, "utf8");
  expect(text).toContain(`- **Milestone:** Release ${run}\n`);
  expect(text).toContain(`- **Parent:** ${epic.key}: Epic ${run}\n`);
  expect(text).toContain(`\n## Relations\n\n- Blocked by ${blocker.key}: Blocker ${run}\n`);
});

test("A10-6: a publication PUT without active is refused and leaves a revoked board revoked", async ({ page }) => {
  const { workspace, project, issue } = await setup(page);
  const instance = await call<{ publicBoardsEnabled?: boolean }>(page, "GET", "/instance");
  test.skip(!instance.publicBoardsEnabled, "public boards are off on this server");
  const current = await call<{ publicBoards: string; name: string }>(page, "GET", `/workspaces/${workspace}`);
  if (current.publicBoards === "off") {
    await call(page, "PATCH", `/workspaces/${workspace}`, { name: current.name, publicBoards: "admins" }, { "If-Match": await etag(page, `/workspaces/${workspace}`) });
  }
  const listed = await issue(`Published ${run}`);
  const pubs = `/workspaces/${workspace}/projects/${project}/publications`;
  const created = await call<{ publication: { id: string; version: number } }>(page, "POST", pubs,
    { name: `Board ${run}`, layout: "list", fields: ["key"], issueIds: [listed.id] }, {}, 201);
  const path = `${pubs}/${created.publication.id}`;
  const body = { name: `Board ${run}`, layout: "list", fields: ["key"], issueIds: [listed.id], slug: null };
  await call(page, "PUT", path, { ...body, active: false }, { "If-Match": await etag(page, path) });
  // A rename that leaves active out is 422 and changes nothing.
  const refused = await call<{ code: string; fieldErrors: { field: string; code: string }[] }>(page, "PUT", path, { ...body, name: `Renamed ${run}` },
    { "If-Match": await etag(page, path) }, 422);
  expect(refused.code).toBe("invalid_publication");
  expect(refused.fieldErrors).toEqual([expect.objectContaining({ field: "active", code: "required" })]);
  const after = await call<{ active: boolean; name: string }>(page, "GET", path);
  expect(after).toEqual(expect.objectContaining({ active: false, name: `Board ${run}` }));
  // With active it works as before (the web always sends it: Revoke and Reactivate in v06.spec.ts).
  await call(page, "PUT", path, { ...body, active: true }, { "If-Match": await etag(page, path) });
});

test("A16-1: a workspace's audit log names an instance administrator who acted without joining", async ({ browser, page }) => {
  await page.goto("/login");
  await login(page);
  await expect(page.getByRole("button", { name: /^Account: / }).first()).toBeAttached();
  const me = await call<{ id: string; displayName: string }>(page, "GET", "/me");
  // A second workspace whose only other owner is Ana; the administrator then leaves it.
  const other = await call<{ id: string }>(page, "POST", "/workspaces", { slug: `audit-${run}`, name: `Audit ${run}` }, {}, 201);
  const { token } = await call<{ token: string }>(page, "POST", `/workspaces/${other.id}/invites`, { email: `ana-${run}@example.test`, role: "admin" }, {}, 201);
  const context = await browser.newContext({ baseURL: base, viewport: { width: 1280, height: 900 } });
  try {
    const ana = await context.newPage();
    expect((await ana.request.post(`/api/v2/workspaces/${other.id}/invites/redeem`, {
      headers: { Origin: base }, data: { token, displayName: `Ana ${run}`, password: "p1 audit fixture password only" },
    })).status()).toBe(201);
    const anaID = (await call<{ id: string }>(ana, "GET", "/me")).id;
    await call(page, "PATCH", `/workspaces/${other.id}/members/${anaID}`, { role: "owner" }, { "If-Match": await etag(page, `/workspaces/${other.id}`) });
    const project = await call<{ id: string }>(ana, "POST", `/workspaces/${other.id}/projects`,
      { slug: `doomed-${run}`, key: `X${run.toUpperCase()}`, name: `Doomed ${run}`, visibility: "private" }, {}, 201);
    await call(page, "DELETE", `/workspaces/${other.id}/members/${me.id}`, undefined, { "If-Match": await etag(page, `/workspaces/${other.id}`) }, 204);
    // Not a member any more, but an instance administrator may still delete the project (ADR 0082).
    await call(page, "DELETE", `/workspaces/${other.id}/projects/${project.id}`, undefined, {}, 204);

    const events = await call<{ items: { action: string; actorDisplayName?: string; actorInstanceAdmin?: boolean }[] }>(ana, "GET",
      `/workspaces/${other.id}/audit-events?action=project.deleted`);
    expect(events.items[0]).toEqual(expect.objectContaining({ actorDisplayName: me.displayName, actorInstanceAdmin: true }));

    await ana.goto(`/?workspace=${other.id}&settings=audit`);
    const section = ana.getByRole("region", { name: "Audit log" });
    const row = section.locator("tbody tr").filter({ hasText: "project.deleted" });
    await expect(row).toHaveCount(1);
    await expect(row.getByRole("cell").nth(1)).toContainText(me.displayName);
    await expect(row.getByRole("cell").nth(1)).toContainText("Instance administrator");
    // Ana, a member, is not marked.
    const created = section.locator("tbody tr").filter({ hasText: "project.created" });
    await expect(created.getByRole("cell").nth(1)).not.toContainText("Instance administrator");
  } finally {
    await context.close();
  }
});
