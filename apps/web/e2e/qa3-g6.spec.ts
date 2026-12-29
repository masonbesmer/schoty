import { expect, test, type Page } from "@playwright/test";
import { base, login, moveCard, viewOptions } from "./helpers.ts";

// QA fix run 3 (2026-12-15), batch G6: automation run history and board focus. An open automation rule fits a phone
// (A15-20); cancelling a run keeps focus and closes its waiting step (A15-21, A10-2); View options and Card properties keep
// focus while they save (A15-16); a card moved into a column that hides it gives focus to the column and says so (A06-1).
test.describe.configure({ mode: "serial", timeout: 180_000 });

const run = Date.now().toString(36).slice(-6);

type Issue = { id: string; key: string; version: number };

async function call<T>(page: Page, method: "GET" | "POST" | "PATCH", path: string, body?: object, status = 200, headers: Record<string, string> = {}): Promise<T> {
  const response = await page.request.fetch(`/api/v4${path}`, {
    method, headers: { Origin: base, ...(method === "POST" && { "Idempotency-Key": crypto.randomUUID() }), ...headers }, ...(body && { data: body }),
  });
  expect(response.status(), `${method} ${path}: ${await response.text()}`).toBe(status);
  return await response.json() as T;
}

let workspace = "";
let project = "";

async function signIn(page: Page) {
  await page.goto("/login");
  await login(page);
  await expect(page.getByRole("button", { name: /^Account: / }).first()).toBeAttached();
  if (workspace) return;
  const workspaces = (await call<{ items: { id: string; slug: string }[] }>(page, "GET", "/workspaces")).items;
  workspace = workspaces.find((item) => item.slug === "workspace")?.id ?? workspaces[0]?.id ?? "";
  project = (await call<{ id: string }>(page, "POST", `/workspaces/${workspace}/projects`,
    { slug: `g6-${run}`, key: `G${run.toUpperCase()}`, name: `Focus ${run}`, visibility: "workspace" }, 201)).id;
}

const issue = (page: Page, title: string, extra: object = {}) =>
  call<Issue>(page, "POST", `/workspaces/${workspace}/issues`, { projectId: project, title, ...extra }, 201);
const transition = (page: Page, item: Issue, status: string) =>
  call<Issue>(page, "POST", `/workspaces/${workspace}/issues/${item.id}/transition`, { toStatus: status }, 200, { "If-Match": `"${String(item.version)}"` });

test("A15-20, A15-21, A10-2: an open rule fits a phone; cancelling a retried run keeps focus and closes its waiting step", async ({ page }) => {
  await signIn(page);
  const rules = `/workspaces/${workspace}/projects/${project}/automations`;
  const name = `Unreachable ${run}`;
  const rule = await call<{ id: string; version: number }>(page, "POST", rules, { name, draft: { schemaVersion: 1, trigger: { type: "issue.created" },
    nodes: [{ id: "out", type: "action", action: { type: "webhook", url: `https://no-such-host-with-a-long-name-${run}.invalid/a/long/path/hook` } }],
    edges: [{ from: "trigger", to: "out" }] } }, 201);
  const published = await call<{ version: number }>(page, "POST", `${rules}/${rule.id}/publish`, undefined, 200, { "If-Match": `"${String(rule.version)}"` });
  await call(page, "POST", `${rules}/${rule.id}/state`, { enabled: true }, 200, { "If-Match": `"${String(published.version)}"` });
  await issue(page, `Hook ${run}`);

  await page.setViewportSize({ width: 375, height: 812 });
  await page.goto(`/?workspace=${workspace}&settings=projects&item=${project}`);
  await page.getByRole("navigation", { name: "Project settings" }).getByRole("link", { name: "Automations", exact: true }).click();
  const panel = page.getByRole("region", { name: "Automations" });
  const runs = panel.getByRole("table");
  await expect(async () => {
    await page.reload();
    await page.getByRole("navigation", { name: "Project settings" }).getByRole("link", { name: "Automations", exact: true }).click();
    await panel.getByRole("listitem", { name }).getByRole("button", { name: "Open" }).click();
    await expect(runs).toContainText(/Step out, attempt \d of 5: webhook failed: the destination could not be reached; retrying\./u, { timeout: 3_000 });
  }).toPass({ timeout: 60_000 });
  // A15-20: nothing widens the page; the rule's "…" with Delete in it is on screen.
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(375);
  const remove = panel.getByRole("button", { name: /^More actions for /u });
  const box = await remove.boundingBox();
  expect(box && box.x >= 0 && box.x + box.width <= 375).toBe(true);

  // A15-21: Cancel by keyboard; focus goes to the run's status, which says Canceled. A10-2: the step is canceled too.
  await runs.getByRole("button", { name: "Cancel" }).first().focus();
  await page.keyboard.press("Enter");
  await expect(runs.getByRole("cell", { name: /^Canceled/u }).first()).toBeFocused();
  await expect(runs).toContainText("Step 1: Send webhook: canceled");
  await expect(runs).not.toContainText("Step 1: Send webhook: waiting");
  await page.setViewportSize({ width: 1280, height: 800 });
});

