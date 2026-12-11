import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Page } from "@playwright/test";
import { login } from "./helpers.ts";

test.describe.configure({ mode: "serial" });

// WCAG 2.2 A and AA rules, the target in docs/06.
async function audit(page: Page, name: string) {
  const result = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"]).analyze();
  const summary = result.violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(" ")).slice(0, 3).join(" | ")}`);
  expect(summary, `${name} accessibility violations`).toEqual([]);
}

async function starterWorkspace(page: Page) {
  const workspaces = await (await page.request.get("/api/v2/workspaces")).json() as { items: { id: string }[] };
  for (const workspace of workspaces.items) {
    const projects = await (await page.request.get(`/api/v2/workspaces/${workspace.id}/projects`)).json() as { items: { key: string }[] };
    if (projects.items.some((project) => project.key === "START")) return workspace.id;
  }
  throw new Error("starter workspace not found");
}

async function tabTo(page: Page, matches: () => boolean | Promise<boolean>, limit = 80) {
  for (let i = 0; i < limit; i++) {
    if (await matches()) return;
    await page.keyboard.press("Tab");
  }
  throw new Error("element not reachable with Tab");
}

const noHorizontalScroll = (page: Page) => page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1);

test("screens meet WCAG AA in both themes and on a phone", async ({ page }) => {
  await page.goto("/login");
  await audit(page, "login");
  await login(page);
  await expect(page.getByRole("link", { name: "Workspace Owner" })).toBeVisible();
  const workspace = await starterWorkspace(page);

  for (const theme of ["light", "dark"] as const) {
    await page.goto(`/?workspace=${workspace}`);
    await page.getByLabel("Theme").selectOption(theme);
    await expect(page.locator("html")).toHaveAttribute("data-theme", theme);
    await page.getByRole("link", { name: "START Starter" }).click();
    await page.getByRole("link", { name: "Issues", exact: true }).click();
    await expect(page.getByRole("table")).toBeVisible();
    await audit(page, `${theme} project list`);
    await page.getByRole("link", { name: "Journey board" }).click();
    await expect(page.getByRole("region", { name: /^Done \d+ cards$/u })).toBeVisible();
    await audit(page, `${theme} board`);
    await page.getByRole("region", { name: /^Done \d+ cards$/u }).getByRole("link").first().click();
    await expect(page.getByRole("textbox", { name: "Description" })).toBeVisible();
    await audit(page, `${theme} issue panel`);
    await page.goto(`/?workspace=${workspace}&settings=workflows`);
    await expect(page.getByRole("heading", { name: "Workflows" })).toBeVisible();
    await audit(page, `${theme} settings`);
    await page.goto(`/?workspace=${workspace}&settings=backups`);
    await expect(page.getByRole("heading", { name: "Schedule and retention" })).toBeVisible();
    await audit(page, `${theme} backups`);
    await page.goto(`/?workspace=${workspace}&settings=data`);
    await expect(page.getByRole("heading", { name: "Storage" })).toBeVisible();
    await audit(page, `${theme} data`);
    await page.goto(`/?workspace=${workspace}&settings=github`);
    await expect(page.getByRole("heading", { name: "Git connections" })).toBeVisible();
    await audit(page, `${theme} github`);
  }
  // The choice persists across reloads; "Match system" removes the override.
  await page.reload();
  await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
  await page.getByLabel("Theme").selectOption("system");
  await expect(page.locator("html")).not.toHaveAttribute("data-theme", /./u);

  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(`/?workspace=${workspace}`);
  const menu = page.getByRole("button", { name: "Menu" });
  await expect(page.getByRole("complementary", { name: "Workspace navigation" })).toBeHidden();
  await menu.click();
  await expect(menu).toHaveAttribute("aria-expanded", "true");
  await page.getByRole("link", { name: "Journey board" }).click();
  await expect(page.getByRole("complementary", { name: "Workspace navigation" })).toBeHidden();
  await expect(page.getByRole("region", { name: /^Done \d+ cards$/u })).toBeVisible();
  expect(await noHorizontalScroll(page)).toBe(true);
  await audit(page, "phone board");
});

test("keyboard-only navigation, moves, and resizing", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.goto("/login");
  await login(page);
  await expect(page.getByRole("link", { name: "Workspace Owner" })).toBeVisible();
  const workspace = await starterWorkspace(page);
  await page.goto(`/?workspace=${workspace}`);
  await expect(page.getByRole("link", { name: "START Starter" })).toBeVisible();

  // Command palette: open, filter, choose with the arrow keys, run with Enter.
  await page.keyboard.press("ControlOrMeta+k");
  const palette = page.getByRole("combobox", { name: "Type a command or search" });
  await expect(palette).toBeFocused();
  await page.keyboard.type("journey");
  await expect(page.getByRole("option", { name: /Journey board/u })).toHaveAttribute("aria-selected", "true");
  await page.keyboard.press("Enter");
  await expect(page.getByRole("heading", { name: "Journey board" })).toBeVisible();
  await expect(palette).toHaveCount(0);

  // Tab to a card, move it with Alt+Arrow keys, and hear the result announced.
  const card = page.getByRole("region", { name: /^Backlog \d+ cards$/u }).getByRole("link").first();
  const key = (await card.locator(".card-key").innerText()).trim();
  await tabTo(page, () => card.evaluate((element) => element === document.activeElement));
  await page.keyboard.press("Alt+ArrowRight");
  await expect(page.getByRole("status").filter({ hasText: "Moved" })).toHaveText(`Moved ${key} to To do.`);

  // Search from the palette.
  await page.keyboard.press("ControlOrMeta+k");
  await page.keyboard.type("Journey card");
  await expect(page.getByRole("option", { name: /Search for/u })).toHaveAttribute("aria-selected", "true");
  await page.keyboard.press("Enter");
  await expect(page.getByRole("heading", { name: /Results for/u })).toBeVisible();

  // Splitters are focusable and keyboard operable, and the width persists.
  const splitter = page.getByRole("separator", { name: "Resize navigation" });
  await tabTo(page, () => splitter.evaluate((element) => element === document.activeElement));
  const before = Number(await splitter.getAttribute("aria-valuenow"));
  await page.keyboard.press("ArrowRight");
  await page.keyboard.press("Shift+ArrowRight");
  await expect(splitter).toHaveAttribute("aria-valuenow", String(before + 80));
  await page.reload();
  await expect(page.getByRole("separator", { name: "Resize navigation" })).toHaveAttribute("aria-valuenow", String(before + 80));
  await page.keyboard.press("Escape");
});

test("text scaled to 200% stays usable", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.goto("/login");
  await login(page);
  await expect(page.getByRole("link", { name: "Workspace Owner" })).toBeVisible();
  const workspace = await starterWorkspace(page);
  // Equivalent to a 200% browser text size: every size is in rem or em.
  await page.addInitScript(() => { document.addEventListener("DOMContentLoaded", () => { document.documentElement.style.fontSize = "200%"; }); });
  await page.goto(`/?workspace=${workspace}`);
  await page.getByRole("link", { name: "START Starter" }).click();
  await page.getByRole("link", { name: "Issues", exact: true }).click();
  await expect(page.getByLabel("Quick add to START")).toBeVisible();
  await expect(page.getByRole("button", { name: "Add", exact: true })).toBeInViewport();
  expect(await noHorizontalScroll(page)).toBe(true);
});
