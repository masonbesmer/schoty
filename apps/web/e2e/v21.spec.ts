import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Page } from "@playwright/test";
import { base, login, projectAction, viewOptions } from "./helpers.ts";

// v2.1 journeys (docs/28-v2.1.md, ADR 0084). V21-3: the project toolbar and the moved actions (X01, X02).
test.describe.configure({ mode: "serial", timeout: 120_000 });

const wcag = ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"];
const run = Date.now().toString(36).slice(-6);

async function call<T>(page: Page, method: "GET" | "POST" | "PUT", path: string, body?: object, headers: Record<string, string> = {}, status = 200): Promise<T> {
  const response = await page.request.fetch(`/api/v2${path}`, { method, headers: { Origin: base, ...headers }, ...(body && { data: body }) });
  expect(response.status(), `${method} ${path}: ${await response.text()}`).toBe(status);
  return await response.json() as T;
}
const once = () => ({ "Idempotency-Key": crypto.randomUUID() });
async function axe(page: Page, what: string) {
  for (const colorScheme of ["light", "dark"] as const) {
    await page.emulateMedia({ colorScheme });
    const result = await new AxeBuilder({ page }).withTags(wcag).analyze();
    expect(result.violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(" ")).join(", ")}`), `${what}, ${colorScheme}`).toEqual([]);
  }
  await page.emulateMedia({ colorScheme: "light" });
}
async function setup(page: Page) {
  await page.goto("/login");
  await login(page);
  await expect(page.getByRole("button", { name: "Account: Workspace Owner" })).toBeVisible();
  const workspaces = (await call<{ items: { id: string; slug: string }[] }>(page, "GET", "/workspaces")).items;
  return workspaces.find((item) => item.slug === "workspace")?.id ?? workspaces[0]?.id ?? "";
}

test("V21-3: tabs, one toolbar, project and board menus reachable by mouse, keyboard and ⌘K", async ({ page, context }) => {
  await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  const workspace = await setup(page);
  const name = `Toolbar ${run}`;
  const project = (await call<{ id: string }>(page, "POST", `/workspaces/${workspace}/projects`,
    { slug: `toolbar-${run}`, key: `T${run.toUpperCase()}`, name, visibility: "private" }, {}, 201)).id;
  const issue = await call<{ id: string; key: string; version: number }>(page, "POST", `/workspaces/${workspace}/issues`, { projectId: project, title: `Trashed ${run}` }, once(), 201);
  await call(page, "POST", `/workspaces/${workspace}/issues/bulk`, { items: [{ id: issue.id, version: issue.version }], atomic: true, changes: { trash: true } }, once());

  // Board: five tabs, one toolbar row, no edit buttons and no list of other boards under the columns.
  await page.goto(`/?workspace=${workspace}&project=${project}`);
  await expect(page.getByRole("navigation", { name: "Project pages" }).getByRole("link")).toHaveText(["Board", "Backlog", "Epics", "Issues", "Milestones"]);
  const board = page.getByRole("region", { name: "Board", exact: true });
  await expect(board.getByRole("region", { name: /^To do/u })).toBeVisible();
  for (const gone of ["Edit columns", "View settings", "Duplicate", "New project board"]) await expect(page.getByRole("button", { name: gone })).toHaveCount(0);
  await expect(page.getByRole("heading", { name: "Other boards and views" })).toHaveCount(0);
  await expect(page.getByRole("link", { name: "Link to this board" })).toHaveCount(0);
  await expect(board.getByRole("button", { name: "View options" })).toBeVisible();
  await expect(board.getByRole("button", { name: "+ Filter" })).toBeVisible();
  await expect(board.getByRole("combobox", { name: "Epic" })).toBeVisible();
  await axe(page, "board toolbar");

  // View options holds the board's sort; its popover passes axe.
  const options = await viewOptions(page);
  await expect(options.getByRole("combobox", { name: "Sort", exact: true })).toHaveValue("");
  await axe(page, "board view options");
  await page.keyboard.press("Escape");
  await expect(options).toBeHidden();

  // The board's "…" menu: Edit columns, View settings, Duplicate, Copy link and New project board, by keyboard.
  const boardMenu = page.getByRole("button", { name: "Board actions" });
  await boardMenu.focus();
  await page.keyboard.press("Enter");
  const menu = page.getByRole("menu", { name: "Board actions" });
  await expect(menu.getByRole("menuitem")).toHaveText(["Edit columns", "View settings", "Duplicate", "Copy link to this board", "New project board"]);
  await expect(menu.getByRole("menuitem").first()).toBeFocused();
  await axe(page, "board menu");
  await page.keyboard.press("Enter");
  await expect(page.getByRole("dialog", { name: "Board columns" })).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(boardMenu).toBeFocused();
  await boardMenu.click();
  await menu.getByRole("menuitem", { name: "View settings" }).click();
  await expect(page.getByRole("dialog", { name: "View settings" })).toBeVisible();
  await page.keyboard.press("Escape");
  await boardMenu.click();
  await menu.getByRole("menuitem", { name: "Copy link to this board" }).click();
  await expect(page.locator("#announcer")).toHaveText(/^Copied the link to /u);
  const link = await page.evaluate(() => navigator.clipboard.readText());
  expect(new URL(link).searchParams.get("view")).toBeTruthy();
  await boardMenu.click();
  await menu.getByRole("menuitem", { name: "New project board" }).click();
  const create = page.getByRole("dialog", { name: "New board" });
  await expect(create.getByRole("combobox", { name: "Project", exact: true })).toHaveValue(project);
  await create.getByLabel("Board name").fill(`Second ${run}`);
  await create.getByRole("button", { name: "Create board" }).click();
  await expect(page.getByRole("heading", { name: `Second ${run}` })).toBeVisible();
  // Other boards are in the sidebar.
  await expect(page.getByRole("complementary", { name: "Workspace navigation" }).getByRole("link", { name: `Second ${run}` })).toHaveAttribute("aria-current", "page");
  await page.getByRole("button", { name: "Board actions" }).click();
  await page.getByRole("menu", { name: "Board actions" }).getByRole("menuitem", { name: "Duplicate" }).click();
  await expect(page.getByRole("heading", { name: `Second ${run} (copy)` })).toBeVisible();

  // The project's "…" menu next to its title: Trash, then Import CSV by keyboard; axe with it open.
  await page.goto(`/?workspace=${workspace}&project=${project}&tab=issues`);
  await projectAction(page, "Trash");
  await expect(page).toHaveURL(/trash=1/u);
  await expect(page.getByRole("heading", { name: "Trash", exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: `Restore ${issue.key}` })).toBeVisible();
  const projectMenu = page.locator(".page-title").getByRole("button", { name: `Actions for project ${name}` });
  await projectMenu.focus();
  await page.keyboard.press("Enter");
  await expect(page.getByRole("menu", { name: `Actions for project ${name}` }).getByRole("menuitem")).toHaveText(["Trash", "Import CSV"]);
  await axe(page, "project menu");
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("Enter");
  await expect(page).toHaveURL(/csv=1/u);
  await expect(page.getByRole("heading", { name: "Import CSV" })).toBeVisible();
  await expect(projectMenu).toBeFocused();

  // The same menu on the project's sidebar row.
  const nav = page.getByRole("complementary", { name: "Workspace navigation" });
  await page.goto(`/?workspace=${workspace}&project=${project}`);
  await nav.getByRole("button", { name: `Actions for project ${name}` }).click();
  await page.getByRole("menu", { name: `Actions for project ${name}` }).getByRole("menuitem", { name: "Trash" }).click();
  await expect(page.getByRole("heading", { name: "Trash", exact: true })).toBeVisible();

  // 2.0 links still open the moved pages.
  await page.goto(`/?workspace=${workspace}&project=${project}&trash=1`);
  await expect(page.getByRole("button", { name: `Restore ${issue.key}` })).toBeVisible();
  await page.goto(`/?workspace=${workspace}&project=${project}&csv=1`);
  await expect(page.getByRole("heading", { name: "Import CSV" })).toBeVisible();

  // ⌘K: Trash and Import CSV for the project.
  await page.goto(`/?workspace=${workspace}&project=${project}`);
  await expect(board).toBeVisible();
  for (const [command, url, heading] of [[`Trash in ${name}`, /trash=1/u, "Trash"], [`Import CSV into ${name}`, /csv=1/u, "Import CSV"]] as const) {
    await page.keyboard.press("ControlOrMeta+K");
    await page.getByRole("combobox", { name: "Type a command or search" }).fill(command);
    await expect(page.getByRole("option", { name: `Projects ${command}` })).toHaveAttribute("aria-selected", "true");
    await page.keyboard.press("Enter");
    await expect(page).toHaveURL(url);
    await expect(page.getByRole("heading", { name: heading, exact: true })).toBeVisible();
  }

  // 375px: the toolbar wraps and the board page stays axe-clean.
  await page.setViewportSize({ width: 375, height: 812 });
  await page.goto(`/?workspace=${workspace}&project=${project}`);
  await expect(board.getByRole("button", { name: "View options" })).toBeVisible();
  await axe(page, "board toolbar at 375px");
});
