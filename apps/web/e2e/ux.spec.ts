import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Page } from "@playwright/test";
import { accountMenu, base, login, sidebarView, openProject, issueSettled } from "./helpers.ts";

test.describe.configure({ mode: "serial", timeout: 120_000 });

// WCAG 2.2 A and AA rules, the target in docs/06.
async function audit(page: Page, name: string) {
  await issueSettled(page);
  const result = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"]).analyze();
  const summary = result.violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(" ")).slice(0, 3).join(" | ")}`);
  expect(summary, `${name} accessibility violations`).toEqual([]);
}

async function starterWorkspace(page: Page) {
  const workspaces = await (await page.request.get("/api/v4/workspaces")).json() as { items: { id: string }[] };
  for (const workspace of workspaces.items) {
    const projects = await (await page.request.get(`/api/v4/workspaces/${workspace.id}/projects`)).json() as { items: { key: string }[] };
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
  await expect(page.getByRole("button", { name: "Account: Workspace Owner" })).toBeVisible();
  const workspace = await starterWorkspace(page);

  for (const theme of ["light", "dark"] as const) {
    await page.goto(`/?workspace=${workspace}`);
    await (await accountMenu(page)).getByRole("menuitemradio", { name: theme === "light" ? "Light" : "Dark" }).click();
    await expect(page.locator("html")).toHaveAttribute("data-theme", theme);
    await openProject(page, "Starter", "Issues");
    await expect(page.locator(".issue-row[data-issue]").first()).toBeVisible();
    await audit(page, `${theme} project list`);
    await sidebarView(page, "Starter", "Journey board");
    await expect(page.getByRole("region", { name: /^Done \d+ cards?$/u })).toBeVisible();
    await audit(page, `${theme} board`);
    await page.getByRole("region", { name: /^Done \d+ cards?$/u }).getByRole("link").first().click();
    await expect(page.locator(".issue-view .description-field")).toBeVisible();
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
  await (await accountMenu(page)).getByRole("menuitemradio", { name: "Match system" }).click();
  await expect(page.locator("html")).not.toHaveAttribute("data-theme", /./u);

  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(`/?workspace=${workspace}`);
  const menu = page.getByRole("button", { name: "Menu" });
  await expect(page.getByRole("complementary", { name: "Workspace navigation" })).toBeHidden();
  await menu.click();
  await expect(menu).toHaveAttribute("aria-expanded", "true");
  await sidebarView(page, "Starter", "Journey board");
  await expect(page.getByRole("complementary", { name: "Workspace navigation" })).toBeHidden();
  await expect(page.getByRole("region", { name: /^Done \d+ cards?$/u })).toBeVisible();
  expect(await noHorizontalScroll(page)).toBe(true);
  await audit(page, "phone board");
});

test("account menu and workspace switcher by mouse and keyboard (V21-2)", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.goto("/login");
  await login(page);
  const account = page.getByRole("button", { name: "Account: Workspace Owner" });
  const menu = page.getByRole("menu", { name: "Account: Workspace Owner" });
  await expect(account).toBeVisible();
  const workspace = await starterWorkspace(page);
  await page.goto(`/?workspace=${workspace}`);

  // Mouse: the menu holds the account link, the three themes, Commands, Keyboard shortcuts and Sign out; axe is clean with it open.
  for (const [theme, name] of [["dark", "Dark"], ["light", "Light"]] as const) {
    await account.click();
    await expect(menu.getByRole("menuitem")).toHaveText(["Account and security", /^Commands/u, /^Keyboard shortcuts/u, "Instance administration", "Sign out"]);
    await expect(menu.getByRole("group", { name: "Theme" }).getByRole("menuitemradio")).toHaveText(["Match system", "Light", "Dark"]);
    await menu.getByRole("menuitemradio", { name }).click();
    await expect(page.locator("html")).toHaveAttribute("data-theme", theme);
    await account.click();
    await expect(menu.getByRole("menuitemradio", { name })).toHaveAttribute("aria-checked", "true");
    await audit(page, `${theme} account menu`);
    await account.click();
    await expect(menu).toBeHidden();
  }

  // Keyboard: Enter opens it on its first item, arrows move, Enter picks, Escape closes; focus returns to the button.
  await account.focus();
  await page.keyboard.press("Enter");
  await expect(menu.getByRole("menuitem", { name: "Account and security" })).toBeFocused();
  await page.keyboard.press("ArrowDown");
  await expect(menu.getByRole("menuitemradio", { name: "Match system" })).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(page.locator("html")).not.toHaveAttribute("data-theme", /./u);
  await expect(account).toBeFocused();
  await page.keyboard.press("Enter");
  await page.keyboard.press("Escape");
  await expect(menu).toBeHidden();
  await expect(account).toBeFocused();
  await page.keyboard.press("Enter");
  await menu.getByRole("menuitem", { name: /^Commands/u }).press("Enter");
  await expect(page.getByRole("dialog", { name: "Commands" })).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(account).toBeFocused();

  // ⌘K offers the three themes and Sign out.
  await page.keyboard.press("ControlOrMeta+K");
  await page.getByRole("combobox", { name: "Type a command or search" }).fill("Theme: Dark");
  await page.keyboard.press("Enter");
  await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
  await page.keyboard.press("ControlOrMeta+K");
  await page.getByRole("combobox", { name: "Type a command or search" }).fill("Theme: Match system");
  await page.keyboard.press("Enter");
  await expect(page.locator("html")).not.toHaveAttribute("data-theme", /./u);
  await page.keyboard.press("ControlOrMeta+K");
  await page.getByRole("combobox", { name: "Type a command or search" }).fill("Sign out");
  await expect(page.getByRole("option", { name: "Sign out", exact: true })).toHaveAttribute("aria-selected", "true");
  await page.keyboard.press("Escape");

  // The workspace switcher is at the top of the navigator (ADR 0168): a menu by mouse, and by keyboard.
  const nav = page.getByRole("complementary", { name: "Workspace navigation" });
  const workspaces = page.getByRole("menu", { name: "Workspaces" });
  const target = (await (await page.request.get(`/api/v4/workspaces/${workspace}`)).json() as { name: string }).name;
  await nav.getByRole("button", { name: `Workspace: ${target}` }).click();
  const other = (await workspaces.getByRole("menuitemradio").allTextContents()).find((name) => name !== target);
  if (!other) throw new Error("a second workspace is needed");
  await workspaces.getByRole("menuitemradio", { name: other, exact: true }).click();
  await expect(nav.getByRole("button", { name: `Workspace: ${other}`, exact: true })).toBeVisible();
  const switcher = nav.getByRole("button", { name: `Workspace: ${other}` });
  await expect(switcher).toBeVisible();
  // While the new workspace loads, its outline draws the switcher but does not let it open (P02-013): the areas are
  // links only in the loaded navigator.
  await expect(nav.getByRole("navigation", { name: "Areas" })).toBeVisible();
  await switcher.focus();
  await page.keyboard.press("Enter");
  await expect(workspaces.getByRole("menuitemradio", { name: other, exact: true })).toHaveAttribute("aria-checked", "true");
  const names = await workspaces.getByRole("menuitemradio").allTextContents();
  for (let i = 0; i < names.indexOf(target); i++) await page.keyboard.press("ArrowDown");
  await expect(workspaces.getByRole("menuitemradio", { name: target, exact: true })).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(nav.getByRole("button", { name: `Workspace: ${target}`, exact: true })).toBeVisible();
  await audit(page, "navigator with the workspace menu button");

  // Sign out by keyboard: End goes to the last item.
  await account.focus();
  await page.keyboard.press("Enter");
  await page.keyboard.press("End");
  await expect(menu.getByRole("menuitem", { name: "Sign out" })).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(page.getByRole("heading", { name: "Sign in" })).toBeVisible();
});

test("keyboard-only navigation, moves, and resizing", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.goto("/login");
  await login(page);
  await expect(page.getByRole("button", { name: "Account: Workspace Owner" })).toBeVisible();
  const workspace = await starterWorkspace(page);
  await page.goto(`/?workspace=${workspace}`);
  await expect(page.getByRole("button", { name: "Pages of Starter", exact: true })).toBeVisible();

  // Command palette: open, filter, choose with the arrow keys, run with Enter.
  await page.keyboard.press("ControlOrMeta+k");
  const palette = page.getByRole("combobox", { name: "Type a command or search" });
  await expect(palette).toBeFocused();
  await page.keyboard.type("journey");
  await expect(page.getByRole("option", { name: /Journey board/u })).toHaveAttribute("aria-selected", "true");
  await page.keyboard.press("Enter");
  await expect(page.getByRole("heading", { name: "Journey board" })).toBeVisible();
  await expect(palette).toHaveCount(0);

  // Earlier specs usually leave a Backlog card; run on its own, this one adds it.
  await expect(page.getByRole("region", { name: /^Backlog \d+ cards?$/u })).toBeVisible();
  if (await page.getByRole("region", { name: "Backlog 0 cards", exact: true }).isVisible()) {
    const projects = await (await page.request.get(`/api/v4/workspaces/${workspace}/projects`)).json() as { items: { id: string; key: string }[] };
    const created = await page.request.post(`/api/v4/workspaces/${workspace}/issues`, {
      headers: { Origin: base, "Idempotency-Key": crypto.randomUUID() },
      data: { projectId: projects.items.find((item) => item.key === "START")?.id, title: "Keyboard card" },
    });
    expect(created.status(), await created.text()).toBe(201);
    await page.reload();
  }

  // Tab to a card, move it with Alt+Arrow keys, and hear the result announced.
  const card = page.getByRole("region", { name: /^Backlog \d+ cards?$/u }).getByRole("link").first();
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
  await expect(page.getByRole("button", { name: "Account: Workspace Owner" })).toBeVisible();
  const workspace = await starterWorkspace(page);
  // Equivalent to a 200% browser text size: every size is in rem or em.
  await page.addInitScript(() => { document.addEventListener("DOMContentLoaded", () => { document.documentElement.style.fontSize = "200%"; }); });
  await page.goto(`/?workspace=${workspace}`);
  await page.getByRole("link", { name: "START Starter" }).click();
  await page.getByRole("link", { name: "Issues", exact: true }).click();
  await expect(page.getByRole("button", { name: "New issue in Backlog" })).toBeVisible();
  await expect(page.locator(".view-head").getByRole("button", { name: "New issue", exact: true })).toBeInViewport();
  expect(await noHorizontalScroll(page)).toBe(true);
});
