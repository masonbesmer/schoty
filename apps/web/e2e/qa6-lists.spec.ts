import { AxeBuilder } from "@axe-core/playwright";
import { expect, test, type Browser, type Locator, type Page } from "@playwright/test";
import { base, login, viewOptions } from "./helpers.ts";

// ADR 0198 (the owner's answers of 2026-12-25): saved lists drawn as the Issues page's table, values changed in place, the arrow
// keys and J, K, H, L in lists and on boards, and Move to Done in a card's menu on touch screens.
test.describe.configure({ timeout: 90_000 });

const run = Date.now().toString(36).slice(-6);
type Issue = { id: string; key: string; version: number; title: string; status: string; priority: string; startDate?: string; dueDate?: string };
const wide = { width: 1440, height: 900 };

async function call<T>(page: Page, method: "GET" | "POST" | "PATCH", path: string, body?: object, version?: number): Promise<T> {
  const response = await page.request.fetch(`/api/v4${path}`, { method, ...(body && { data: body }),
    headers: { Origin: base, ...(method !== "GET" && { "Idempotency-Key": crypto.randomUUID() }), ...(version !== undefined && { "If-Match": `"${String(version)}"` }) } });
  expect(response.ok(), `${method} ${path}: ${String(response.status())} ${await response.text()}`).toBe(true);
  return await response.json() as T;
}

let page: Page;
let ws = "";
let workspace = "";
let lists = "";
let other = "";
const go = (on: Page, query: string) => on.goto(`/?workspace=${workspace}&${query}`);
const project = async (name: string, key: string) => (await call<{ id: string }>(page, "POST", `${ws}/projects`, { slug: `${key.toLowerCase()}-${run}`, key: `${key}${run.toUpperCase()}`, name: `${name} ${run}`, visibility: "workspace" })).id;
async function make(title: string, extra: object = {}, status = "todo", to = lists): Promise<Issue> {
  const made = await call<Issue>(page, "POST", `${ws}/issues`, { projectId: to, title: `${title} ${run}`, ...extra });
  return status === "backlog" ? made : call<Issue>(page, "POST", `${ws}/issues/${made.id}/transition`, { toStatus: status }, made.version);
}
const read = (issue: Issue) => call<Issue>(page, "GET", `${ws}/issues/${issue.id}`);
const row = (on: Page, issue: Issue) => on.locator(`.issue-list [data-issue="${issue.id}"]`);
const title = (on: Page, issue: Issue) => row(on, issue).locator(".row-title > a");
const value = (on: Page, issue: Issue, property: string) => row(on, issue).locator(`[data-edit="${property}"]`);
const said = (on: Page, words: string) => expect(on.locator("#announcer")).toHaveText(words);
const box = async (of: Locator) => { const found = await of.boundingBox(); if (!found) throw new Error("not drawn"); return found; };
const dates = "columns=key,title,type,status,priority,labels,start-date,due-date,assignees";

async function clean(on: Page, where: string) {
  const { violations } = await new AxeBuilder({ page: on }).withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"]).analyze();
  expect(violations.flatMap((item) => item.nodes.map((node) => `${item.id} ${node.target.join(" ")}`)), where).toEqual([]);
}
async function phone(browser: Browser, width: number, height: number) {
  const context = await browser.newContext({ baseURL: base, storageState: await page.context().storageState(), viewport: { width, height }, hasTouch: true, isMobile: true });
  return context.newPage();
}

test.beforeAll(async ({ browser }) => {
  page = await (await browser.newContext({ baseURL: base, viewport: wide })).newPage();
  await page.goto("/login");
  await login(page);
  await expect(page.getByRole("button", { name: /^Account: / }).first()).toBeAttached();
  const { items } = await call<{ items: { id: string; slug: string }[] }>(page, "GET", "/workspaces");
  workspace = items.find((item) => item.slug === "workspace")?.id ?? items[0]?.id ?? "";
  ws = `/workspaces/${workspace}`;
  lists = await project("Lists", "L");
  other = await project("Elsewhere", "E");
});
test.afterAll(async () => { await page.context().close(); });

