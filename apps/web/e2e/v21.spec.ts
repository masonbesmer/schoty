import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Page } from "@playwright/test";
import { base, expectSwitcher, login, projectAction, toDocumentEnd, viewOptions, issueSettled } from "./helpers.ts";

// v2.1 journeys (docs/28-v2.1.md, ADR 0084). V21-3: the project toolbar and the moved actions (X01, X02).
test.describe.configure({ mode: "serial", timeout: 120_000 });

const wcag = ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"];
const run = Date.now().toString(36).slice(-6);

async function call<T>(page: Page, method: "GET" | "POST" | "PUT", path: string, body?: object, headers: Record<string, string> = {}, status = 200): Promise<T> {
  const response = await page.request.fetch(`/api/v4${path}`, { method, headers: { Origin: base, ...headers }, ...(body && { data: body }) });
  expect(response.status(), `${method} ${path}: ${await response.text()}`).toBe(status);
  return await response.json() as T;
}
const once = () => ({ "Idempotency-Key": crypto.randomUUID() });
async function axe(page: Page, what: string) {
  await issueSettled(page);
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

  // Board: the project header (ADR 0091; the switcher holds Issues and Board), no edit buttons and no list of other boards under the columns.
  await page.goto(`/?workspace=${workspace}&project=${project}`);
  await expectSwitcher(page, "Board");
  const board = page.getByRole("region", { name: "Board", exact: true });
  await expect(board.getByRole("region", { name: /^To do/u })).toBeVisible();
  for (const gone of ["Edit columns", "View settings", "Duplicate", "New project board"]) await expect(page.getByRole("button", { name: gone })).toHaveCount(0);
  await expect(page.getByRole("heading", { name: "Other boards and views" })).toHaveCount(0);
  await expect(page.getByRole("link", { name: "Link to this board" })).toHaveCount(0);
  await expect(board.getByRole("button", { name: "View options" })).toBeVisible();
  await expect(board.getByRole("button", { name: "Filter", exact: true })).toBeVisible();
  await expect(board.getByRole("combobox", { name: "Epic" })).toHaveCount(0);
  // A00-1: the columns scroll in their own area, which the keyboard can reach (axe scrollable-region-focusable).
  await expect(board.getByRole("region", { name: "Board columns" })).toHaveAttribute("tabindex", "0");
  await axe(page, "board toolbar");

  // View options holds the board's sort; its popover passes axe.
  const options = await viewOptions(page);
  await expect(options.getByRole("combobox", { name: "Sort", exact: true })).toHaveValue("");
  await axe(page, "board view options");
  await page.keyboard.press("Escape");
  await expect(options).toBeHidden();

  // The board's "…" menu: Edit columns, View settings, Duplicate and Copy link, by keyboard.
  const boardMenu = page.getByRole("button", { name: "Board actions" });
  await boardMenu.focus();
  await page.keyboard.press("Enter");
  const menu = page.getByRole("menu", { name: "Board actions" });
  await expect(menu.getByRole("menuitem")).toHaveText(["Edit columns", "View settings", "Duplicate", "Copy link to this board"]);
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
  // V21-9: a second board is a saved view, made from View options and listed under its project.
  await (await viewOptions(page)).getByRole("button", { name: "Save as view…" }).click();
  const create = page.getByRole("dialog", { name: "Save as view" });
  await create.getByLabel("Name").fill(`Second ${run}`);
  await create.getByRole("button", { name: "Save view" }).click();
  await expect(page.getByRole("heading", { name: `Second ${run}` })).toBeVisible();
  await expect(page.getByRole("region", { name: /^To do/u })).toBeVisible();
  await expect(page.locator(".project-pages").getByRole("link", { name: `Second ${run} in ${name}` })).toHaveAttribute("aria-current", "page");
  await page.getByRole("button", { name: "Board actions" }).click();
  await page.getByRole("menu", { name: "Board actions" }).getByRole("menuitem", { name: "Duplicate" }).click();
  await expect(page.getByRole("heading", { name: `Second ${run} (copy)` })).toBeVisible();
  // A06-5: the copy has the board's columns. A06-6: Delete board asks first, then removes the copy and opens its project.
  await expect(page.getByRole("region", { name: /^To do/u })).toBeVisible();
  await page.getByRole("button", { name: "Board actions" }).click();
  await page.getByRole("menu", { name: "Board actions" }).getByRole("menuitem", { name: "Delete board" }).click();
  const confirm = page.getByRole("dialog", { name: `Delete Second ${run} (copy)?` });
  await confirm.getByRole("button", { name: "Delete", exact: true }).click();
  await expect(page.getByRole("region", { name: "Board", exact: true })).toBeVisible();
  await expect(page.locator(".project-pages").getByRole("link", { name: `Second ${run} (copy) in ${name}` })).toHaveCount(0);
  await expect(page.locator(".project-pages").getByRole("link", { name: `Second ${run} in ${name}` })).toBeVisible();

  // The project's "…" menu next to its title: Trash, then Import CSV by keyboard, then (the owner administers the
  // project, ADR 0133) Project settings; axe with it open.
  await page.goto(`/?workspace=${workspace}&project=${project}&tab=issues`);
  await projectAction(page, "Trash");
  await expect(page).toHaveURL(/trash=1/u);
  await expect(page.getByRole("heading", { name: "Trash", exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: `Restore ${issue.key}` })).toBeVisible();
  const projectMenu = page.locator(".view-head").getByRole("button", { name: `Actions for project ${name}` });
  await projectMenu.focus();
  await page.keyboard.press("Enter");
  await expect(page.getByRole("menu", { name: `Actions for project ${name}` }).getByRole("menuitem")).toHaveText(["Trash", "Import CSV", "Project settings"]);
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
    await expect(page.getByRole("option", { name: command, exact: true })).toHaveAttribute("aria-selected", "true");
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

test("V21-4: grouped issue rows, collapse and group quick add survive reload, empty values draw nothing, 2.0 links", async ({ page, browser }) => {
  const workspace = await setup(page);
  const project = (await call<{ id: string }>(page, "POST", `/workspaces/${workspace}/projects`,
    { slug: `rows-${run}`, key: `R${run.toUpperCase()}`, name: `Rows ${run}`, visibility: "private" }, {}, 201)).id;
  type Issue = { id: string; key: string; version: number; status: string };
  const issue = (title: string, extra: object = {}) => call<Issue>(page, "POST", `/workspaces/${workspace}/issues`, { projectId: project, title, ...extra }, once(), 201);
  const full = await issue(`Full ${run}`, { priority: "high", dueDate: "2026-12-24" });
  const bare = await issue(`Bare ${run}`);
  let done = await issue(`Finished ${run}`);
  for (const transitionId of ["00000000-0000-4000-8000-000000000001", "00000000-0000-4000-8000-000000000002", "00000000-0000-4000-8000-000000000003"]) {
    done = await call<Issue>(page, "POST", `/workspaces/${workspace}/issues/${done.id}/transition`, { transitionId }, { "If-Match": `"${String(done.version)}"`, ...once() });
  }
  const list = `/?workspace=${workspace}&project=${project}&tab=issues`;
  const headings = page.locator(".view-group h3");
  const row = (item: { key: string }) => page.locator(".issue-row[data-issue]").filter({ has: page.locator("code", { hasText: item.key }) });

  // Grouped by status without group=; Backlog (V21-5), Done and Canceled start collapsed; no header row and no quick-add form at rest.
  await page.goto(list);
  await expect(headings).toHaveText(["Backlog 2", "To do 0", "In progress 0", "Done 1", "Canceled 0"]);
  await expect(page.getByRole("columnheader")).toHaveCount(0);
  // A closed popover (the filter field of "Add a filter") holds its input out of sight.
  await expect(page.locator("#main-content input:not([type=checkbox], [type=radio])").filter({ visible: true })).toHaveCount(0);
  const doneGroup = page.getByRole("button", { name: "Done 1" });
  await expect(doneGroup).toHaveAttribute("aria-expanded", "false");
  await expect(row(done)).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Backlog 2" })).toHaveAttribute("aria-expanded", "false");
  await page.getByRole("button", { name: "Backlog 2" }).click();

  // A row reads key, title and status; inside a status group the header names the status and the row draws none,
  // ungrouped it is the lozenge.
  await expect(page.getByRole("listitem", { name: `${full.key} Full ${run}, Backlog` })).toBeVisible();
  await expect(row(full).locator(".lozenge, .row-status")).toHaveCount(0);
  // Empty values draw nothing: no priority, due date, assignee or type text on the bare row.
  await expect(row(full).locator(".row-priority svg")).toHaveCount(1);
  await expect(row(full).locator("time").filter({ visible: true })).toHaveAttribute("datetime", "2026-12-24");
  await expect(row(bare).locator(".row-priority > *")).toHaveCount(0);
  await expect(row(bare).locator(".row-meta")).toBeHidden();
  for (const text of ["No priority", "—", "Task", "No assignee"]) await expect(row(bare)).not.toContainText(text);

  // Collapse and expand are remembered on this device.
  await doneGroup.click();
  await expect(row(done)).toBeVisible();
  await page.getByRole("button", { name: "Backlog 2" }).click();
  await expect(row(full)).toHaveCount(0);
  await page.reload();
  await expect(page.getByRole("button", { name: "Done 1" })).toHaveAttribute("aria-expanded", "true");
  await expect(page.getByRole("button", { name: "Backlog 2" })).toHaveAttribute("aria-expanded", "false");
  await expect(row(done)).toBeVisible();
  await page.getByRole("button", { name: "Backlog 2" }).click();

  // Quick add in To do and In progress: created, then moved there through the workflow's transitions; Escape closes.
  const add = page.getByRole("button", { name: "New issue in To do", exact: true });
  await add.click();
  const field = page.getByRole("textbox", { name: "New issue in To do" });
  await expect(field).toBeFocused();
  await axe(page, "group quick add");
  await page.keyboard.press("Escape");
  await expect(field).toHaveCount(0);
  await expect(add).toBeFocused();
  for (const [group, status] of [["To do", "todo"], ["In progress", "active"]] as const) {
    await page.getByRole("button", { name: `New issue in ${group}`, exact: true }).click();
    await page.getByRole("textbox", { name: `New issue in ${group}` }).fill(`Added ${status} ${run}`);
    await page.keyboard.press("Enter");
    await expect(page.locator("#announcer")).toHaveText(new RegExp(`^Created \\S+ in ${group}\\.$`, "u"));
    await expect(page.getByRole("region", { name: group, exact: true }).getByRole("listitem", { name: new RegExp(`Added ${status} ${run}, ${group}$`, "u") })).toBeVisible();
    const found = await call<{ items: (Issue & { title: string })[] }>(page, "POST", `/workspaces/${workspace}/issues/query`, { filter: { kind: "project", id: project } });
    expect(found.items.find((item) => item.title === `Added ${status} ${run}`)?.status).toBe(status);
  }
  await page.reload();
  await expect(headings).toHaveText(["Backlog 2", "To do 1", "In progress 1", "Done 1", "Canceled 0"]);

  // Display properties: priority off survives a reload through columns=.
  await (await viewOptions(page)).getByRole("group", { name: "Display properties" }).getByRole("checkbox", { name: "Priority", exact: true }).uncheck();
  await page.keyboard.press("Escape");
  await expect(row(full).locator(".row-priority svg")).toHaveCount(0);
  await page.reload();
  expect(new URL(page.url()).searchParams.get("columns")).toBe("key,title,type,status,labels,due-date,assignees");
  await expect(row(full).locator(".row-priority svg")).toHaveCount(0);
  await expect(row(full).locator("time").filter({ visible: true })).toBeVisible();

  // 2.0 links: group= and columns= render the same issues as the API; group=none is ungrouped with the lozenge.
  const keys = async () => (await page.locator(".issue-row code").filter({ visible: true }).allTextContents()).sort();
  const all = (await call<{ items: Issue[] }>(page, "POST", `/workspaces/${workspace}/issues/query`, { filter: { kind: "project", id: project } })).items;
  await page.goto(`${list}&group=priority&columns=key,title,priority`);
  await expect(headings).toHaveText(["High 1", "No priority 4"]);
  expect(await keys()).toEqual(all.map((item) => item.key).sort());
  await page.goto(`${list}&group=none`);
  await expect(page.locator(".issue-row[data-issue]")).toHaveCount(all.length);
  await expect(headings).toHaveCount(0);
  expect(await keys()).toEqual(all.map((item) => item.key).sort());
  await expect(row(full).locator(".lozenge").filter({ visible: true })).toHaveText("Backlog");
  await axe(page, "ungrouped issue rows");

  // The checkbox shows on hover or focus, and stays once anything is selected.
  await page.goto(list);
  const check = row(full).locator(".row-check");
  await page.mouse.move(0, 0);
  await expect(check).toHaveCSS("opacity", "0");
  await row(full).hover();
  await expect(check).toHaveCSS("opacity", "1");
  await check.getByRole("checkbox").check();
  await page.mouse.move(0, 0);
  await expect(row(bare).locator(".row-check")).toHaveCSS("opacity", "1");
  await expect(page.getByRole("region", { name: "Bulk edit" })).toContainText("1 selected");
  await axe(page, "issue rows with a selection");
  await page.getByRole("button", { name: "Clear selection" }).click();

  // A status the workflow can't reach from its first status: created there and said so.
  const strict = (await call<{ id: string }>(page, "POST", `/workspaces/${workspace}/projects`,
    { slug: `strict-rows-${run}`, key: `S${run.toUpperCase()}`, name: `Strict rows ${run}`, visibility: "private" }, {}, 201)).id;
  const status = (id: string, category: string) => ({ id, name: id, category, color: "#456789" });
  const flow = await call<{ id: string }>(page, "POST", `/workspaces/${workspace}/workflows`, { name: `Strict rows ${run}`, definition: {
    initialStatus: "idea", statuses: [status("idea", "backlog"), status("ready", "todo"), status("shipped", "done")],
    transitions: [{ id: crypto.randomUUID(), name: "Ship", from: "ready", to: "shipped" }],
  } }, once(), 201);
  const flowPath = `/workspaces/${workspace}/workflows/${flow.id}`;
  const { previewToken } = await call<{ previewToken: string }>(page, "POST", `${flowPath}/preview`, { mappings: [] }, { "If-Match": "\"1\"" });
  await call(page, "POST", `${flowPath}/publish`, { mappings: [], previewToken }, { "If-Match": "\"1\"", ...once() });
  // Workflows allow any status to any status by default (ADR 0093); this one keeps only its defined transitions.
  { const stored = await page.request.get(`/api/v4${flowPath}`);
    await call(page, "PUT", `${flowPath}/settings`, { openTransitions: false }, { "If-Match": stored.headers().etag ?? "" }); }
  const etag = (await page.request.get(`/api/v4/workspaces/${workspace}/projects/${strict}`)).headers().etag ?? "";
  await call(page, "PUT", `/workspaces/${workspace}/projects/${strict}/issue-types/task/workflow`, { workflowId: flow.id, version: 1 }, { "If-Match": etag });
  await page.goto(`/?workspace=${workspace}&project=${strict}&tab=issues`);
  await page.getByRole("button", { name: "New issue in ready", exact: true }).click();
  await page.getByRole("textbox", { name: "New issue in ready" }).fill(`Unreachable ${run}`);
  await page.keyboard.press("Enter");
  await expect(page.locator("#announcer")).toHaveText(/ in idea; no transition of its workflow leads from there to ready\.$/u);
  await page.getByRole("button", { name: "idea 1", exact: true }).click();
  await expect(page.getByRole("region", { name: "idea", exact: true }).getByRole("listitem", { name: new RegExp(`Unreachable ${run}, idea$`, "u") })).toBeVisible();

  // Under a coarse pointer "…" is always shown. The narrow list keeps no checkbox gutter (ADR 0183): Select in the row's menu
  // starts a selection, and the checkboxes stand while one is on, with 44px targets. 375px stays axe-clean in both states.
  const touch = await (await browser.newContext({ baseURL: base, viewport: { width: 375, height: 812 }, isMobile: true, hasTouch: true, storageState: await page.context().storageState() })).newPage();
  await touch.goto(list);
  const touchRow = touch.locator(".issue-row[data-issue]").filter({ has: touch.locator("code", { hasText: full.key }) });
  const touchCheck = touchRow.locator(".row-check");
  const touchActions = touchRow.getByRole("button", { name: `Actions for ${full.key}` });
  await expect(touchActions).toHaveCSS("opacity", "1");
  await expect(touchCheck).toBeHidden();
  await axe(touch, "issue rows at 375px, coarse pointer");
  await touchActions.tap();
  await touch.getByRole("menuitem", { name: "Select", exact: true }).tap();
  await expect(touchCheck.getByRole("checkbox")).toBeChecked();
  await expect(touchCheck).toHaveCSS("opacity", "1");
  expect((await touchCheck.boundingBox())?.height ?? 0).toBeGreaterThanOrEqual(44);
  await axe(touch, "issue rows at 375px with a selection, coarse pointer");
  await touch.context().close();
});

test("V21-5: Backlog as an Issues mode, tab=backlog links, counts, reorder off while filtered, Epic chip, Move to board from the menu", async ({ page }) => {
  const workspace = await setup(page);
  const name = `Modes ${run}`;
  const project = (await call<{ id: string }>(page, "POST", `/workspaces/${workspace}/projects`,
    { slug: `modes-${run}`, key: `M${run.toUpperCase()}`, name, visibility: "private" }, {}, 201)).id;
  type Issue = { id: string; key: string; version: number; status: string };
  const issue = (title: string, extra: object = {}) => call<Issue>(page, "POST", `/workspaces/${workspace}/issues`, { projectId: project, title, ...extra }, once(), 201);
  const [first, second] = [await issue(`First ${run}`, { priority: "high" }), await issue(`Second ${run}`)];
  const epic = await issue(`Epic ${run}`, { type: "epic" });
  const child = await issue(`Child ${run}`, { parentId: epic.id });
  let planned = await issue(`Planned ${run}`);
  planned = await call<Issue>(page, "POST", `/workspaces/${workspace}/issues/${planned.id}/transition`, { transitionId: "00000000-0000-4000-8000-000000000001" },
    { "If-Match": `"${String(planned.version)}"`, ...once() });
  const backlogTotal = async () => (await call<{ total: number }>(page, "GET", `/workspaces/${workspace}/projects/${project}/backlog`)).total;
  expect(await backlogTotal()).toBe(4);
  const backlog = page.getByRole("region", { name: "Backlog", exact: true });
  const row = (item: { key: string }) => page.locator(".issue-row[data-issue]").filter({ has: page.locator("code", { hasText: item.key }) });

  // A 2.0 tab=backlog link lands on Issues in Backlog mode; Issues and Board in the header's switcher, four pages in the sidebar.
  await page.goto(`/?workspace=${workspace}&project=${project}&tab=backlog`);
  await expect(page.getByRole("radio", { name: "Backlog" })).toBeChecked();
  await expectSwitcher(page, "Issues");
  const nav = page.getByRole("complementary", { name: "Workspace navigation" });
  for (const label of ["Board", "Issues", "Epics", "Milestones"]) await expect(nav.getByRole("link", { name: `${label} of ${name}`, exact: true })).toBeVisible();
  await expect(nav.getByRole("link", { name: `Backlog of ${name}` })).toHaveCount(0);
  await expect(backlog.getByRole("button", { name: "Backlog 4" })).toHaveAttribute("aria-expanded", "true");
  await expect(backlog.getByRole("listitem")).toHaveCount(4);
  await expect(row(first)).toHaveAttribute("draggable", "true");
  await expect(row(first).getByRole("link")).toHaveAttribute("aria-keyshortcuts", "Alt+ArrowUp Alt+ArrowDown");
  await expect(row(planned)).toHaveCount(0);
  await axe(page, "backlog mode");

  // All: the Backlog group starts collapsed and counts the same issues as Backlog mode.
  await page.getByRole("radio", { name: "All" }).check();
  await expect(page).not.toHaveURL(/mode=/u);
  await expect(page.getByRole("button", { name: "Backlog 4" })).toHaveAttribute("aria-expanded", "false");
  await expect(row(first)).toHaveCount(0);
  await expect(row(planned)).toBeVisible();
  // The arrow keys move between modes: Active shows the To do and In progress categories only.
  await page.getByRole("radio", { name: "All" }).focus();
  await page.keyboard.press("ArrowRight");
  await expect(page.getByRole("radio", { name: "Active" })).toBeChecked();
  await expect(page).toHaveURL(/mode=active/u);
  await expect(page.locator(".view-group h3")).toHaveText(["To do 1", "In progress 0"]);
  await expect(row(planned)).toBeVisible();
  await page.keyboard.press("ArrowRight");
  await expect(page).toHaveURL(/mode=backlog/u);
  await expect(backlog.getByRole("listitem")).toHaveCount(4);

  // Reorder is off while a filter chip or a sort is set, and the page says why.
  await page.goto(`/?workspace=${workspace}&project=${project}&tab=issues&mode=backlog&filter=${encodeURIComponent(JSON.stringify({ kind: "priority", value: "high" }))}`);
  await expect(backlog.getByRole("listitem")).toHaveCount(1);
  await expect(page.getByText("Filtered: clear the filters to reorder the backlog.")).toBeVisible();
  await expect(row(first)).not.toHaveAttribute("draggable", "true");
  await expect(row(first).getByRole("link")).not.toHaveAttribute("aria-keyshortcuts", /Alt/u);
  await page.goto(`/?workspace=${workspace}&project=${project}&tab=issues&mode=backlog&sort=title`);
  await expect(page.getByText("Sorted: choose Backlog order to reorder the backlog.")).toBeVisible();
  await expect(backlog.getByRole("listitem")).toHaveCount(4);
  await expect(page.locator(".issue-row[draggable=true]")).toHaveCount(0);

  // The Epic chip narrows the Issues page and the board to the epic's issues (epic= unchanged).
  await page.goto(`/?workspace=${workspace}&project=${project}&tab=issues&mode=backlog`);
  await page.getByRole("button", { name: "Filter", exact: true }).click();
  await page.getByRole("dialog", { name: "Add a filter" }).getByRole("button", { name: "Epic", exact: true }).click();
  const picker = page.getByRole("dialog", { name: "Filter by Epic" });
  await picker.getByRole("combobox", { name: "Epic" }).fill(epic.key);
  await picker.getByRole("option", { name: `${epic.key} Epic ${run}` }).click();
  await page.keyboard.press("Escape");
  if (await picker.isVisible()) await page.keyboard.press("Escape");
  expect(new URL(page.url()).searchParams.get("epic")).toBe(epic.id);
  // The backlog's epic filter lists the epic's descendants.
  await expect(backlog.getByRole("listitem")).toHaveCount(1);
  await expect(row(child)).toBeVisible();
  await expect(page.getByText("Filtered: clear the filters to reorder the backlog.")).toBeVisible();
  await axe(page, "backlog mode with the Epic chip");
  await page.goto(`/?workspace=${workspace}&project=${project}&epic=${epic.id}`);
  await expect(page.getByRole("button", { name: `Epic: ${epic.key} Epic ${run}`, exact: true })).toBeVisible();
  const toDo = page.getByRole("region", { name: /^To do/u });
  await expect(toDo.getByRole("link")).toHaveCount(0);
  await page.getByRole("button", { name: `Remove filter Epic: ${epic.key} Epic ${run}` }).click();
  expect(new URL(page.url()).searchParams.get("epic")).toBeNull();
  await expect(toDo).toContainText(planned.key);

  // Move to board from the row's "…" menu, then the row's own action; both leave the backlog.
  await page.goto(`/?workspace=${workspace}&project=${project}&tab=issues&mode=backlog`);
  await row(second).getByRole("button", { name: `Actions for ${second.key}` }).click();
  await page.getByRole("menu", { name: `Actions for ${second.key}` }).getByRole("menuitem", { name: "Move to board" }).click();
  await expect(page.locator("#announcer")).toHaveText(`Moved ${second.key} to the board.`);
  await expect(row(second)).toHaveCount(0);
  expect((await call<Issue>(page, "GET", `/workspaces/${workspace}/issues/${second.id}`)).status).toBe("todo");
  await row(first).getByRole("button", { name: `Move to board ${first.key}` }).click();
  await expect(row(first)).toHaveCount(0);
  await expect(backlog.getByRole("button", { name: "Backlog 2" })).toBeVisible();
  expect(await backlogTotal()).toBe(2);

  // An empty backlog is one line with its "+", which adds an issue to the backlog.
  const empty = (await call<{ id: string }>(page, "POST", `/workspaces/${workspace}/projects`,
    { slug: `empty-${run}`, key: `E${run.toUpperCase()}`, name: `Empty ${run}`, visibility: "private" }, {}, 201)).id;
  await page.goto(`/?workspace=${workspace}&project=${empty}&tab=issues&mode=backlog`);
  await expect(backlog.getByRole("button", { name: "Backlog 0" })).toBeVisible();
  await expect(backlog.getByRole("listitem")).toHaveCount(0);
  await backlog.getByRole("button", { name: "New issue in Backlog", exact: true }).click();
  await page.getByRole("textbox", { name: "New issue in Backlog" }).fill(`Fresh ${run}`);
  await page.keyboard.press("Enter");
  await expect(backlog.getByRole("listitem", { name: new RegExp(`Fresh ${run}, Backlog$`, "u") })).toBeVisible();

  // 375px stays axe-clean in Backlog mode.
  await page.setViewportSize({ width: 375, height: 812 });
  await page.goto(`/?workspace=${workspace}&project=${project}&tab=issues&mode=backlog`);
  await expect(backlog.getByRole("listitem")).toHaveCount(2);
  await axe(page, "backlog mode at 375px");
});

test("V21-6: board cards: status icon, key and parent on top, property buttons with popups, Move… in the menu, card fields on and off", async ({ page }) => {
  const workspace = await setup(page);
  const project = (await call<{ id: string }>(page, "POST", `/workspaces/${workspace}/projects`,
    { slug: `cards-${run}`, key: `C${run.toUpperCase()}`, name: `Cards ${run}`, visibility: "private" }, {}, 201)).id;
  type Issue = { id: string; key: string; version: number };
  const me = await call<{ id: string }>(page, "GET", "/me");
  const plan = async (issue: Issue) => call<Issue>(page, "POST", `/workspaces/${workspace}/issues/${issue.id}/transition`,
    { transitionId: "00000000-0000-4000-8000-000000000001" }, { "If-Match": `"${String(issue.version)}"`, ...once() });
  const issue = (title: string, extra: object = {}) => call<Issue>(page, "POST", `/workspaces/${workspace}/issues`, { projectId: project, title, ...extra }, once(), 201);
  const parent = await plan(await issue(`Parent ${run}`));
  const child = await plan(await issue(`Child ${run}`, { parentId: parent.id, priority: "high", dueDate: "2026-12-24", assigneeIds: [me.id] }));
  const views = (await call<{ items: { id: string; projectDefault: boolean; scopeId?: string }[] }>(page, "GET", `/workspaces/${workspace}/views?limit=100`)).items;
  const view = views.find((item) => item.projectDefault && item.scopeId === project)?.id ?? "";
  const toDo = page.getByRole("region", { name: /^To do/u });
  const card = (item: Issue) => page.locator(".board .card").filter({ has: page.locator(".card-key", { hasText: new RegExp(`^${item.key}$`, "u") }) });

  // ADR 0091, the card: the head holds the status icon, the key (the card's link), "› parent" and the assignee avatar;
  // then the title; then the property buttons; the "…" menu in the footer holds Move….
  await page.goto(`/?workspace=${workspace}&project=${project}`);
  await expect(toDo.getByRole("listitem", { name: `${child.key} Child ${run}, To do`, exact: true })).toBeVisible();
  await expect(toDo.locator(".column-head")).toHaveAttribute("data-category", "todo");
  await expect(card(child).locator(".row-status")).toHaveAttribute("data-tooltip", "To do");
  await expect(card(child).locator(".card-parent")).toHaveText(`Parent: Parent ${run}`);
  await expect(card(child).getByRole("link", { name: `${child.key} Child ${run}`, exact: true })).toBeVisible();
  const top = await card(child).locator(".card-key").boundingBox();
  const parentBox = await card(child).locator(".card-parent").boundingBox();
  const title = await card(child).locator(".card-title").boundingBox();
  expect(Math.abs((top?.y ?? 0) - (parentBox?.y ?? 99))).toBeLessThan(4);
  expect(title?.y ?? 0).toBeGreaterThan((top?.y ?? 0) + (top?.height ?? 0) - 1);
  await expect(card(child).getByRole("button", { name: "Priority: High" })).toBeVisible();
  await expect(card(child).locator("time")).toHaveAttribute("datetime", "2026-12-24");
  await expect(card(child).locator(".card-assignee .select-avatar")).toHaveCount(1);
  const actions = await card(child).getByRole("button", { name: `Actions for ${child.key}`, exact: true }).boundingBox();
  expect(actions?.y ?? 0).toBeGreaterThanOrEqual((title?.y ?? 0) + (title?.height ?? 0));
  await expect(card(parent).getByRole("button", { name: "Set priority" })).toBeVisible();
  await axe(page, "board cards");

  // The priority button opens the select popup and saves that one field; the card follows.
  await card(child).getByRole("button", { name: "Priority: High" }).click();
  const popup = page.getByRole("dialog", { name: "Priority: High" });
  await expect(popup.getByRole("combobox", { name: "Priority" })).toHaveAttribute("placeholder", "Set priority…");
  await axe(page, "card priority popup");
  await popup.getByRole("option", { name: "Low" }).click();
  await expect(card(child).getByRole("button", { name: "Priority: Low" })).toBeVisible();
  expect((await call<{ priority: string }>(page, "GET", `/workspaces/${workspace}/issues/${child.id}`)).priority).toBe("low");

  // Hovering a card shows its "…"; Move… there opens the Move dialog.
  await card(child).hover();
  await card(child).getByRole("button", { name: `Actions for ${child.key}`, exact: true }).click();
  await page.getByRole("menu", { name: `Actions for ${child.key}` }).getByRole("menuitem", { name: "Move…", exact: true }).click();
  await expect(page.getByRole("dialog", { name: `Move ${child.key}` })).toBeVisible();
  await page.keyboard.press("Escape");
  // A15-5: cancelling the dialog gives focus back to the card's "…".
  await expect(card(child).getByRole("button", { name: `Actions for ${child.key}`, exact: true })).toBeFocused();

  // Where the column's name is not the status, the card shows the status icon, named.
  const columnsPath = `/workspaces/${workspace}/views/${view}/columns`;
  const board = await call<{ viewVersion: number; columns: { id: string; name: string; mappings: object[] }[] }>(page, "GET", columnsPath);
  await call(page, "PUT", columnsPath, { columns: board.columns.map((column) => ({ ...column, name: column.name === "To do" ? "Next" : column.name })) },
    { "If-Match": `"${String(board.viewVersion)}"` });
  await page.reload();
  const next = page.getByRole("region", { name: /^Next/u });
  await expect(next.getByRole("listitem", { name: `${child.key} Child ${run}, To do`, exact: true })).toBeVisible();
  await expect(card(child).locator(".row-status")).toHaveAttribute("data-tooltip", "To do");
  await expect(card(child).locator(".row-status")).toContainText("To do");

  // Card fields (ADR 0074): all off, then priority back on.
  const setFields = async (cardFields: string[]) => {
    const path = `/workspaces/${workspace}/views/${view}`;
    const stored = await page.request.get(`/api/v4${path}`);
    const current = await stored.json() as { name: string; scope: string; scopeId: string; query: object; display: object };
    await call(page, "PUT", path, { name: current.name, scope: current.scope, scopeId: current.scopeId, query: current.query, display: { ...current.display, cardFields } },
      { "If-Match": stored.headers().etag ?? "" });
    await page.reload();
  };
  await setFields([]);
  await expect(card(child).locator(".card-title")).toBeVisible();
  for (const part of [".row-status", ".card-priority", "time", ".card-assignee"]) await expect(card(child).locator(part), part).toHaveCount(0);
  await expect(card(child).locator(".card-parent")).toBeVisible();
  await expect(next.getByRole("listitem", { name: `${child.key} Child ${run}, To do`, exact: true })).toBeVisible();
  await setFields(["priority"]);
  await expect(card(child).locator(".card-priority")).toBeVisible();
  await expect(card(child).locator("time, .card-assignee, .row-status")).toHaveCount(0);
  await axe(page, "board cards with one field");

  // A06-1: a card moved to the next column with Alt+ArrowRight keeps keyboard focus there, so moves can be chained.
  await card(child).getByRole("link", { name: `${child.key} Child ${run}`, exact: true }).focus();
  await page.keyboard.press("Alt+ArrowRight");
  await expect(page.getByRole("region", { name: /^In progress/u }).getByRole("link", { name: `${child.key} Child ${run}`, exact: true })).toBeFocused();
});

test("V21-7: the issue view reads first; each form opens on demand, saves, cancels with Escape and returns focus; keyboard reaches every action", async ({ page }) => {
  const workspace = await setup(page);
  const project = (await call<{ id: string }>(page, "POST", `/workspaces/${workspace}/projects`,
    { slug: `read-${run}`, key: `D${run.toUpperCase()}`, name: `Read first ${run}`, visibility: "private" }, {}, 201)).id;
  type Issue = { id: string; key: string; version: number };
  const issue = await call<Issue>(page, "POST", `/workspaces/${workspace}/issues`, { projectId: project, title: `Reader ${run}` }, once(), 201);
  const other = await call<Issue>(page, "POST", `/workspaces/${workspace}/issues`, { projectId: project, title: `Other ${run}` }, once(), 201);
  const saved = () => call<{ assigneeIds: string[]; description: unknown }>(page, "GET", `/workspaces/${workspace}/issues/${issue.id}`);
  await page.goto(`/?workspace=${workspace}&project=${project}&tab=issues&issue=${issue.key}`);
  const view = page.getByRole("region", { name: `${issue.key} Reader ${run}` });
  const button = (name: string) => view.getByRole("button", { name, exact: true });

  // At rest: no input, select or text area besides the heading-styled title and the borderless description editor
  // (ADR 0085), which shows its placeholder; empty properties show faint placeholders; empty child, relation and
  // attachment sections draw nothing.
  const editor = view.getByRole("textbox", { name: "Description" });
  await expect(editor.locator("p[data-placeholder^='Add a description…']")).toBeVisible();
  await expect(view.locator(":is(input, textarea, select, [contenteditable='true']):visible:not(.title-input, .ProseMirror)")).toHaveCount(0);
  for (const name of ["Assignees Add assignee", "Labels Add label", "Start date Add date", "Due date Add date"]) await expect(button(name)).toBeVisible();
  for (const region of ["Sub-issues", "Attachments"]) await expect(view.getByRole("region", { name: region })).toHaveCount(0);
  await expect(view.getByRole("group", { name: "Relations" })).toHaveCount(0);
  // Status is the first property (ADR 0086); Watch issue lives in the "…" menu, and Approve too where a transition from
  // the current status needs approvals, which the built-in workflow never does (ADR 0122, A07b-6).
  await expect(view.getByRole("complementary", { name: "Properties" }).getByRole("button").first()).toHaveAccessibleName("Status Backlog");
  await button(`Actions for ${issue.key}`).click();
  await expect(page.getByRole("menu", { name: `Actions for ${issue.key}` }).getByRole("menuitemcheckbox", { name: "Watch issue" })).toBeVisible();
  await expect(page.getByRole("menu", { name: `Actions for ${issue.key}` }).getByRole("menuitem", { name: "Approve" })).toHaveCount(0);
  await page.keyboard.press("Escape");
  await axe(page, "issue view at rest");

  // Keyboard only: Tab from the view reaches every action, in the header, the document and the properties.
  await view.focus();
  const reached = new Set<string>();
  for (let step = 0; step < 100; step++) {
    await page.keyboard.press("Tab");
    reached.add(await page.evaluate(() => {
      const element = document.activeElement;
      const labelled = element?.getAttribute("aria-labelledby")?.split(" ").map((id) => document.getElementById(id)?.textContent ?? "").join(" ");
      return (element?.getAttribute("aria-label") ?? labelled ?? element?.textContent ?? "").trim();
    }));
  }
  for (const name of [`Actions for ${issue.key}`, "Copy link", "Properties", "Close issue", "Status Backlog", "Description", "Attach files", "Add sub-issue",
    "Add a comment", "Priority Set priority", "Assignees Add assignee", "Labels Add label", "Due date Add date"]) {
    expect([...reached], name).toContain(name);
  }
  // The insert row is one Tab stop; the arrow keys go through its buttons (P16-017).
  await view.locator(".description-field").getByRole("button", { name: "Attach files" }).focus();
  for (const name of ["Table", "Mention", "Emoji", "More inserts"]) {
    await page.keyboard.press("ArrowRight");
    await expect(view.locator(".description-field").getByRole("button", { name })).toBeFocused();
  }

  // Description: typing saves itself; selecting text shows the Formatting menu (ADR 0085).
  await editor.click();
  // Three lines first: the (two-row) menu opens above the selection on the fourth line, over neither the title nor the insert row.
  for (const line of ["First line", "Second line", "Third line"]) {
    await page.keyboard.type(line);
    await page.keyboard.press("Enter");
  }
  await page.keyboard.type(`Read me ${run}`);
  await expect(view.getByRole("status").filter({ hasText: /^Saved$/u })).toBeVisible();
  await expect.poll(async () => JSON.stringify((await saved()).description)).toContain(`Read me ${run}`);
  // Select the last word only (Shift+Home selects to the document start on macOS).
  for (let i = 0; i < run.length; i++) await page.keyboard.press("Shift+ArrowLeft");
  const menu = page.getByRole("toolbar", { name: "Formatting" });
  await expect(menu).toBeVisible();
  await axe(page, "issue view with the format menu");
  await menu.getByRole("button", { name: "Bold" }).click();
  await expect(menu.getByRole("button", { name: "Bold" })).toHaveAttribute("aria-pressed", "true");
  await expect.poll(async () => JSON.stringify((await saved()).description)).toContain('"bold"');
  // ArrowRight collapses the selection (End scrolls on macOS); with no selection the menu goes.
  await page.keyboard.press("ArrowRight");
  await expect(menu).toBeHidden();

  // Insert row (ADR 0086): Emoji searches and inserts at the cursor; More inserts a divider; Attach uploads the file
  // to the issue and links it in the text.
  const insert = view.locator(".description-field").getByRole("toolbar", { name: "Insert" });
  await insert.getByRole("button", { name: "Emoji" }).click();
  const emoji = page.getByRole("dialog", { name: "Emoji" });
  await emoji.getByRole("searchbox", { name: "Search emoji" }).fill("rocket");
  await axe(page, "issue view with the emoji picker");
  await page.keyboard.press("ArrowDown");
  await expect(emoji.getByRole("button", { name: "rocket", exact: true })).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(emoji).toBeHidden();
  await expect(editor).toContainText("🚀");
  await insert.getByRole("button", { name: "More inserts" }).click();
  await page.getByRole("menu", { name: "More inserts" }).getByRole("menuitem", { name: "Divider" }).click();
  await expect(editor.locator("hr")).toHaveCount(1);
  // The link goes in a sentence, as people write it (axe exempts inline links only within text). The editor takes focus
  // back a frame after the menu closes.
  await expect(editor).toBeFocused();
  await page.keyboard.type("See ");
  const chooser = page.waitForEvent("filechooser");
  await insert.getByRole("button", { name: "Attach files" }).click();
  await (await chooser).setFiles({ name: "inline.txt", mimeType: "text/plain", buffer: Buffer.from(`Inline ${run}`) });
  await expect(editor.getByRole("link", { name: "inline.txt" })).toBeVisible();
  await expect(view.getByRole("region", { name: "Attachments" }).getByRole("link", { name: "inline.txt" })).toBeVisible();
  await expect.poll(async () => JSON.stringify((await saved()).description)).toContain("inline.txt");

  // Add relation and Attach files are in the issue's "…" menu (ADR 0089); each opens its form in a dialog.
  // Escape cancels and focus returns to "…"; saving closes the dialog.
  const more = button(`Actions for ${issue.key}`);
  const choose = async (item: string) => { await more.click(); await page.getByRole("menuitem", { name: item }).click(); };
  await choose("Add relation…");
  const relation = page.getByRole("dialog", { name: `Add relation: ${issue.key}` }).locator("form.relation-form");
  await expect(relation.getByLabel("Relation")).toBeFocused();
  await axe(page, "issue view with the relation form");
  await page.keyboard.press("Escape");
  await expect(relation).toHaveCount(0);
  await expect(more).toBeFocused();
  await expect(view).toBeVisible();
  await choose("Add relation…");
  // The issue search (A17-6): Enter picks the first match (the exact key), then Add relation.
  // Wait for the search itself: the recent issues listed before it also hold this key, and Enter while the
  // search is still loading has nothing to pick.
  const searched = page.waitForResponse((response) => response.url().includes("/search?"));
  await relation.getByRole("combobox", { name: "Issue" }).fill(other.key);
  await searched;
  await expect(relation.getByRole("listbox", { name: "Issue" }).getByRole("option").first()).toContainText(other.key);
  await relation.getByRole("combobox", { name: "Issue" }).press("Enter");
  await relation.getByRole("button", { name: "Add relation" }).click();
  await expect(relation).toHaveCount(0);
  await expect(more).toBeFocused();
  // Relations are rows of the properties panel: "Related" (ADR 0089).
  await expect(view.getByRole("group", { name: "Relations" }).getByRole("list", { name: "Related" }).getByRole("listitem"))
    .toHaveText(new RegExp(`^${other.key} Other ${run}`, "u"));

  await choose("Attach files…");
  const attach = page.locator(".attach-form");
  await expect(attach.getByLabel("Choose files")).toBeFocused();
  await axe(page, "issue view with the attach form");
  await page.keyboard.press("Escape");
  await expect(attach).toHaveCount(0);
  await expect(more).toBeFocused();
  await choose("Attach files…");
  await attach.getByLabel("Choose files").setInputFiles({ name: "read.txt", mimeType: "text/plain", buffer: Buffer.from(`Read ${run}`) });
  await expect(view.getByRole("region", { name: "Attachments" }).getByRole("link", { name: "read.txt" })).toBeVisible();
  await expect(attach).toHaveCount(0);
  await expect(more).toBeFocused();

  // Add sub-issue (the row while there are no children): the New issue dialog; Escape closes it and focus returns.
  await button("Add sub-issue").press("Enter");
  const create = page.getByRole("dialog", { name: `New sub-issue of ${issue.key}` });
  await expect(create).toBeVisible();
  await axe(page, "new sub-issue dialog");
  await page.keyboard.press("Escape");
  await expect(create).toHaveCount(0);
  await expect(button("Add sub-issue")).toBeFocused();
  await page.keyboard.press("Enter");
  await create.getByLabel("Title").fill(`Kid ${run}`);
  await create.getByRole("button", { name: "Create issue" }).click();
  const kids = view.getByRole("region", { name: "Sub-issues" });
  await expect(kids.getByRole("listitem")).toHaveCount(1);
  await expect(kids.getByRole("link", { name: `Kid ${run}` })).toBeVisible();
  // Sub-issues (ADR 0086): the header collapses the rows (remembered per device); "+" opens the same New issue dialog.
  const toggle = kids.getByRole("button", { name: "Sub-issues (1)" });
  await toggle.click();
  await expect(toggle).toHaveAttribute("aria-expanded", "false");
  await expect(kids.getByRole("listitem")).toHaveCount(0);
  await toggle.click();
  await kids.getByRole("button", { name: "Add sub-issue" }).click();
  await expect(create).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(kids.getByRole("button", { name: "Add sub-issue" })).toBeFocused();
  await axe(page, "issue with sub-issues");

  // Comment (ADR 0086): the box is always there; Send stays off while it is empty; Enter sends, and the box empties and keeps focus.
  const comment = view.getByLabel("Add a comment");
  await expect(button("Send comment")).toBeDisabled();
  await comment.click();
  await axe(page, "issue view with the comment form");
  await comment.fill(`Noted ${run}`);
  await comment.press("Enter");
  await expect(view.locator(".comment").filter({ hasText: `Noted ${run}` })).toBeVisible();
  await expect(comment).toHaveText("");
  await expect(comment).toBeFocused();

  // Properties: the value opens the select popup (ADR 0089); one Escape closes it and focus returns to the value.
  await button("Assignees Add assignee").press("Enter");
  const assignees = view.getByRole("combobox", { name: "Assignees" });
  await expect(assignees).toBeFocused();
  await page.keyboard.type("Workspace Owner");
  await page.keyboard.press("Enter");
  await axe(page, "issue view with the assignee picker");
  await page.keyboard.press("Escape");
  await expect(button("Assignees Workspace Owner")).toBeFocused();
  await expect.poll(async () => (await saved()).assigneeIds).toHaveLength(1);

  // 375px: the read view stacks and stays clean.
  await page.setViewportSize({ width: 375, height: 800 });
  await expect(editor).toBeVisible();
  await expect(view.locator(":is(input, textarea, select, [contenteditable='true']):visible:not(.title-input, .ProseMirror)")).toHaveCount(0);
  await axe(page, "issue view at 375px");
  await page.setViewportSize({ width: 1280, height: 720 });
});

test("V21-8: review fixes: Epic-only filter, board ⌘K commands, comment Escape, unsaved fields, Canceled quick add, full group counts, empty priority", async ({ page }) => {
  const workspace = await setup(page);
  const created = async (slug: string, key: string) => (await call<{ id: string }>(page, "POST", `/workspaces/${workspace}/projects`,
    { slug: `${slug}-${run}`, key: `${key}${run.toUpperCase()}`, name: `${slug} ${run}`, visibility: "private" }, {}, 201)).id;
  const project = await created("fixes", "F");
  type Issue = { id: string; key: string; version: number };
  const issue = (title: string, extra: object = {}, into = project) => call<Issue>(page, "POST", `/workspaces/${workspace}/issues`, { projectId: into, title, ...extra }, once(), 201);
  const epic = await issue(`Epic ${run}`, { type: "epic" });

  // F1: an Epic-only filter offers no Save to view (the chip is the epic= link); another chip still does.
  await page.goto(`/?workspace=${workspace}&project=${project}&epic=${epic.id}`);
  await expect(page.getByRole("button", { name: `Epic: ${epic.key} Epic ${run}`, exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: "Save to view" })).toHaveCount(0);
  await page.goto(`/?workspace=${workspace}&project=${project}&epic=${epic.id}&filter=${encodeURIComponent(JSON.stringify({ kind: "priority", value: "high" }))}`);
  await expect(page.getByRole("button", { name: "Save to view" })).toBeVisible();

  // F2: the board "…" menu's items are ⌘K commands while the board is shown, and each opens its dialog.
  await page.goto(`/?workspace=${workspace}&project=${project}`);
  await expect(page.getByRole("region", { name: /^To do/u })).toBeVisible();
  const palette = async (command: string) => {
    await page.keyboard.press("ControlOrMeta+K");
    await page.getByRole("combobox", { name: "Type a command or search" }).fill(command);
    await expect(page.getByRole("option", { name: command, exact: true })).toHaveAttribute("aria-selected", "true");
    await page.keyboard.press("Enter");
  };
  for (const [command, dialog] of [["Edit columns", "Board columns"], ["View settings", "View settings"]] as const) {
    await palette(command);
    await expect(page.getByRole("dialog", { name: dialog })).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(page.getByRole("dialog", { name: dialog })).toHaveCount(0);
  }
  const views = (await call<{ items: { name: string; projectDefault: boolean; scopeId?: string }[] }>(page, "GET", `/workspaces/${workspace}/views?limit=100`)).items;
  const boardName = views.find((item) => item.projectDefault && item.scopeId === project)?.name ?? "";
  await palette("Duplicate");
  await expect(page.getByRole("heading", { name: `${boardName} (copy)` })).toBeVisible();

  // F3: Escape keeps a comment with text (and the issue view).
  const item = await issue(`Fixes ${run}`);
  await page.goto(`/?workspace=${workspace}&project=${project}&tab=issues&issue=${item.key}`);
  const view = page.getByRole("region", { name: `${item.key} Fixes ${run}` });
  const button = (name: string) => view.getByRole("button", { name, exact: true });
  const comment = view.getByLabel("Add a comment");
  await comment.fill(`Draft ${run}`);
  await page.keyboard.press("Escape");
  await expect(comment).toHaveText(`Draft ${run}`);
  await expect(view).toBeVisible();

  // F8: priority "none" draws no "No priority"; the editable value shows the "Set priority" placeholder.
  const aside = view.getByRole("complementary", { name: "Properties" });
  // The closed priority popover holds the "No priority" choice; nothing on screen says it.
  await expect(aside.getByText("No priority")).toBeHidden();
  await expect(button("Priority Set priority")).toBeVisible();

  // F4: a typed field value survives a click outside the popover, marked "Not saved", and saves after reopening.
  const fieldName = `Note ${run}`;
  const field = await call<{ id: string }>(page, "POST", `/workspaces/${workspace}/fields`, { name: fieldName, kind: "short-text", active: true }, {}, 201);
  const etag = async (id: string) => (await page.request.get(`/api/v4/workspaces/${workspace}/projects/${id}`)).headers().etag ?? "";
  await call(page, "PUT", `/workspaces/${workspace}/projects/${project}/issue-types/task`, { active: true, fields: [{ fieldId: field.id, required: false }] }, { "If-Match": await etag(project) });
  await page.reload();
  await button(`${fieldName} Add value`).click();
  const fields = page.getByRole("dialog", { name: "Fields" });
  await fields.getByLabel(fieldName).fill(`Typed ${run}`);
  // Not a label in the side column: the popover may lie over it, and the page has nothing left to scroll it clear.
  await view.getByText("Activity", { exact: true }).click();
  await expect(fields).toBeHidden();
  await expect(button(`${fieldName} Typed ${run} Not saved`)).toBeVisible();
  await axe(page, "issue view with an unsaved field");
  await button(`${fieldName} Typed ${run} Not saved`).click();
  await expect(fields.getByLabel(fieldName)).toHaveValue(`Typed ${run}`);
  await fields.getByRole("button", { name: "Save fields" }).click();
  await expect(fields).toBeHidden();
  await expect(button(`${fieldName} Typed ${run}`)).toBeVisible();
  await expect.poll(async () => JSON.stringify((await call<{ customFields?: unknown }>(page, "GET", `/workspaces/${workspace}/issues/${item.id}`)).customFields)).toContain(`Typed ${run}`);

  // F5: quick add never passes through Done to reach Canceled; a Done target may step through To do.
  const strict = await created("cancel", "X");
  const status = (id: string, category: string) => ({ id, name: id, category, color: "#456789" });
  const flow = await call<{ id: string }>(page, "POST", `/workspaces/${workspace}/workflows`, { name: `Cancel rows ${run}`, definition: {
    initialStatus: "idea", statuses: [status("idea", "backlog"), status("ready", "todo"), status("shipped", "done"), status("dropped", "canceled")],
    transitions: [{ id: crypto.randomUUID(), name: "Plan", from: "idea", to: "ready" }, { id: crypto.randomUUID(), name: "Ship", from: "ready", to: "shipped" },
      { id: crypto.randomUUID(), name: "Drop", from: "shipped", to: "dropped" }],
  } }, once(), 201);
  const flowPath = `/workspaces/${workspace}/workflows/${flow.id}`;
  const { previewToken } = await call<{ previewToken: string }>(page, "POST", `${flowPath}/preview`, { mappings: [] }, { "If-Match": "\"1\"" });
  await call(page, "POST", `${flowPath}/publish`, { mappings: [], previewToken }, { "If-Match": "\"1\"", ...once() });
  // Workflows allow any status to any status by default (ADR 0093); this one keeps only its defined transitions.
  { const stored = await page.request.get(`/api/v4${flowPath}`);
    await call(page, "PUT", `${flowPath}/settings`, { openTransitions: false }, { "If-Match": stored.headers().etag ?? "" }); }
  await call(page, "PUT", `/workspaces/${workspace}/projects/${strict}/issue-types/task/workflow`, { workflowId: flow.id, version: 1 }, { "If-Match": await etag(strict) });
  await page.goto(`/?workspace=${workspace}&project=${strict}&tab=issues`);
  for (const [target, said] of [["dropped", / in idea; no transition of its workflow leads from there to dropped\.$/u], ["shipped", /^Created \S+ in shipped\.$/u]] as const) {
    await page.getByRole("button", { name: `New issue in ${target}`, exact: true }).click();
    await page.getByRole("textbox", { name: `New issue in ${target}` }).fill(`To ${target} ${run}`);
    await page.keyboard.press("Enter");
    await expect(page.locator("#announcer")).toHaveText(said);
  }

  // F6: with more issues than one page, All's collapsed Backlog count equals Backlog mode's.
  const large = await created("counts", "N");
  for (let batch = 0; batch < 5; batch++) await Promise.all(Array.from({ length: 11 }, (_, at) => issue(`Count ${String(batch * 11 + at)} ${run}`, {}, large)));
  await page.goto(`/?workspace=${workspace}&project=${large}&tab=issues`);
  // The page says how many there are; each status group counts and loads its own (P07-013).
  await expect(page.getByText("55 issues", { exact: true })).toBeVisible();
  await expect(page.locator(".view-group h3")).toHaveText(["Backlog 55", "To do 0", "In progress 0", "Done 0", "Canceled 0"]);
  // Each status group pages on its own: Backlog's "Show 5 more" sits at its foot, and focus moves to the first issue it loads.
  await page.getByRole("button", { name: "Backlog 55" }).click();
  const backlogGroup = page.getByRole("region", { name: "Backlog", exact: true });
  await expect(backlogGroup.locator(".issue-row[data-issue]")).toHaveCount(50);
  await expect(page.getByRole("button", { name: "Load more" })).toHaveCount(0);
  await backlogGroup.getByRole("button", { name: "Show 5 more in Backlog" }).click();
  await expect(backlogGroup.locator(".issue-row[data-issue]")).toHaveCount(55);
  await expect(backlogGroup.locator(".issue-row[data-issue]").nth(50).locator(".row-title > a")).toBeFocused();
  await expect(page.getByText("55 issues", { exact: true })).toBeVisible();
  await page.getByRole("radio", { name: "Backlog" }).check();
  await expect(page.getByRole("region", { name: "Backlog", exact: true }).getByRole("button", { name: "Backlog 55" })).toBeVisible();
});

test("V21-9: Save as view from Issues makes a list view listed under its project", async ({ page }) => {
  const workspace = await setup(page);
  const name = `Saved ${run}`;
  const project = (await call<{ id: string }>(page, "POST", `/workspaces/${workspace}/projects`,
    { slug: `saved-${run}`, key: `V${run.toUpperCase()}`, name, visibility: "private" }, {}, 201)).id;
  for (const [title, priority] of [[`Urgent ${run}`, "high"], [`Later ${run}`, "low"]] as const) {
    await call(page, "POST", `/workspaces/${workspace}/issues`, { projectId: project, title, priority }, once(), 201);
  }
  const high = encodeURIComponent(JSON.stringify({ kind: "priority", value: "high" }));
  await page.goto(`/?workspace=${workspace}&project=${project}&tab=issues&group=none&filter=${high}`);
  await expect(page.getByRole("link", { name: new RegExp(`Urgent ${run}`, "u") })).toBeVisible();
  await expect(page.getByRole("button", { name: "New board" })).toHaveCount(0);

  // Escape closes the dialog and returns focus to View options.
  await (await viewOptions(page)).getByRole("button", { name: "Save as view…" }).click();
  const dialog = page.getByRole("dialog", { name: "Save as view" });
  await expect(dialog.getByLabel("Name")).toBeFocused();
  await axe(page, "save as view dialog");
  await page.keyboard.press("Escape");
  await expect(dialog).toHaveCount(0);
  await expect(page.getByRole("button", { name: "View options" })).toBeFocused();

  await (await viewOptions(page)).getByRole("button", { name: "Save as view…" }).click();
  await dialog.getByLabel("Name").fill(`Hot ${run}`);
  await dialog.getByRole("combobox", { name: "Visible to" }).selectOption("project");
  await dialog.getByRole("button", { name: "Save view" }).click();
  await expect(page.getByRole("heading", { name: `Hot ${run}` })).toBeVisible();
  await expect(page).not.toHaveURL(/filter=/u);
  await expect(page.getByRole("link", { name: new RegExp(`Urgent ${run}`, "u") })).toBeVisible();
  await expect(page.getByRole("link", { name: new RegExp(`Later ${run}`, "u") })).toHaveCount(0);
  const link = page.locator(".project-pages").getByRole("link", { name: `Hot ${run} in ${name}` });
  await expect(link).toHaveAttribute("aria-current", "page");
  await expect(page.getByRole("navigation", { name: "Views" })).toHaveCount(0);

  const views = (await call<{ items: { name: string; scope: string; scopeId?: string; display: { layout: string; grouping: string } }[] }>(page, "GET", `/workspaces/${workspace}/views?limit=100`)).items;
  expect(views.find((view) => view.name === `Hot ${run}`)).toMatchObject({ scope: "project", scopeId: project, display: { layout: "list", grouping: "none" } });
});

test("Issues page: a failed issue-types request leaves the issues in one list, says so and can be tried again; an empty filter result offers Clear filters", async ({ page }) => {
  const workspace = await setup(page);
  const project = (await call<{ id: string }>(page, "POST", `/workspaces/${workspace}/projects`,
    { slug: `failed-${run}`, key: `J${run.toUpperCase()}`, name: `Failed ${run}`, visibility: "private" }, {}, 201)).id;
  await call(page, "POST", `/workspaces/${workspace}/issues`, { projectId: project, title: `Shown ${run}` }, once(), 201);
  const types = `**/api/v4/workspaces/*/projects/${project}/issue-types*`;
  await page.route(types, (route) => route.fulfill({ status: 500, contentType: "application/problem+json", body: JSON.stringify({ title: "Internal error.", status: 500 }) }));
  const list = page.locator("#main-content");
  await page.goto(`/?workspace=${workspace}&project=${project}&tab=issues`);
  // The issues themselves are here: they stand in one list, and a line above it says that names are missing (REV1-3).
  const missing = list.getByRole("status").filter({ hasText: "Some names could not be loaded." });
  await expect(missing).toBeVisible();
  await expect(list.locator(".issue-row[data-issue]")).toHaveCount(1);
  await expect(list.locator(".issue-group")).toHaveCount(0);
  await expect(list.locator(".skeleton-rows")).toHaveCount(0);
  await page.unroute(types);
  await missing.getByRole("button", { name: "Try again" }).click();
  await expect(list.locator(".issue-group").first()).toBeVisible();
  await expect(missing).toHaveCount(0);

  const urgent = encodeURIComponent(JSON.stringify({ kind: "priority", value: "urgent" }));
  await page.goto(`/?workspace=${workspace}&project=${project}&tab=issues&group=none&filter=${urgent}`);
  const empty = list.locator(".empty-state");
  await expect(empty).toContainText("No issues match these filters.");
  await empty.getByRole("button", { name: "Clear filters" }).click();
  await expect(list.getByRole("link", { name: new RegExp(`Shown ${run}`, "u") })).toBeVisible();
  await expect(page.getByRole("button", { name: "Filter", exact: true })).toBeFocused();
});

test("V21-10: QA fixes in the editor, comments and attachments (A05, A14-2, A15-7, A17)", async ({ page, context }) => {
  const workspace = await setup(page);
  const project = (await call<{ id: string }>(page, "POST", `/workspaces/${workspace}/projects`,
    { slug: `qa-ed-${run}`, key: `Q${run.toUpperCase()}`, name: `Editor fixes ${run}`, visibility: "private" }, {}, 201)).id;
  type Issue = { id: string; key: string; version: number; description: unknown };
  type Doc = { content: { type: string; attrs?: Record<string, unknown>; content?: { type: string; attrs?: Record<string, unknown>; text?: string }[] }[] };
  const create = (title: string) => call<Issue>(page, "POST", `/workspaces/${workspace}/issues`, { projectId: project, title }, once(), 201);
  const issue = await create(`Editor ${run}`);
  const other = await create(`Other ${run}`);
  const read = (id = issue.id) => call<Issue>(page, "GET", `/workspaces/${workspace}/issues/${id}`);
  const comments = async () => (await call<{ items: { body?: Doc }[] }>(page, "GET", `/workspaces/${workspace}/issues/${issue.id}/comments?limit=100`)).items;
  const open = async (target: Issue) => {
    await page.goto(`/?workspace=${workspace}&project=${project}&tab=issues&issue=${target.key}`);
    return page.getByRole("region", { name: `${target.key} ${target.key === issue.key ? `Editor ${run}` : `Other ${run}`}` });
  };
  const paste = (editor: ReturnType<Page["locator"]>, html: string) => editor.evaluate((element, value) => {
    const data = new DataTransfer();
    data.setData("text/html", value);
    data.setData("text/plain", "pasted");
    element.dispatchEvent(new ClipboardEvent("paste", { clipboardData: data, bubbles: true, cancelable: true }));
  }, html);
  let view = await open(issue);
  const editor = view.getByRole("textbox", { name: "Description" });
  const saved = view.getByRole("status").filter({ hasText: /^Saved$/u });

  // A15-7: tabbing from the title into the description shows a focus ring; a click does not.
  await view.getByLabel("Title").focus();
  await page.keyboard.press("Tab");
  await expect(editor).toBeFocused();
  await expect(editor).toHaveAttribute("data-keyboard-focus", "");
  expect(await editor.evaluate((element) => getComputedStyle(element).outlineStyle)).toBe("solid");
  await view.getByLabel("Title").focus();
  await editor.click();
  await expect(editor).not.toHaveAttribute("data-keyboard-focus");

  // A05-1: a pasted image with an http:// or relative address is dropped, so typing after it still saves.
  await page.keyboard.type(`Notes ${run}.`);
  await expect(saved).toBeVisible();
  await paste(editor, '<p>Copied from a web page</p><img src="http://example.test/logo.png" alt="logo"><img src="/images/logo.png"><p>more text</p>');
  await page.keyboard.type(` After paste ${run}`);
  await expect.poll(async () => JSON.stringify((await read()).description)).toContain(`After paste ${run}`);
  expect(JSON.stringify((await read()).description)).not.toContain('"image"');
  await expect(view.getByRole("alert")).toHaveCount(0);

  // A05-1: if the server still refuses the document, the alert says why, and the next edit saves by itself.
  await page.route("**/api/v4/workspaces/*/issues/*", (route) => route.request().method() === "PATCH"
    ? route.fulfill({ status: 422, contentType: "application/problem+json",
      body: JSON.stringify({ title: "Check the issue fields.", status: 422, code: "validation_failed", fieldErrors: [{ field: "description", code: "invalid_document" }] }) })
    : route.continue());
  await page.keyboard.type(" refused");
  const refused = view.getByRole("alert").filter({ hasText: "cannot store" });
  await expect(refused).toContainText("Your description edit is still here, in this tab only");
  await page.unroute("**/api/v4/workspaces/*/issues/*");
  await page.keyboard.type(` resumed ${run}`);
  await expect(refused).toHaveCount(0);
  await expect.poll(async () => JSON.stringify((await read()).description)).toContain(`resumed ${run}`);

  // A05-4: an address without a scheme gets https://; javascript: is refused with a reason.
  await page.keyboard.press("Enter");
  await page.keyboard.type("linked");
  for (let i = 0; i < "linked".length; i++) await page.keyboard.press("Shift+ArrowLeft");
  const menu = page.getByRole("toolbar", { name: "Formatting" });
  await menu.getByRole("button", { name: "Link" }).click();
  await page.getByRole("textbox", { name: "Link address" }).fill("javascript:alert(1)");
  await page.keyboard.press("Enter");
  await expect(page.getByRole("alert").filter({ hasText: "Links can be https, http or mailto addresses." })).toBeVisible();
  await page.getByRole("textbox", { name: "Link address" }).fill("example.com/b");
  await page.keyboard.press("Enter");
  await expect.poll(async () => JSON.stringify((await read()).description)).toContain('"href":"https://example.com/b"');

  // A05-5: a checklist item is one line without a bullet; a quote has its bar.
  await page.keyboard.press("ArrowRight");
  await page.keyboard.press("Enter");
  await page.keyboard.type("[ ] task one");
  const task = editor.locator('ul[data-type="taskList"] > li').first();
  await expect(task).toHaveCSS("display", "flex");
  await page.keyboard.press("Enter");
  await page.keyboard.press("Enter");
  await page.keyboard.type("> quoted");
  await expect(editor.locator("blockquote")).toHaveCSS("border-inline-start-width", "3px");
  await expect(saved).toBeVisible();

  // A05-2: leaving the page with a description edit not saved yet asks first; the waiting autosave is sent as the page goes.
  await page.keyboard.type(` last second ${run}`);
  const asked = new Promise<string>((resolve) => { page.once("dialog", (dialog) => { resolve(dialog.type()); void dialog.accept(); }); });
  await page.reload();
  expect(await asked).toBe("beforeunload");
  await expect.poll(async () => JSON.stringify((await read()).description)).toContain(`last second ${run}`);

  // A17-15: after a conflict the latest version can be read in the alert before choosing.
  view = page.getByRole("region", { name: `${issue.key} Editor ${run}` });
  await expect(editor).toContainText(`last second ${run}`);
  const current = await read();
  await editor.click();
  await toDocumentEnd(page);
  await page.keyboard.type(` mine ${run}`);
  const theirs = await page.request.fetch(`/api/v4/workspaces/${workspace}/issues/${issue.id}`, {
    method: "PATCH", headers: { Origin: base, "If-Match": `"${String(current.version)}"` },
    data: { description: { type: "doc", schemaVersion: 1, content: [{ type: "paragraph", content: [{ type: "text", text: `Theirs ${run}` }] }] } },
  });
  expect(theirs.status()).toBe(200);
  const conflict = view.getByRole("alert").filter({ hasText: "This issue changed since you started editing" });
  await conflict.getByText("Show the latest version").click();
  await expect(conflict).toContainText(`Theirs ${run}`);
  await expect(editor).toContainText(`mine ${run}`);
  await conflict.getByRole("button", { name: "Discard my edits" }).click();
  await expect(editor).toContainText(`Theirs ${run}`);

  // A05-3: an unsent comment survives closing the view and switching issues in the session.
  const comment = view.getByRole("textbox", { name: "Add a comment" });
  await comment.click();
  await page.keyboard.type(`Unsent ${run}`);
  await view.getByRole("button", { name: "Close issue" }).click();
  // Backlog starts collapsed on the Issues page (docs/06).
  const backlog = page.getByRole("button", { name: /^Backlog \d/u });
  if (await backlog.getAttribute("aria-expanded") !== "true") await backlog.click();
  await page.getByRole("link", { name: `Other ${run}`, exact: true }).click();
  const second = page.getByRole("region", { name: `${other.key} Other ${run}` });
  await expect(second.getByRole("textbox", { name: "Add a comment" })).not.toContainText(`Unsent ${run}`);
  await second.getByRole("button", { name: "Close issue" }).click();
  await page.getByRole("link", { name: `Editor ${run}`, exact: true }).click();
  await expect(comment).toContainText(`Unsent ${run}`);
  await comment.click();
  await page.keyboard.press("ControlOrMeta+A");
  await page.keyboard.press("Delete");

  // A17-1: More inserts › Code block goes below the line and keeps its mention.
  await page.keyboard.type("Ping ");
  const insert = view.locator(".composer").getByRole("toolbar", { name: "Insert" });
  await insert.getByRole("button", { name: "Mention" }).click();
  await page.getByRole("combobox", { name: "Mention" }).fill("Workspace Owner");
  await page.keyboard.press("Enter");
  await page.keyboard.type("see:");
  await insert.getByRole("button", { name: "More inserts" }).click();
  await page.getByRole("menuitem", { name: "Code block" }).click();
  // Tiptap focuses the text on the next animation frame.
  await expect(comment).toBeFocused();
  await page.keyboard.type("x := 1");
  await view.getByRole("button", { name: "Send comment" }).click();
  await expect.poll(async () => (await comments()).length).toBe(1);
  const first = (await comments())[0]?.body?.content ?? [];
  expect(first[0]?.content?.some((node) => node.type === "mention")).toBe(true);
  expect(first[1]).toMatchObject({ type: "codeBlock", content: [{ text: "x := 1" }] });

  // A17-4: a ```lang fence on its own line after Shift+Enter starts a code block; Enter in it is a new line, not a send.
  await comment.click();
  await page.keyboard.type("can you review?");
  await page.keyboard.press("Shift+Enter");
  await page.keyboard.type("```go");
  await page.keyboard.press("Enter");
  await page.keyboard.type("func main() {");
  await page.keyboard.press("Enter");
  await page.keyboard.type("}");
  await view.getByRole("button", { name: "Send comment" }).click();
  await expect.poll(async () => (await comments()).length).toBe(2);
  const fenced = (await comments()).map((item) => item.body?.content ?? []).find((content) => content.some((node) => node.type === "codeBlock" && node.attrs?.["language"] === "go"));
  expect(fenced?.[0]).toMatchObject({ type: "paragraph", content: [{ text: "can you review?" }] });
  expect(fenced?.[1]?.content?.[0]?.text).toBe("func main() {\n}");

  // A17-5: Edit comment opens with the text focused.
  const entry = view.locator(".entry.comment").filter({ hasText: "can you review?" });
  await entry.hover();
  await entry.getByRole("button", { name: /^More actions/u }).click();
  await page.getByRole("menuitem", { name: "Edit" }).click();
  const editing = page.getByRole("dialog", { name: "Edit comment" });
  await expect(editing.getByRole("textbox", { name: "Comment" })).toBeFocused();
  await editing.getByRole("button", { name: "Cancel" }).click();
  await expect(editing).toHaveCount(0);

  // A05-9: a file name the server refuses says why.
  await page.route("**/attachments/initiate", (route) => route.fulfill({ status: 422, contentType: "application/problem+json",
    body: JSON.stringify({ title: "Check the issue fields.", status: 422, code: "validation_failed", fieldErrors: [{ field: "name", code: "invalid_filename" }] }) }));
  const chooser = page.waitForEvent("filechooser");
  await view.locator(".description-field").getByRole("button", { name: "Attach files" }).click();
  await (await chooser).setFiles({ name: "odd.txt", mimeType: "text/plain", buffer: Buffer.from("odd") });
  await expect(view.locator(".description-field")).toContainText("odd.txt cannot be attached under this name");
  await page.unroute("**/attachments/initiate");
  // A05-6: the server refuses a text-direction override in a new name.
  const bidi = await page.request.fetch(`/api/v4/workspaces/${workspace}/issues/${issue.id}/attachments/initiate`, {
    method: "POST", headers: { Origin: base, "If-Match": `"${String((await read()).version)}"`, ...once() },
    data: { name: "‮gnp.exe", byteSize: 3, sha256: "a".repeat(64) },
  });
  expect(bidi.status()).toBe(422);

  // A14-2: an editor chunk that is gone after an upgrade (404) or answered with a page (wrong MIME type) shows a reload
  // message in place of the editor; the rest of the view stays.
  for (const answer of [{ status: 404, body: "not found", contentType: "text/plain" }, { status: 200, body: "<!doctype html><title>Schoty</title>", contentType: "text/html" }]) {
    const stale = await context.newPage();
    await stale.route(/\/assets\/Editor-[^/]+\.js$/u, (route) => route.fulfill(answer));
    await stale.goto(`/?workspace=${workspace}&project=${project}&tab=issues&issue=${issue.key}`);
    const staleView = stale.getByRole("region", { name: `${issue.key} Editor ${run}` });
    await expect(staleView.getByRole("alert").filter({ hasText: "Schoty was updated" }).first()).toBeVisible();
    await expect(staleView.getByRole("button", { name: "Reload" }).first()).toBeVisible();
    await expect(staleView.getByLabel("Title")).toHaveValue(`Editor ${run}`);
    await stale.close();
  }
});
