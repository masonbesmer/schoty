import { expect, test, type Page } from "@playwright/test";
import { base, emptyBoard, login, projectAction, quickAdd, rowKey, sidebarView, openProject, moveCard } from "./helpers.ts";

test.describe.configure({ mode: "serial" });

async function starterWorkspace(page: Page) {
  const workspaces = await (await page.request.get("/api/v4/workspaces")).json() as { items: { id: string }[] };
  for (const workspace of workspaces.items) {
    const projects = await (await page.request.get(`/api/v4/workspaces/${workspace.id}/projects`)).json() as { items: { id: string; key: string }[] };
    const starter = projects.items.find((project) => project.key === "START");
    if (starter) return { workspace: workspace.id, project: starter.id };
  }
  throw new Error("starter workspace not found");
}

const column = (page: Page, name: string) => page.getByRole("region", { name: new RegExp(`^${name} \\d+ cards?$`, "u") });

test("create, move, edit, search, trash and restore an issue", async ({ page }) => {
  await page.goto("/login");
  await login(page);
  await expect(page.getByRole("button", { name: "Account: Workspace Owner" })).toBeVisible();
  const { workspace, project } = await starterWorkspace(page);
  await page.goto(`/?workspace=${workspace}`);

  // Quick create in the project list.
  await openProject(page, "Starter", "Issues");
  await quickAdd(page, "Journey card");
  const row = page.getByRole("listitem", { name: /Journey card/u });
  // Inside its status group the row draws no status; its accessible name reads it.
  await expect(row).toHaveAccessibleName(/Journey card, Backlog$/u);
  const key = (await rowKey(row).innerText()).trim();

  // Board with one column per workflow status.
  await emptyBoard(page, workspace, project, "Journey board");
  await page.getByRole("button", { name: "Add status columns" }).click();
  const card = page.getByRole("link", { name: new RegExp(`${key} Journey card`, "u") });
  await expect(column(page, "Backlog").getByRole("link", { name: new RegExp(key, "u") })).toBeVisible();

  // Drag to To do (Plan), keyboard to In progress (Start), dialog to Done (Complete).
  await card.dragTo(column(page, "To do"));
  await expect(column(page, "To do").getByRole("link", { name: new RegExp(key, "u") })).toBeVisible();
  await expect(page.getByRole("status").filter({ hasText: "Moved" })).toHaveText(`Moved ${key} to To do.`);
  await card.focus();
  await page.keyboard.press("Alt+ArrowRight");
  await expect(column(page, "In progress").getByRole("link", { name: new RegExp(key, "u") })).toBeVisible();
  await moveCard(page, key);
  await page.getByRole("dialog").getByRole("combobox", { name: "Column" }).click();
  await page.getByRole("listbox", { name: "Column" }).getByRole("option", { name: "Done", exact: true }).click();
  await page.getByRole("button", { name: "Move card" }).click();
  await expect(column(page, "Done").getByRole("link", { name: new RegExp(key, "u") })).toBeVisible();
  await expect(column(page, "In progress")).toHaveAccessibleName("In progress 0 cards");

  // Edit in the issue view; a concurrent change of the same field keeps the draft and asks for review.
  await card.click();
  const detail = page.getByRole("region", { name: new RegExp(key, "u") });
  await expect(detail.getByRole("button", { name: "Status Done", exact: true })).toBeVisible();
  await detail.getByRole("button", { name: /^Priority / }).click();
  await page.getByRole("dialog", { name: "Priority" }).getByRole("option", { name: "High" }).click();
  await expect(detail.getByRole("button", { name: "Priority High" })).toBeVisible();
  await expect.poll(async () => (await (await page.request.get(`/api/v4/workspaces/${workspace}/issues/by-key/${key}`)).json() as { priority: string }).priority).toBe("high");
  const current = await (await page.request.get(`/api/v4/workspaces/${workspace}/issues/by-key/${key}`)).json() as { id: string; version: number };
  await detail.getByLabel("Title").fill("Journey card edited");
  const concurrent = await page.request.patch(`/api/v4/workspaces/${workspace}/issues/${current.id}`, {
    headers: { Origin: base, "If-Match": `"${String(current.version)}"` }, data: { title: "Journey card from the API", dueDate: { value: "2027-01-15" } },
  });
  expect(concurrent.status()).toBe(200);
  await detail.getByLabel("Title").press("Enter");
  await expect(detail.getByRole("alert")).toContainText("This issue changed since you started editing");
  await expect(detail.getByLabel("Title")).toHaveValue("Journey card edited");
  await detail.getByRole("button", { name: "Save my edits over the newer version" }).click();
  await expect(page.getByRole("heading", { name: `${key} Journey card edited` })).toBeAttached();

  // Comments are written against the issue version (If-Match).
  await detail.getByLabel("Add a comment").fill("Web comment");
  await detail.getByRole("button", { name: "Send comment" }).click();
  await expect(detail.getByRole("listitem").filter({ hasText: "Web comment" })).toBeVisible();
  await expect(detail.getByRole("button", { name: /^Due date Jan 15, 2027/u })).toBeVisible();
  await expect(detail.getByRole("button", { name: "Priority High" })).toBeVisible();
  await page.getByRole("button", { name: "Close issue" }).click();

  // Search suggestions and grouped results.
  const search = page.getByRole("combobox", { name: "Search" });
  await search.fill("edited");
  await expect(page.getByRole("option", { name: /Journey card edited/u })).toBeVisible();
  await search.press("Enter");
  await expect(page.getByRole("heading", { name: "Results for “edited”" })).toBeVisible();
  await page.getByRole("region", { name: "Issues" }).getByRole("link", { name: new RegExp(key, "u") }).click();
  await expect(page.getByRole("heading", { name: `${key} Journey card edited` })).toBeAttached();

  // Trash, then restore from the project trash.
  // Move to trash is in the issue's "…" menu (ADR 0089); it happens at once and the toast offers Undo (Laws of UX: Tesler's law).
  await page.getByRole("button", { name: `Actions for ${key}` }).first().click();
  await page.getByRole("menuitem", { name: "Move to trash", exact: true }).click();
  await expect(page.locator("#toast-text")).toHaveText(`Moved ${key} to the trash.`);
  await expect(page.getByRole("heading", { name: `${key} Journey card edited` })).toHaveCount(0);
  await openProject(page, "Starter", "Issues");
  await expect(page.getByRole("listitem", { name: /Journey card edited/u })).toHaveCount(0);
  await projectAction(page, "Trash");
  await page.getByRole("button", { name: `Restore ${key}` }).click();
  await expect(page.getByText("Trash is empty.")).toBeVisible();
  await page.getByRole("link", { name: "Issues", exact: true }).click();
  // Done starts collapsed (ADR 0084); its row reads the status in its label.
  const done = page.getByRole("button", { name: /^Done \d+$/u });
  await expect(done).toHaveAttribute("aria-expanded", "false");
  await done.click();
  await expect(page.getByRole("listitem", { name: /Journey card edited, Done$/u })).toBeVisible();

  // The board stays usable on a phone-width viewport with the keyboard alternative.
  await page.setViewportSize({ width: 390, height: 844 });
  await page.getByRole("button", { name: "Menu" }).click();
  await sidebarView(page, "Starter", "Journey board");
  await expect(column(page, "Done").getByRole("link", { name: new RegExp(key, "u") })).toBeVisible();
  await expect(page.getByRole("button", { name: `Actions for ${key}`, exact: true })).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1)).toBe(true);
});
