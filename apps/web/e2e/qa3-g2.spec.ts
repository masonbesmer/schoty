import { expect, test, type Page } from "@playwright/test";
import { base, login } from "./helpers.ts";

// Workspace archive fixes from the third 2026-12-15 QA run: a relates link whose older issue is a sub-issue imports
// (A12-1), the same archive imports twice with a service identity in it (A16-1), and the export and import panels
// point at each other (A17-2).
test.describe.configure({ mode: "serial", timeout: 150_000 });

const run = Date.now().toString(36).slice(-6);

async function call<T>(page: Page, method: "GET" | "POST" | "PATCH", path: string, body?: object, status = 200, headers: Record<string, string> = {}): Promise<T> {
  const response = await page.request.fetch(`/api/v2${path}`, {
    method, headers: { Origin: base, ...(method === "POST" && { "Idempotency-Key": crypto.randomUUID() }), ...headers }, ...(body && { data: body }),
  });
  expect(response.status(), `${method} ${path}: ${await response.text()}`).toBe(status);
  return await response.json() as T;
}

type Issue = { id: string; key: string; version: number; parentId?: string | null };

test("A12-1, A16-1, A17-2: an archive with a relates link to a sub-issue imports twice through Settings", async ({ page }) => {
  await page.goto("/login");
  await login(page);
  await expect(page.getByRole("button", { name: /^Account: / }).first()).toBeAttached();
  const workspaces = (await call<{ items: { id: string; slug: string }[] }>(page, "GET", "/workspaces")).items;
  const workspace = workspaces.find((item) => item.slug === "workspace")?.id ?? workspaces[0]?.id ?? "";
  const key = `R${run.toUpperCase()}`;
  const project = (await call<{ id: string }>(page, "POST", `/workspaces/${workspace}/projects`,
    { slug: `rel-${run}`, key, name: `Relates ${run}`, visibility: "private" }, 201)).id;
  // A, then B, then epic E; A goes under E and relates to B: the deeper issue has the lower id.
  const a = await call<Issue>(page, "POST", `/workspaces/${workspace}/issues`, { projectId: project, title: `A ${run}` }, 201);
  const b = await call<Issue>(page, "POST", `/workspaces/${workspace}/issues`, { projectId: project, title: `B ${run}` }, 201);
  const e = await call<Issue>(page, "POST", `/workspaces/${workspace}/issues`, { projectId: project, title: `E ${run}` }, 201);
  const moved = await call<Issue>(page, "PATCH", `/workspaces/${workspace}/issues/${a.id}`, { parentId: { value: e.id } }, 200, { "If-Match": `"${String(a.version)}"` });
  await call(page, "POST", `/workspaces/${workspace}/issues/${a.id}/relations`, { kind: "relates", issueId: b.id }, 201, { "If-Match": `"${String(moved.version)}"` });
  await call(page, "POST", `/workspaces/${workspace}/service-identities`, { name: `Archive bot ${run}` }, 201);

  await page.goto(`/?workspace=${workspace}&settings=data`);
  const exportPanel = page.getByRole("region", { name: "Export" });
  await expect(exportPanel).toContainText("Settings › Backups and import");
  const download = page.waitForEvent("download");
  await exportPanel.getByRole("button", { name: "Download archive" }).click();
  const archive = await (await download).path();

  await exportPanel.getByRole("link", { name: "Go to the import on this server" }).click();
  const panel = page.getByRole("region", { name: "Import a workspace" });
  await expect(panel).toContainText("Settings › Data");
  for (const copy of ["one", "two"]) {
    await panel.getByLabel("Archive").setInputFiles(archive);
    await panel.getByLabel("New workspace name").fill(`Relates ${copy} ${run}`);
    await panel.getByRole("button", { name: "Import" }).click();
    await expect(panel.getByRole("status")).toContainText(`Imported Relates ${copy} ${run}`, { timeout: 60_000 });
    const imported = (await call<{ items: { id: string; name: string }[] }>(page, "GET", "/workspaces")).items.find((item) => item.name === `Relates ${copy} ${run}`);
    expect(imported).toBeDefined();
    const path = `/workspaces/${imported?.id ?? ""}/issues`;
    const copiedA = await call<Issue>(page, "GET", `${path}/by-key/${a.key}`);
    const copiedE = await call<Issue>(page, "GET", `${path}/by-key/${e.key}`);
    expect(copiedA.parentId).toBe(copiedE.id);
    const relations = await call<{ items: { kind: string; issue: { key: string } }[] }>(page, "GET", `${path}/${copiedA.id}/relations`);
    expect(relations.items.map((item) => `${item.kind} ${item.issue.key}`)).toEqual([`relates ${b.key}`]);
  }

  await panel.getByRole("link", { name: "Go to the download for this workspace" }).click();
  await expect(page.getByRole("region", { name: "Export" }).getByRole("button", { name: "Download archive" })).toBeVisible();
});