test("R02b-15: a saved list has the Issues page's columns at the Issues page's places, and names the project when it has several", async () => {
  const issue = await make("Saved shape", { priority: "high", dueDate: "2027-01-08" });
  await make("Waits", {}, "backlog");
  const away = await make("Other project", {}, "todo", other);
  const shape = async () => {
    await expect(title(page, issue)).toBeVisible();
    const parts = [".view-head", ".issue-list", ".row-table-head", `[data-issue="${issue.id}"] > .row-key`, `[data-issue="${issue.id}"] .row-title > a`, `[data-issue="${issue.id}"] .row-due`];
    const boxes = await Promise.all(parts.map((part) => box(page.locator(part).first())));
    return { names: await page.locator(".row-table-head > span, .row-table-head > .row-meta > span").evaluateAll((all) => all.filter((item) => item.checkVisibility() && !item.children.length).map((item) => item.textContent)),
      folded: await page.locator(".issue-group[data-folded]").evaluateAll((all) => all.map((item) => item.getAttribute("aria-label"))),
      places: boxes.map(({ x, y, width }, at) => at < 4 ? [Math.round(x), Math.round(y), Math.round(width)] : Math.round(x)) };
  };
  await go(page, `project=${lists}&tab=issues`);
  const before = await shape();
  expect(before.names).toEqual(["", "", "Key", "Title", "Due", "Assignees", "Updated", "Created", ""]);
  await (await viewOptions(page)).getByRole("button", { name: "Save as view…" }).click();
  const dialog = page.getByRole("dialog", { name: "Save as view" });
  await dialog.getByLabel("Name").fill(`Shape ${run}`);
  await dialog.getByRole("button", { name: "Save", exact: false }).last().click();
  await expect(page.getByRole("heading", { level: 1, name: `Shape ${run}` })).toBeVisible();
  const after = await shape();
  // The empty groups of the page are places for "+", which a saved list does not have: rows start one below the other sooner.
  expect(after.names).toEqual(before.names);
  expect(after.folded).toEqual(before.folded);
  expect(after.places.slice(0, 3)).toEqual(before.places.slice(0, 3));
  for (const at of [3, 4, 5]) expect([after.places[at]].flat()[0]).toBe([before.places[at]].flat()[0]);

  const several = await call<{ id: string }>(page, "POST", `${ws}/views`, { name: `Several ${run}`, scope: "personal", display: { layout: "list", grouping: "none", columns: ["key", "title", "status", "priority"] },
    query: { filter: { kind: "or", children: [{ kind: "project", id: lists }, { kind: "project", id: other }] }, sort: { field: "title", direction: "desc" } } });
  await go(page, `view=${several.id}`);
  await expect(row(page, away).locator(".t-project")).toHaveText(`Project: Elsewhere ${run}`);
  await expect(page.locator(".row-table-head .t-project")).toHaveText("Project");
  // Saved choices hold: no due date column, sorted by title, not grouped.
  await expect(page.locator(".row-table-head .row-due")).toHaveCount(0);
  await expect(page.locator(".issue-group")).toHaveCount(0);
  expect(await page.locator(".issue-list .row-title > a").allTextContents()).toEqual([`Waits ${run}`, `Saved shape ${run}`, `Other project ${run}`]);
  await clean(page, "a saved list of two projects");
  for (const name of ["my-issues", "issues"]) {
    await go(page, `page=${name}`);
    await expect(page.locator("section[data-list=table] .view-head")).toBeVisible();
  }
  await expect(page.locator(".issue-list[data-layout=table] .t-project").first()).toBeVisible();
});

