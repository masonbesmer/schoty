import { expect, test, type Page } from "@playwright/test";
import { base, login } from "./helpers.ts";

// Fixes from the 2026-12-15 QA run, batch F1 (ADR 0114): a project move into a closed workflow follows its rules
// (A07-1), a bulk edit says which changes each issue got (A07-3), an open workflow with a restricted transition list
// is flagged in Settings › Workflows (A13-1).
test.describe.configure({ mode: "serial", timeout: 120_000 });

const run = Date.now().toString(36).slice(-6);

async function call<T>(page: Page, method: "GET" | "POST" | "PUT", path: string, body?: object, headers: Record<string, string> = {}, status = 200): Promise<T> {
  const response = await page.request.fetch(`/api/v4${path}`, { method, headers: { Origin: base, ...headers }, ...(body && { data: body }) });
  expect(response.status(), `${method} ${path}: ${await response.text()}`).toBe(status);
  return await response.json() as T;
}
const once = () => ({ "Idempotency-Key": crypto.randomUUID() });
const statuses = [["backlog", "Backlog"], ["todo", "To do"], ["active", "In progress"], ["done", "Done"], ["canceled", "Canceled"]]
  .map(([id = "", name]) => ({ id, name, category: id, color: "#456789" }));

async function setup(page: Page) {
  await page.goto("/login");
  await login(page);
  await expect(page.getByRole("button", { name: /^Account: / }).first()).toBeAttached();
  const workspaces = (await call<{ items: { id: string; slug: string }[] }>(page, "GET", "/workspaces")).items;
  return workspaces.find((item) => item.slug === "workspace")?.id ?? workspaces[0]?.id ?? "";
}

async function project(page: Page, workspace: string, slug: string, key: string, name: string) {
  return (await call<{ id: string }>(page, "POST", `/workspaces/${workspace}/projects`, { slug, key, name, visibility: "private" }, {}, 201)).id;
}

/** Publishes a workflow (closed when it has rules, ADR 0097) and returns its id. */
async function workflow(page: Page, workspace: string, name: string, transitions: object[]) {
  const flow = await call<{ id: string }>(page, "POST", `/workspaces/${workspace}/workflows`, { name, definition: { initialStatus: "backlog", statuses, transitions } }, once(), 201);
  const path = `/workspaces/${workspace}/workflows/${flow.id}`;
  const { previewToken } = await call<{ previewToken: string }>(page, "POST", `${path}/preview`, { mappings: [] }, { "If-Match": "\"1\"" });
  await call(page, "POST", `${path}/publish`, { mappings: [], previewToken }, { "If-Match": "\"1\"", ...once() });
  return flow.id;
}

/** A project whose Task type follows a closed workflow: Ship (To do → Done) needs the Resolution field. */
async function gated(page: Page, workspace: string, suffix: string) {
  const etag = async (id: string) => (await page.request.get(`/api/v4/workspaces/${workspace}/projects/${id}`)).headers().etag ?? "";
  const gate = await project(page, workspace, `gate-${suffix}-${run}`, `G${suffix.toUpperCase()}${run.toUpperCase()}`, `Gate ${suffix} ${run}`);
  const field = await call<{ id: string }>(page, "POST", `/workspaces/${workspace}/fields`, { name: `Resolution ${suffix} ${run}`, kind: "short-text", active: true }, {}, 201);
  await call(page, "PUT", `/workspaces/${workspace}/projects/${gate}/issue-types/task`, { active: true, fields: [{ fieldId: field.id, required: false }] }, { "If-Match": await etag(gate) });
  const flow = await workflow(page, workspace, `Gated ${suffix} ${run}`, [
    { id: crypto.randomUUID(), name: "Plan", from: "backlog", to: "todo" },
    { id: crypto.randomUUID(), name: "Ship", from: "todo", to: "done", validator: { kind: "field-required", fieldId: field.id } },
  ]);
  await call(page, "PUT", `/workspaces/${workspace}/projects/${gate}/issue-types/task/workflow`, { workflowId: flow, version: 1 }, { "If-Match": await etag(gate) });
  return gate;
}

