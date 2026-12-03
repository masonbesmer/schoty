import { expect, test, type Page } from "@playwright/test";
import { login } from "./helpers.ts";

// v0.2 journeys (docs/14-v0.2.md). Runs after the visual baselines so its data does not change them.
test.describe.configure({ mode: "serial" });

async function starter(page: Page) {
  const orgs = await (await page.request.get("/api/v1/orgs")).json() as { items: { id: string }[] };
  for (const org of orgs.items) {
    const projects = await (await page.request.get(`/api/v1/orgs/${org.id}/projects`)).json() as { items: { id: string; key: string }[] };
    const project = projects.items.find((item) => item.key === "START");
    if (project) return { org: org.id, project: project.id };
  }
  throw new Error("starter organization not found");
}

test("create an issue from a template (A01)", async ({ page }) => {
  await page.goto("/login");
  await login(page);
  await expect(page.getByRole("link", { name: "Workspace Owner" })).toBeVisible();
  const { org, project } = await starter(page);
  await page.goto(`/?org=${org}&settings=projects&item=${project}`);
  const panel = page.getByRole("region", { name: "Issue templates" });
  await panel.getByRole("button", { name: "New template" }).click();
  const dialog = page.getByRole("dialog", { name: "New template" });
  await dialog.getByLabel("Template name").fill("Bug report");
  await dialog.getByLabel("Type").selectOption({ label: "Bug" });
  await dialog.getByLabel("Priority").selectOption("high");
  await dialog.getByLabel("Issue title").fill("Bug: ");
  await dialog.getByLabel("Due date (days after creation)").fill("2");
  await dialog.getByLabel("Description").fill("Steps to reproduce");
  await dialog.getByRole("button", { name: "Create template" }).click();
  await expect(panel.getByText("Bug report")).toBeVisible();

  await page.goto(`/?org=${org}&project=${project}`);
  await page.getByRole("button", { name: "New issue…" }).click();
  const create = page.getByRole("dialog", { name: /New issue in/u });
  await create.getByLabel("Template").selectOption({ label: "Bug report" });
  await expect(create.getByLabel("Priority")).toHaveValue("high");
  await create.getByLabel("Title").fill("Bug: login loops");
  await create.getByRole("button", { name: "Create issue" }).click();
  const detail = page.getByRole("complementary", { name: /login loops/u });
  await expect(detail.getByText("Steps to reproduce")).toBeVisible();
  await expect(detail.getByLabel("Priority")).toHaveValue("high");
});

test("schedule, pause and resume a recurring issue (A02)", async ({ page }) => {
  await page.goto("/login");
  await login(page);
  await expect(page.getByRole("link", { name: "Workspace Owner" })).toBeVisible();
  const { org, project } = await starter(page);
  await page.goto(`/?org=${org}&settings=projects&item=${project}`);
  const panel = page.getByRole("region", { name: "Recurring issues" });
  await panel.getByRole("button", { name: "New recurring issue" }).click();
  const dialog = page.getByRole("dialog", { name: "New recurring issue" });
  await dialog.getByLabel("Template").selectOption({ label: "Bug report" });
  await dialog.getByLabel("Every").fill("2");
  await dialog.getByRole("checkbox", { name: "Mon" }).check();
  await dialog.getByRole("checkbox", { name: "Thu" }).check();
  await dialog.getByLabel("Time", { exact: true }).fill("08:30");
  await dialog.getByLabel("Time zone").fill("Europe/Berlin");
  await dialog.getByRole("button", { name: "Create rule" }).click();
  const rule = panel.getByRole("listitem", { name: "Bug report" });
  await expect(rule).toContainText("Every 2 weeks on Mon, Thu at 08:30 (Europe/Berlin)");
  await expect(rule).toContainText("Next:");
  await rule.getByRole("button", { name: "Pause" }).click();
  await expect(rule).toContainText("Paused");
  await rule.getByRole("button", { name: "Resume" }).click();
  await expect(rule).toContainText("Next:");
});

test("bulk edit selected issues (A03)", async ({ page }) => {
  await page.goto("/login");
  await login(page);
  await expect(page.getByRole("link", { name: "Workspace Owner" })).toBeVisible();
  const { org, project } = await starter(page);
  await page.goto(`/?org=${org}&project=${project}`);
  for (const title of ["Bulk one", "Bulk two", "Bulk three"]) {
    await page.getByLabel("Quick add to START").fill(title);
    await page.getByRole("button", { name: "Add", exact: true }).click();
    await expect(page.getByRole("row", { name: new RegExp(title, "u") })).toBeVisible();
  }
  const keys: string[] = [];
  for (const title of ["Bulk one", "Bulk two", "Bulk three"]) {
    keys.push((await page.getByRole("row", { name: new RegExp(title, "u") }).locator("code").innerText()).trim());
  }
  for (const key of keys) await page.getByLabel(`Select ${key}`, { exact: true }).check();
  const bar = page.getByRole("region", { name: "Bulk edit" });
  await expect(bar).toContainText("3 selected");
  await bar.getByLabel("Set priority").selectOption("urgent");
  await expect(page.getByRole("status").filter({ hasText: "Updated" })).toContainText("Updated 3 of 3.");
  for (const title of ["Bulk one", "Bulk two", "Bulk three"]) {
    await expect(page.getByRole("row", { name: new RegExp(title, "u") })).toContainText("Urgent");
  }
  // The selection stays cleared after success.
  await expect(bar).toHaveCount(0);
});
