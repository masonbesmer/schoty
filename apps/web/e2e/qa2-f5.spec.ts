import { expect, test, type Page } from "@playwright/test";
import { base, login, projectAction } from "./helpers.ts";

// QA run 2, batch F5 (ADR 0118): CSV header guesses, singular "issue", one Import CSV region, and the milestone dialogs
// returning focus to the button that opened them; release dialog count follows the list.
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
    { slug: `qf5-${run}`, key: `QF${run.toUpperCase()}`.slice(0, 10), name: `Planning F5 ${run}`, visibility: "private" }, 201)).id;
  await call(page, "POST", `/workspaces/${workspace}/projects/${project}/milestones`, { name: `Spring ${run}` }, 201);
});

test("A17-1, A08-4, A08-5: Assignee and ID are guessed; one issue reads singular; one Import CSV region", async ({ page }) => {
  await page.goto(`/?workspace=${workspace}&project=${project}&tab=issues`);
  await projectAction(page, "Import CSV");
  const region = page.getByRole("region", { name: "Import CSV" });
  await expect(region).toHaveCount(1);
  const csv = ["ID,Title,Assignee", `OLD-1,Only ${run},nobody@example.test`].join("\r\n") + "\r\n";
  await region.getByLabel("CSV file").setInputFiles({ name: "one.csv", mimeType: "text/csv", buffer: Buffer.from(csv) });
  await expect(region.getByRole("combobox", { name: "Import column ID as" })).toHaveAttribute("data-value", "externalKey");
  await expect(region.getByRole("combobox", { name: "Import column Assignee as" })).toHaveAttribute("data-value", "assignees");
  await region.getByRole("combobox", { name: "Import column Assignee as" }).click();
  await page.getByRole("listbox", { name: "Import column Assignee as" }).getByRole("option", { name: "Not imported" }).click();
  await region.getByRole("button", { name: "Preview" }).click();
  await expect(region.getByRole("button", { name: "Import 1 issue", exact: true })).toBeEnabled();
});

test("A15-13: closing a milestone's Edit or Release notes dialog returns focus to its button", async ({ page }) => {
  await page.goto(`/?workspace=${workspace}&settings=projects&item=${project}`);
  await page.getByRole("navigation", { name: "Project settings" }).getByRole("link", { name: "Milestones", exact: true }).click();
  const item = page.getByRole("region", { name: "Milestones" }).getByRole("listitem", { name: `Spring ${run}` });
  // Edit is in the row's "…" menu (Laws of UX: Hick's law): its dialog gives focus back to that button.
  for (const [button, title] of [[`More actions for Spring ${run}`, `Edit Spring ${run}`], ["Release notes", `Release notes: Spring ${run}`]] as const) {
    const opener = item.getByRole("button", { name: button });
    await opener.focus();
    await page.keyboard.press("Enter");
    if (button !== "Release notes") {
      await expect(page.getByRole("menuitem", { name: "Edit…" })).toBeFocused();
      await page.keyboard.press("Enter");
    }
    const dialog = page.getByRole("dialog", { name: title });
    await expect(dialog).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(dialog).toHaveCount(0);
    await expect(opener).toBeFocused();
  }
});

test("A17-2: closing an epic from the Release dialog updates its not-done count", async ({ page }) => {
  const milestones = await call<{ items?: { id: string; name: string }[] } | { id: string; name: string }[]>(page, "GET", `/workspaces/${workspace}/projects/${project}/milestones`);
  const list = Array.isArray(milestones) ? milestones : milestones.items ?? [];
  const milestoneId = list.find((item) => item.name === `Spring ${run}`)?.id;
  const epic = await call<{ id: string; key: string }>(page, "POST", `/workspaces/${workspace}/issues`, { projectId: project, title: `Epic ${run}`, type: "epic", milestoneId }, 201);
  const child = await call<{ id: string; version: number }>(page, "POST", `/workspaces/${workspace}/issues`, { projectId: project, title: `Child ${run}`, parentId: epic.id, milestoneId }, 201);
  const response = await page.request.fetch(`/api/v4/workspaces/${workspace}/issues/${child.id}/transition`, {
    method: "POST", headers: { Origin: base, "If-Match": `"${String(child.version)}"`, "Idempotency-Key": crypto.randomUUID() }, data: { toStatus: "done" } });
  expect(response.status(), await response.text()).toBe(200);
  await page.goto(`/?workspace=${workspace}&settings=projects&item=${project}`);
  await page.getByRole("navigation", { name: "Project settings" }).getByRole("link", { name: "Milestones", exact: true }).click();
  const item = page.getByRole("region", { name: "Milestones" }).getByRole("listitem", { name: `Spring ${run}` });
  await item.getByRole("button", { name: "Release…" }).click();
  const dialog = page.getByRole("dialog", { name: `Release Spring ${run}` });
  await expect(dialog).toContainText("1 issue is not done");
  await dialog.getByRole("button", { name: new RegExp(`Move ${epic.key} to Done`, "u") }).click();
  await expect(dialog).not.toContainText("not done");
});