test("A07-1: moving a Done issue into a closed workflow whose rules it does not meet is refused readably", async ({ page }) => {
  const workspace = await setup(page);
  const gate = await gated(page, workspace, "m");
  const ops = await project(page, workspace, `free-${run}`, `F${run.toUpperCase()}`, `Free ${run}`);
  const issue = await call<{ id: string; key: string; version: number }>(page, "POST", `/workspaces/${workspace}/issues`, { projectId: ops, title: `Walk around ${run}` }, once(), 201);
  await call(page, "POST", `/workspaces/${workspace}/issues/${issue.id}/transition`, { toStatus: "done" }, { "If-Match": `"${String(issue.version)}"`, ...once() });

  await page.goto(`/?workspace=${workspace}&project=${ops}&tab=issues&issue=${issue.key}`);
  await page.locator(".issue-head").getByRole("button", { name: `Actions for ${issue.key}` }).click();
  await page.getByRole("menuitem", { name: "Move to project…" }).click();
  const move = page.getByRole("dialog", { name: `Move to project: ${issue.key}` });
  await move.getByRole("combobox", { name: "Project" }).click();
  await page.getByRole("listbox", { name: "Project" }).getByRole("option", { name: `Gate m ${run}` }).click();
  const gateKey = `GM${run.toUpperCase()}`;
  await expect(move.getByRole("status")).toContainText("keeps the status Done");
  await move.getByRole("button", { name: `Move to ${gateKey}` }).click();
  await expect(move.getByRole("alert")).toHaveText(`${gateKey}’s Task workflow doesn’t let ${issue.key} arrive in Done: a required field is empty. `
    + `Change its status here first, then move it and continue with ${gateKey}’s transitions.`);
  const stored = await call<{ projectId: string; status: string }>(page, "GET", `/workspaces/${workspace}/issues/${issue.id}`);
  expect(stored).toMatchObject({ projectId: ops, status: "done" });
  expect(gate).toBeTruthy();
});

test("A07-3: a bulk edit says the issues whose status change failed got none of the changes", async ({ page }) => {
  const workspace = await setup(page);
  const gate = await gated(page, workspace, "b");
  const keys: string[] = [];
  for (const title of [`Bulk one ${run}`, `Bulk two ${run}`]) {
    const issue = await call<{ id: string; key: string; version: number }>(page, "POST", `/workspaces/${workspace}/issues`, { projectId: gate, title }, once(), 201);
    // To do, where Ship to Done needs the empty Resolution field (and the group is expanded).
    await call(page, "POST", `/workspaces/${workspace}/issues/${issue.id}/transition`, { toStatus: "todo" }, { "If-Match": `"${String(issue.version)}"`, ...once() });
    keys.push(issue.key);
  }
  await page.goto(`/?workspace=${workspace}&project=${gate}&tab=issues`);
  for (const key of keys) await page.getByLabel(`Select ${key}`, { exact: true }).check();
  const bar = page.getByRole("region", { name: "Bulk edit" });
  await bar.getByLabel("Set priority").selectOption("urgent");
  await bar.getByRole("combobox", { name: "Move to status" }).click();
  await page.getByRole("listbox", { name: "Move to status" }).getByRole("option", { name: "Done", exact: true }).click();
  await expect(bar).toContainText("Not applied yet: Priority: Urgent; Status: Done.");
  await bar.getByRole("button", { name: "Apply to 2 issues" }).click();
  const result = page.getByRole("status").filter({ hasText: "Updated 0 of 2." });
  await expect(result).toContainText("These issues got none of the changes, since an issue takes all of them or none:");
  await expect(result.getByRole("listitem")).toHaveCount(2);
  await expect(result).toContainText("Failed issues stay selected: to make the other changes, apply them again without the status.");
  await expect(bar).toContainText("2 selected");
  await bar.getByLabel("Set priority").selectOption("urgent");
  await bar.getByRole("button", { name: "Apply to 2 issues" }).click();
  await expect(page.getByRole("status").filter({ hasText: "Updated 2 of 2." })).toContainText("Applied: Priority: Urgent.");
});

test("A13-1: Settings › Workflows flags an open workflow whose transitions do not join every pair of statuses", async ({ page }) => {
  const workspace = await setup(page);
  const flow = await workflow(page, workspace, `Restricted ${run}`, [
    { id: crypto.randomUUID(), name: "Plan", from: "backlog", to: "todo" },
    { id: crypto.randomUUID(), name: "Start", from: "todo", to: "active" },
  ]);
  await page.goto(`/?workspace=${workspace}&settings=workflows&item=${flow}`);
  await expect(page.getByRole("heading", { name: `Restricted ${run}` })).toBeVisible();
  await expect(page.getByRole("checkbox", { name: /^Open transitions/u })).toBeChecked();
  const note = page.getByRole("note").filter({ hasText: "Open transitions are on, so issues can also move between statuses that no transition below joins." });
  await expect(note).toBeVisible();
  // The checkbox follows the saved setting, so click and wait for it rather than uncheck().
  await page.getByRole("checkbox", { name: /^Open transitions/u }).click();
  await expect(page.getByRole("checkbox", { name: /^Open transitions/u })).not.toBeChecked();
  await expect(note).toHaveCount(0);
});
