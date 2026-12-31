import { expect, test, type Page } from "@playwright/test";
import { base, login, viewOptions } from "./helpers.ts";

// QA proposals batch 5 (2026-12-14): created-in-backlog notice on the board (A17-17), hiding old closed cards (A17-12, ADR 0112),
// changed fields in the activity (A17-16, ADR 0111), the safe action focused in delete dialogs (A15-10), issues waiting for
// the caller's approval (A07-7, ADR 0113). Bulk Apply (A17-19) is covered by v02.spec.ts.
test.describe.configure({ mode: "serial", timeout: 120_000 });

const run = Date.now().toString(36).slice(-6);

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
    { slug: `p5-${run}`, key: `P${run.toUpperCase()}`, name: `Batch ${run}`, visibility: "private" }, 201)).id;
}

test("A17-17: an issue created from the board says it went to the backlog and moves to the board from the notice", async ({ page }) => {
  await signIn(page);
  await page.goto(`/?workspace=${workspace}&project=${project}`);
  await page.getByRole("button", { name: /^New issue/u }).first().click();
  const create = page.getByRole("dialog", { name: /^New issue/u });
  await create.getByLabel("Title").fill(`From the board ${run}`);
  await create.getByRole("button", { name: "Create issue" }).click();
  // Creating opens the new issue; the note waits on the board behind it.
  await expect(page).toHaveURL(/[?&]issue=/u);
  await page.getByRole("button", { name: "Close issue", exact: true }).click();
  const notice = page.getByRole("status").filter({ hasText: /^Created .+ in Backlog\.$/u });
  await expect(notice).toBeVisible();
  const key = (await notice.getByRole("link").innerText()).trim();
  await page.getByRole("button", { name: "Move to board", exact: true }).click();
  await expect(page.getByRole("status").filter({ hasText: `Moved ${key} to the board.` })).toBeAttached();
  await expect(page.getByRole("button", { name: `Actions for ${key}`, exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: `Dismiss the note about ${key}` })).toHaveCount(0);
});

test("A17-12: View options hides Done and Canceled cards closed long ago, and the board says so", async ({ page }) => {
  await signIn(page);
  await page.goto(`/?workspace=${workspace}&project=${project}`);
  const options = await viewOptions(page);
  await options.getByLabel("Hide Done and Canceled").selectOption("30");
  await expect(page.getByText("Done and Canceled issues closed more than 30 days ago are hidden.")).toBeVisible();
  // Reloading keeps it: the option is saved with the view.
  await page.reload();
  await expect(page.getByText("Done and Canceled issues closed more than 30 days ago are hidden.")).toBeVisible();
  await (await viewOptions(page)).getByLabel("Hide Done and Canceled").selectOption("");
  await expect(page.getByText(/closed more than \d+ days ago are hidden/u)).toHaveCount(0);
});

test("A17-16 and A15-10: the activity names the changed field; deleting a comment opens with Cancel focused", async ({ page }) => {
  await signIn(page);
  const issue = await call<{ id: string; key: string; version: number }>(page, "POST", `/workspaces/${workspace}/issues`, { projectId: project, title: `Activity ${run}` }, 201);
  const changed = await call<{ version: number }>(page, "PATCH", `/workspaces/${workspace}/issues/${issue.id}`, { priority: "high" }, 200, { "If-Match": `"${String(issue.version)}"` });
  await call(page, "POST", `/workspaces/${workspace}/issues/${issue.id}/comments`, { body: { type: "doc", schemaVersion: 1, content: [{ type: "paragraph", content: [{ type: "text", text: "Remove me" }] }] } }, 201,
    { "If-Match": `"${String(changed.version)}"` });
  await page.goto(`/?workspace=${workspace}&project=${project}&issue=${issue.key}`);
  await expect(page.locator(".activity")).toContainText("Priority set to High");

  await page.getByRole("button", { name: /^More actions for the comment by /u }).click();
  await page.getByRole("menuitem", { name: /^Delete/u }).click();
  const dialog = page.getByRole("dialog", { name: "Delete comment" });
  await expect(dialog.getByRole("button", { name: "Cancel" })).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(page.locator(".activity")).toContainText("Remove me");
});

test("A07-7: the Approvals page lists issues waiting for the person's workflow approval", async ({ page }) => {
  await signIn(page);
  await page.goto(`/?workspace=${workspace}&page=approvals`);
  const response = await call<{ items: unknown[] }>(page, "GET", `/workspaces/${workspace}/approvals/issues`);
  const requests = await call<{ items: unknown[] }>(page, "GET", `/workspaces/${workspace}/approvals?state=pending`);
  // With nothing at all waiting, the page says so once instead of an empty group per kind (Occam's razor, P04-014).
  if (response.items.length === 0 && requests.items.length === 0) {
    await expect(page.getByText("Nothing waits for your approval.", { exact: true })).toBeVisible();
    return;
  }
  await expect(page.getByRole("heading", { name: "Issues waiting for your approval" })).toBeVisible();
  if (response.items.length === 0) await expect(page.getByText("No issue waits for your approval.", { exact: true })).toBeVisible();
  else await expect(page.getByRole("list", { name: "Issues waiting for your approval" }).getByRole("listitem")).toHaveCount(Math.min(response.items.length, 50));
});