test("R02b-23: status, priority and dates are changed in their cells; the row still opens, and nothing moves", async ({ browser }) => {
  const issue = await make("Cells", { priority: "low", startDate: "2027-01-04", dueDate: "2027-01-08" });
  const bare = await make("Bare cells");
  await go(page, `project=${lists}&tab=issues&group=none&sort=newest&${dates}`);
  const places = () => row(page, issue).evaluate((item) => [...item.querySelectorAll(".row-key, .row-title > a, .lozenge, time, .row-priority svg")].map((part) => { const { x, y, width } = part.getBoundingClientRect(); return [x, y, width].map(Math.round).join(); }));
  await expect(value(page, issue, "status")).toBeVisible();
  const rest = await places();
  await value(page, issue, "status").hover();
  expect(await places()).toEqual(rest);
  // Where nothing is set nothing is drawn, until the pointer is on the row; then every value can be set.
  await expect(value(page, bare, "priority")).toHaveCount(0);
  await row(page, bare).hover();
  await expect(row(page, bare).locator("[data-edit]")).toHaveCount(4);
  await clean(page, "a row under the pointer");
  // Nor does it make a row taller where the dates stand on a line of their own.
  await page.setViewportSize({ width: 1024, height: 768 });
  await page.mouse.move(0, 0);
  const height = (await box(row(page, bare))).height;
  await row(page, bare).hover();
  await expect(value(page, bare, "priority")).toBeVisible();
  expect((await box(row(page, bare))).height).toBe(height);
  await page.setViewportSize(wide);

  await value(page, issue, "priority").click();
  const priority = page.getByRole("dialog", { name: `Priority: ${issue.key}` });
  await expect(priority).toBeVisible();
  await expect(value(page, issue, "priority")).toHaveAttribute("aria-expanded", "true");
  await value(page, issue, "priority").click();
  await expect(priority).toHaveCount(0);
  await value(page, issue, "priority").click();
  await priority.getByRole("option", { name: "High" }).click();
  await expect(row(page, issue).locator(".priority-high")).toBeVisible();
  await said(page, `Set the priority of ${issue.key} to High.`);
  await expect(value(page, issue, "priority")).toBeFocused();

  await value(page, issue, "status").click();
  await page.getByRole("dialog", { name: `Status: ${issue.key}` }).getByRole("option", { name: "In progress" }).click();
  await expect(value(page, issue, "status")).toContainText("In progress");
  await said(page, `Changed the status of ${issue.key} to In progress.`);

  await value(page, issue, "start").click();
  await page.getByRole("dialog", { name: `Start date: ${issue.key}` }).getByRole("button", { name: "Clear" }).click();
  await said(page, `Cleared the start date of ${issue.key}.`);
  await value(page, issue, "due").click();
  const due = page.getByRole("dialog", { name: `Due date: ${issue.key}` });
  await due.getByLabel("Needs to be completed by this date").fill("2027-02-11");
  await due.getByRole("button", { name: "Save" }).click();
  await expect(value(page, issue, "due").locator("time")).toHaveAttribute("datetime", "2027-02-11");
  await expect.poll(async () => { const now = await read(issue); return [now.priority, now.status, now.startDate, now.dueDate]; }).toEqual(["high", "active", undefined, "2027-02-11"]);
  expect(new URL(page.url()).searchParams.get("issue")).toBeNull();
  // Beside the values the row is its title's link, as before.
  const at = await box(row(page, issue));
  await page.mouse.click(at.x + at.width * .45, at.y + at.height / 2);
  await expect(page).toHaveURL(/issue=/u);

  // On a phone the values are text: a tap on one opens the issue.
  const small = await phone(browser, 390, 844);
  await go(small, `project=${lists}&tab=issues&group=none&sort=newest`);
  await expect(row(small, issue)).toBeVisible();
  const mark = await box(row(small, issue).locator(".row-priority svg"));
  await small.touchscreen.tap(mark.x + mark.width / 2, mark.y + mark.height / 2);
  await expect(small).toHaveURL(/issue=/u);
  await small.context().close();
});

test("R02b-23: a change that takes the row away says where it went, and the focus stays at the place", async () => {
  const first = await make("Goes away", { priority: "urgent" });
  const next = await make("Takes its place", { priority: "urgent" });
  await go(page, `project=${lists}&tab=issues&group=priority&sort=created`);
  await value(page, first, "priority").click();
  await page.getByRole("option", { name: "Low" }).click();
  await said(page, `Set the priority of ${first.key} to Low. It is now in the group Low.`);
  await expect(title(page, next)).toBeFocused();
  await go(page, `project=${lists}&tab=issues&group=none&filter=${encodeURIComponent(JSON.stringify({ kind: "priority", value: "urgent" }))}`);
  await value(page, next, "priority").click();
  await page.getByRole("option", { name: "Low" }).click();
  await said(page, `Set the priority of ${next.key} to Low. It is no longer shown in this list.`);
  await expect(row(page, next)).toHaveCount(0);
});

