import { expect, test, type Page } from "@playwright/test";
import { base, login } from "./helpers.ts";

// Visual regression baselines for login, board, and issue panel (docs/06), in both themes.
// The fixture project and its issues are fixed; times are masked. Baselines are macOS Chromium
// (the -darwin suffix). Refresh with PLAYWRIGHT_ARGS=--update-snapshots make test-e2e.
test.describe.configure({ mode: "serial" });
test.use({ viewport: { width: 1280, height: 900 } });

const themes = ["light", "dark"] as const;
const column = (page: Page, name: string) => page.getByRole("region", { name: new RegExp(`^${name} \\d+ cards$`, "u") });

test("login", async ({ page }) => {
  for (const theme of themes) {
    await page.emulateMedia({ colorScheme: theme });
    await page.goto("/login");
    await expect(page.getByRole("button", { name: "Sign in", exact: true })).toBeVisible();
    await expect(page).toHaveScreenshot(`login-${theme}.png`);
  }
});

test("board and issue panel", async ({ page }) => {
  await page.goto("/login");
  await login(page);
  await expect(page.getByRole("link", { name: "Workspace Owner" })).toBeVisible();
  const org = (await (await page.request.get("/api/v1/orgs")).json() as { items: { id: string; slug: string }[] })
    .items.find((o) => o.slug === "workspace")?.id ?? "";
  const team = (await (await page.request.get(`/api/v1/orgs/${org}/teams`)).json() as { items: { id: string }[] }).items[0]?.id;
  const created = await page.request.post(`/api/v1/orgs/${org}/projects`, {
    headers: { Origin: base }, data: { owningTeamId: team, slug: "visual", key: "VIS", name: "Visual fixtures" },
  });
  expect(created.status()).toBe(201);
  const project = (await created.json() as { id: string }).id;
  const fixtures = [
    { title: "Draft release notes", priority: "high", type: "task" },
    { title: "Fix login timeout on slow networks", priority: "urgent", type: "bug" },
    { title: "Add CSV export to reports", priority: "medium", type: "task" },
    { title: "Review backup schedule", priority: "low", type: "task" },
  ];
  for (const issue of fixtures) {
    const res = await page.request.post(`/api/v1/orgs/${org}/issues`, {
      headers: { Origin: base, "Idempotency-Key": crypto.randomUUID() }, data: { projectId: project, ...issue },
    });
    expect(res.status(), issue.title).toBe(201);
  }

  await page.goto(`/?org=${org}`);
  await page.getByRole("link", { name: "VIS Visual fixtures" }).click();
  await page.getByRole("button", { name: "New board" }).click();
  const dialog = page.getByRole("dialog", { name: "New board" });
  await dialog.getByLabel("Board name").fill("Release board");
  await dialog.getByRole("combobox", { name: "Project", exact: true }).selectOption({ label: "Visual fixtures" });
  await dialog.getByRole("combobox", { name: "Visible to" }).selectOption("project");
  await dialog.getByRole("button", { name: "Create board" }).click();
  await expect(page.getByRole("heading", { name: "Release board" })).toBeVisible();
  await page.getByRole("button", { name: "Add status columns" }).click();
  // Spread the cards: VIS-2 to To do, VIS-3 to In progress.
  for (const [key, target] of [["VIS-2", "To do"], ["VIS-3", "To do"], ["VIS-3", "In progress"]] as const) {
    await page.getByRole("button", { name: `Move ${key}` }).click();
    await page.getByLabel("Column").selectOption({ label: target });
    await page.getByRole("button", { name: "Move card" }).click();
    await expect(column(page, target).getByRole("link", { name: new RegExp(`^${key} `, "u") })).toBeVisible();
  }
  await expect(column(page, "In progress")).toHaveAccessibleName("In progress 1 cards");
  const boardUrl = page.url();

  for (const theme of themes) {
    await page.emulateMedia({ colorScheme: theme });
    await page.goto(boardUrl);
    await expect(column(page, "Backlog")).toHaveAccessibleName("Backlog 2 cards");
    await expect(page.getByRole("region", { name: "Release board" })).toHaveScreenshot(`board-${theme}.png`);
    await page.getByRole("link", { name: /^VIS-2 /u }).click();
    const detail = page.getByRole("complementary", { name: /VIS-2/u });
    await expect(detail.getByRole("textbox", { name: "Description" })).toBeVisible();
    await expect(detail).toHaveScreenshot(`issue-panel-${theme}.png`, { mask: [detail.locator(":has(> time)")] });
  }
});
