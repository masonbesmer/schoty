import { expect, test, type Page } from "@playwright/test";
import { base, login } from "./helpers.ts";

// Workspace archive fixes from the 2026-12-15 QA run (A12-1): a sub-issue whose parent was created after it and
// edited later survives Settings › Data › Download archive and Settings › Backups and import › Import.
test.describe.configure({ mode: "serial", timeout: 120_000 });

const run = Date.now().toString(36).slice(-6);

async function call<T>(page: Page, method: "GET" | "POST" | "PATCH", path: string, body?: object, status = 200, headers: Record<string, string> = {}): Promise<T> {
  const response = await page.request.fetch(`/api/v4${path}`, {
    method, headers: { Origin: base, ...(method === "POST" && { "Idempotency-Key": crypto.randomUUID() }), ...headers }, ...(body && { data: body }),
  });
  expect(response.status(), `${method} ${path}: ${await response.text()}`).toBe(status);
  return await response.json() as T;
}

type Issue = { id: string; key: string; version: number; parentId?: string | null };

test("A12-1: an archive with a sub-issue made before its edited parent imports with the parent link", async ({ page }) => {
  await page.goto("/login");
  await login(page);
  await expect(page.getByRole("button", { name: /^Account: / }).first()).toBeAttached();
  const workspaces = (await call<{ items: { id: string; slug: string }[] }>(page, "GET", "/workspaces")).items;
  const workspace = workspaces.find((item) => item.slug === "workspace")?.id ?? workspaces[0]?.id ?? "";
  const key = `T${run.toUpperCase()}`;
  const project = (await call<{ id: string }>(page, "POST", `/workspaces/${workspace}/projects`,
    { slug: `tree-${run}`, key, name: `Tree ${run}`, visibility: "private" }, 201)).id;
  // The child is created first, so its id sorts before its parent's.
  const child = await call<Issue>(page, "POST", `/workspaces/${workspace}/issues`, { projectId: project, title: `Child ${run}` }, 201);
  const parent = await call<Issue>(page, "POST", `/workspaces/${workspace}/issues`, { projectId: project, title: `Parent ${run}` }, 201);
  await call(page, "PATCH", `/workspaces/${workspace}/issues/${child.id}`, { parentId: { value: parent.id } }, 200, { "If-Match": `"${String(child.version)}"` });
  await call(page, "PATCH", `/workspaces/${workspace}/issues/${parent.id}`, { title: `Parent ${run} (edited)` }, 200, { "If-Match": `"${String(parent.version)}"` });

  await page.goto(`/?workspace=${workspace}&settings=data`);
  const download = page.waitForEvent("download");
  await page.getByRole("button", { name: "Download archive" }).click();
  const archive = await (await download).path();

  await page.getByRole("link", { name: "Backups and import" }).click();
  const panel = page.getByRole("region", { name: "Import a workspace" });
  await panel.getByLabel("Archive").setInputFiles(archive);
  await panel.getByLabel("New workspace name").fill(`Tree import ${run}`);
  await panel.getByRole("button", { name: "Import" }).click();
  await expect(panel.getByRole("status")).toContainText(`Imported Tree import ${run}`, { timeout: 60_000 });

  const imported = (await call<{ items: { id: string; name: string }[] }>(page, "GET", "/workspaces")).items.find((item) => item.name === `Tree import ${run}`);
  expect(imported).toBeDefined();
  const copiedParent = await call<Issue>(page, "GET", `/workspaces/${imported?.id ?? ""}/issues/by-key/${parent.key}`);
  const copiedChild = await call<Issue>(page, "GET", `/workspaces/${imported?.id ?? ""}/issues/by-key/${child.key}`);
  expect(copiedParent.id).not.toBe(parent.id);
  expect(copiedChild.parentId).toBe(copiedParent.id);
});