test("R02b-21, R04b-4: the arrows and J, K, H, L go through lists and boards; Tab, typing and menus are as they were", async () => {
  const list = await project("Keys", "K");
  const [one, two, three, four] = [await make("One", { priority: "high" }, "todo", list), await make("Two", {}, "todo", list), await make("Three", {}, "active", list), await make("Four", {}, "done", list)];
  await go(page, `project=${list}&tab=issues&sort=created`);
  await expect(title(page, one)).toBeVisible();
  // From the page itself J goes to the list; the arrows are the page's.
  await page.keyboard.press("ArrowDown");
  await expect(page.locator(".issue-list :focus")).toHaveCount(0);
  await page.keyboard.press("j");
  await expect(title(page, one)).toBeFocused();
  for (const [key, issue] of [["ArrowDown", two], ["j", three], ["k", two], ["ArrowUp", one]] as const) {
    await page.keyboard.press(key);
    await expect(title(page, issue)).toBeFocused();
  }
  // Tab still goes title, menu, next row.
  await page.keyboard.press("Tab");
  await expect(row(page, one).getByRole("button", { name: `Actions for ${one.key}` })).toBeFocused();
  await page.keyboard.press("Tab");
  await expect(row(page, two).getByRole("checkbox")).toBeFocused();
  // Through the values of a row, and down a column, also where nothing is set.
  await title(page, one).focus();
  await page.keyboard.press("h");
  await expect(value(page, one, "priority")).toBeFocused();
  await page.keyboard.press("ArrowDown");
  await expect(value(page, two, "priority")).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(page.getByRole("dialog", { name: `Priority: ${two.key}` })).toBeVisible();
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("Enter");
  await said(page, `Set the priority of ${two.key} to Low.`);
  // A folded group is one stop, which Enter opens.
  await title(page, three).focus();
  await page.keyboard.press("ArrowDown");
  await expect(page.getByRole("button", { name: "Done 1" })).toBeFocused();
  await page.keyboard.press("Enter");
  await page.keyboard.press("ArrowDown");
  await expect(title(page, four)).toBeFocused();
  // Enter opens the issue, and closing it leads back to its row.
  await page.keyboard.press("Enter");
  await expect(page.locator(".issue-view")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(title(page, four)).toBeFocused();
  // Not in a menu, a dialog or a field.
  await page.keyboard.press("Shift+F10");
  await expect(page.getByRole("menu")).toBeVisible();
  await page.keyboard.press("ArrowDown");
  await expect(page.getByRole("menuitem", { name: "Open in new tab" })).toBeFocused();
  await page.keyboard.press("Escape");
  await page.getByRole("button", { name: "New issue in To do" }).click();
  await page.keyboard.type("jkhl");
  await expect(page.getByRole("textbox", { name: "New issue in To do" })).toHaveValue("jkhl");
  await page.keyboard.press("Escape");

  await go(page, `project=${list}`);
  const card = (issue: Issue) => page.locator(`.board [data-issue="${issue.id}"] .card-link`);
  await expect(card(one)).toBeVisible();
  await page.keyboard.press("j");
  await expect(page.locator(".board .card-link:focus")).toHaveCount(1);
  await card(one).focus();
  for (const [key, issue] of [["ArrowRight", three], ["l", four], ["ArrowLeft", three]] as const) {
    await page.keyboard.press(key);
    await expect(card(issue)).toBeFocused();
  }
  await page.keyboard.press("h");
  await page.keyboard.press("ArrowDown");
  await expect(page.locator(".board .column").first().locator(".card-link:focus")).toHaveCount(1);
  // The list of shortcuts names them.
  await page.waitForTimeout(1100);
  await page.keyboard.press("?");
  await expect(page.getByRole("dialog", { name: "Keyboard shortcuts" })).toContainText("Go to the next or previous issue");
  await page.keyboard.press("Escape");
});

test("R04-12: on a touch screen a card's menu moves it to Done in one press, and the reader stays in the lane", async ({ browser }) => {
  const board = await project("Finish", "F");
  const first = await make("Finish me", {}, "todo", board);
  const second = await make("Comes up", {}, "todo", board);
  for (const [width, height] of [[390, 844], [844, 390]] as const) {
    const on = await phone(browser, width, height);
    await go(on, `project=${board}`);
    const issue = width === 390 ? first : second;
    const dots = on.locator(`.board [data-issue="${issue.id}"]`).getByRole("button", { name: `Actions for ${issue.key}` });
    await dots.tap();
    const item = on.getByRole("menuitem", { name: "Move to Done" });
    await expect(item).toBeInViewport({ ratio: 1 });
    expect((await box(item)).height).toBeGreaterThanOrEqual(44);
    await item.tap();
    await expect(on.locator(".board-wrap > [role=status]").first()).toHaveText(`Moved ${issue.key} to Done.`);
    await expect.poll(async () => (await read(issue)).status).toBe("done");
    if (width === 390) {
      await expect(on.locator(`.board [data-issue="${second.id}"] .card-link`)).toBeFocused();
      expect(await on.locator(".board").evaluate((element) => element.scrollLeft)).toBe(0);
    }
    await on.locator(`.board [data-issue="${issue.id}"]`).getByRole("button", { name: `Actions for ${issue.key}` }).tap();
    await expect(on.getByRole("menuitem", { name: "Move…", exact: true })).toBeVisible();
    await expect(on.getByRole("menuitem", { name: "Move to Done" })).toHaveCount(0);
    await on.context().close();
  }
  await go(page, `project=${board}`);
  await page.locator(`.board [data-issue="${first.id}"]`).hover();
  await page.getByRole("button", { name: `Actions for ${first.key}` }).click();
  await expect(page.getByRole("menuitem", { name: "Move…", exact: true })).toBeVisible();
  await expect(page.getByRole("menuitem", { name: /^Move to Done/u })).toHaveCount(0);
});

test("the fields of a project say None where no type requires them", async () => {
  await call(page, "POST", `${ws}/fields`, { name: `Optional ${run}`, kind: "short-text", active: true });
  await go(page, `settings=projects&item=${lists}`);
  await page.getByRole("navigation", { name: "Project settings" }).getByRole("link", { name: "Fields", exact: true }).click();
  const field = page.getByRole("row").filter({ hasText: `Optional ${run}` });
  await expect(field.getByRole("cell").nth(3)).toHaveText("None");
});
