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