test("A15-16: View options and Card properties keep focus on the control just changed", async ({ page }) => {
  await signIn(page);
  await page.goto(`/?workspace=${workspace}&project=${project}`);
  const options = await viewOptions(page);
  const released = options.getByRole("checkbox", { name: "Also hide those of released milestones" });
  await released.focus();
  await page.keyboard.press("Space");
  await expect(page.getByText("Done and Canceled issues in a released milestone are hidden.")).toBeVisible();
  await expect(released).toBeChecked();
  await expect(released).toBeFocused();
  const age = options.getByLabel("Hide Done and Canceled");
  await age.focus();
  await age.selectOption("7");
  await expect(page.getByText("Done and Canceled issues closed more than 7 days ago or in a released milestone are hidden.")).toBeVisible();
  await expect(age).toBeFocused();
  await age.selectOption("");
  await expect(page.getByText("Done and Canceled issues in a released milestone are hidden.")).toBeVisible();
  await page.keyboard.press("Escape");

  await page.getByRole("button", { name: "Card properties" }).click();
  const props = page.getByRole("dialog", { name: "Card properties" });
  const first = props.getByRole("switch").first();
  const was = await first.isChecked();
  await first.focus();
  await page.keyboard.press("Space");
  await expect(first).toBeChecked({ checked: !was });
  await expect(first).toBeFocused();
  // Restore defaults stays focused although nothing is left to restore.
  const restore = props.getByRole("button", { name: "Restore defaults" });
  // The controls ignore input while the switch above is still saving.
  await expect(restore).toHaveAttribute("aria-disabled", "false");
  await restore.focus();
  await page.keyboard.press("Enter");
  await expect(first).toBeChecked({ checked: was });
  await expect(restore).toBeFocused();
  await expect(restore).toHaveAttribute("aria-disabled", "true");
  await page.keyboard.press("Escape");
});

test("A06-1: a card moved into a column that hides it gives focus to that column and says it is hidden", async ({ page }) => {
  await signIn(page);
  const milestone = await call<{ id: string }>(page, "POST", `/workspaces/${workspace}/projects/${project}/milestones`, { name: `Rel ${run}` }, 201);
  const alpha = await transition(page, await issue(page, `Alpha ${run}`, { milestoneId: milestone.id }), "todo");
  const bravo = await transition(page, await issue(page, `Bravo ${run}`, { milestoneId: milestone.id }), "todo");
  await call(page, "POST", `/workspaces/${workspace}/projects/${project}/milestones/${milestone.id}/release`, { releaseName: `v${run}` }, 200, { "If-Match": "\"1\"" });
  await page.goto(`/?workspace=${workspace}&project=${project}`);
  // The previous journey left "Also hide those of released milestones" on.
  await expect(page.getByText("Done and Canceled issues in a released milestone are hidden.")).toBeVisible();
  const status = page.locator("#board-help ~ [role=status]");

  // Move… into Done.
  await moveCard(page, alpha.key);
  const dialog = page.getByRole("dialog");
  await dialog.getByRole("combobox", { name: "Column" }).click();
  await page.getByRole("listbox", { name: "Column" }).getByRole("option", { name: "Done", exact: true }).click();
  await dialog.getByRole("button", { name: "Move card" }).click();
  await expect(page.locator(`[data-issue="${alpha.id}"]`)).toHaveCount(0);
  await expect(status).toHaveText(`Moved ${alpha.key} to Done. It is no longer shown on this board. Done and Canceled issues in a released milestone are hidden.`);
  await expect(page.getByRole("heading", { name: /^Done/u })).toBeFocused();

  // Alt+Arrow from In progress into Done.
  const card = page.locator(`[data-issue="${bravo.id}"] .card-link`);
  const columns = page.getByRole("region", { name: "Board columns" });
  await expect(columns).toHaveAttribute("aria-busy", "false");
  await card.focus();
  await page.keyboard.press("Alt+ArrowRight");
  await expect(status).toHaveText(`Moved ${bravo.key} to In progress.`);
  await expect(card).toBeFocused();
  // The board takes the next move once the answer is drawn; it is read again after that (ADR 0190 §4).
  await expect(columns).toHaveAttribute("aria-busy", "false");
  await page.keyboard.press("Alt+ArrowRight");
  await expect(page.locator(`[data-issue="${bravo.id}"]`)).toHaveCount(0);
  await expect(status).toContainText(`Moved ${bravo.key} to Done. It is no longer shown on this board.`);
  await expect(page.getByRole("heading", { name: /^Done/u })).toBeFocused();
});
