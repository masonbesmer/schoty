import { expect, test, type Page } from "@playwright/test";
import { base, login, projectAction, viewOptions } from "./helpers.ts";

// QA run 3, batch G5 (ADR 0129): CSV import focus and a new preview after an import, the Release dialog's singular,
// new labels in the workspace by default, and the Issues page pointing to Export CSV on a saved view.
test.describe.configure({ mode: "serial", timeout: 120_000 });

const run = Date.now().toString(36).slice(-6);

async function call<T>(page: Page, method: "GET" | "POST", path: string, body?: object, status = 200): Promise<T> {
  const response = await page.request.fetch(`/api/v4${path}`, {
    method, headers: { Origin: base, ...(method === "POST" && { "Idempotency-Key": crypto.randomUUID() }) }, ...(body && { data: body }),
  });
  expect(response.status(), `${method} ${path}: ${await response.text()}`).toBe(status);
  return await response.json() as T;
}

let workspace = "";
let project = "";

test.beforeEach(async ({ page }) => {
  await page.goto("/login");
  await login(page);
  await expect(page.getByRole("button", { name: /^Account: / }).first()).toBeAttached();
  if (project) return;
  const workspaces = (await call<{ items: { id: string; slug: string }[] }>(page, "GET", "/workspaces")).items;
  workspace = workspaces.find((item) => item.slug === "workspace")?.id ?? workspaces[0]?.id ?? "";
  project = (await call<{ id: string }>(page, "POST", `/workspaces/${workspace}/projects`,
    { slug: `qg5-${run}`, key: `QG${run.toUpperCase()}`.slice(0, 10), name: `Planning G5 ${run}`, visibility: "private" }, 201)).id;
});

test("A15-19, A08-3: focus stays on the file field and Preview; the same file previews again after an import", async ({ page }) => {
  await page.goto(`/?workspace=${workspace}&project=${project}&tab=issues`);
  await projectAction(page, "Import CSV");
  const region = page.getByRole("region", { name: "Import CSV" });
  const csv = ["Title,Description", `=Formula ${run},"- one\r\n- two"`].join("\r\n") + "\r\n";
  const file = region.getByLabel("CSV file");
  await file.focus();
  await file.setInputFiles({ name: "same.csv", mimeType: "text/csv", buffer: Buffer.from(csv) });
  await expect(region.getByRole("combobox", { name: "Import column Title as" })).toHaveAttribute("data-value", "title");
  await expect(file).toBeFocused();
  const preview = region.getByRole("button", { name: "Preview" });
  await preview.focus();
  await page.keyboard.press("Enter");
  const importButton = region.getByRole("button", { name: "Import 1 issue", exact: true });
  await expect(importButton).toBeEnabled();
  await expect(preview).toBeFocused();
  await page.keyboard.press("Tab");
  await expect(importButton).toBeFocused();
  await page.keyboard.press("Enter");
  const done = region.getByRole("status").filter({ hasText: "Imported 1 issue." });
  await expect(done).toBeVisible();
  await expect(done).toBeFocused();
  // The same file again: the browser fires no change event, Preview alone shows the new preview.
  await preview.click();
  await expect(region.getByText(/This file was already imported into/u)).toBeVisible();
  await expect(done).toHaveCount(0);
  await expect(region.getByRole("button", { name: "Import 1 issue again", exact: true })).toBeEnabled();
});

test("A08-4: one open issue reads singular in the Release dialog", async ({ page }) => {
  const milestone = await call<{ id: string }>(page, "POST", `/workspaces/${workspace}/projects/${project}/milestones`, { name: `Autumn ${run}` }, 201);
  await call(page, "POST", `/workspaces/${workspace}/issues`, { projectId: project, title: `Open ${run}`, milestoneId: milestone.id }, 201);
  await page.goto(`/?workspace=${workspace}&settings=projects&item=${project}`);
  await page.getByRole("navigation", { name: "Project settings" }).getByRole("link", { name: "Milestones", exact: true }).click();
  const item = page.getByRole("region", { name: "Milestones" }).getByRole("listitem", { name: `Autumn ${run}` });
  await item.getByRole("button", { name: "Release…" }).click();
  const dialog = page.getByRole("dialog", { name: `Release Autumn ${run}` });
  await expect(dialog).toContainText("1 issue is not done. It stays in the milestone and is listed as not included.");
});

test("A17-3: an administrator's new label goes to the workspace by default", async ({ page }) => {
  await page.goto(`/?workspace=${workspace}&page=labels`);
  const scope = page.getByRole("region", { name: "Labels" }).getByRole("combobox", { name: "In", exact: true });
  await expect(scope).toHaveAttribute("data-value", "");
  await expect(scope).toHaveText("Workspace (every project)");
  await expect(page.getByText("A workspace label is offered in every project")).toBeVisible();
});

test("A17-4: the Issues page's View options point to Export CSV on a saved view", async ({ page }) => {
  await page.goto(`/?workspace=${workspace}&project=${project}&tab=issues`);
  const options = await viewOptions(page);
  await expect(options.getByText("a saved view’s page has Export CSV")).toBeVisible();
});
