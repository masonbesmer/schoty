import { expect, test, type Page } from "@playwright/test";
import { base, login, moveCard, viewAction } from "./helpers.ts";

// Laws of UX in the views that show many issues: undo instead of confirmation (Tesler's law), adding where the attention is
// (Fitts's and Parkinson's laws), a completion said as one (peak-end rule), filters used daily in one press and dates typed in
// words (Pareto principle, Postel's law), the sort in effect kept in view (working memory), sub-issues under their parent
// (uniform connectedness), rare bulk changes folded (Hick's law), and a CSV import in steps that ends in a result.
test.describe.configure({ timeout: 90_000 });

const run = Date.now().toString(36).slice(-6);
type Issue = { id: string; key: string; version: number; title: string; status: string; dueDate?: string };

async function call<T>(page: Page, method: "GET" | "POST", path: string, body?: object, headers: Record<string, string> = {}): Promise<T> {
  const response = await page.request.fetch(`/api/v4${path}`, { method, ...(body && { data: body }),
    headers: { Origin: base, ...(method !== "GET" && { "Idempotency-Key": crypto.randomUUID() }), ...headers } });
  expect(response.ok(), `${method} ${path}: ${String(response.status())} ${await response.text()}`).toBe(true);
  return await response.json() as T;
}

let page: Page;
let workspace = "";
let ws = "";
let project = "";
const go = (query: string) => page.goto(`/?workspace=${workspace}&project=${project}&${query}`);
async function make(title: string, extra: object = {}, status?: string): Promise<Issue> {
  const made = await call<Issue>(page, "POST", `${ws}/issues`, { projectId: project, title: `${title} ${run}`, ...extra });
  return status ? call<Issue>(page, "POST", `${ws}/issues/${made.id}/transition`, { toStatus: status }, { "If-Match": `"${String(made.version)}"` }) : made;
}
const lane = (name: string) => page.getByRole("region", { name: new RegExp(`^${name} \\d+ cards?$`, "u") });
const row = (issue: Issue) => page.locator(`.issue-list [data-issue="${issue.id}"]`);
const toast = () => page.locator("#toast-text");

test.beforeAll(async ({ browser }) => {
  page = await (await browser.newContext({ baseURL: base, viewport: { width: 1440, height: 900 } })).newPage();
  await page.goto("/login");
  await login(page);
  await expect(page.getByRole("button", { name: /^Account: / }).first()).toBeAttached();
  const { items } = await call<{ items: { id: string; slug: string }[] }>(page, "GET", "/workspaces");
  workspace = items.find((item) => item.slug === "workspace")?.id ?? items[0]?.id ?? "";
  ws = `/workspaces/${workspace}`;
  project = (await call<{ id: string }>(page, "POST", `${ws}/projects`, { slug: `laws-${run}`, key: `LW${run.toUpperCase()}`, name: `Laws ${run}`, visibility: "workspace" })).id;
});
test.afterAll(async () => { await page.context().close(); });

test("Tesler's law: a row's Move to trash asks nothing, and the toast's Undo brings the issue back", async () => {
  const issue = await make("Trash me", {}, "todo");
  await go("tab=issues");
  await row(issue).getByRole("button", { name: `Actions for ${issue.key}`, exact: true }).click();
  const menu = page.getByRole("menu", { name: `Actions for ${issue.key}` });
  // Destructive and last, apart from the rest.
  await expect(menu.getByRole("menuitem").last()).toHaveText("Move to trash");
  await menu.getByRole("menuitem", { name: "Move to trash", exact: true }).click();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect(toast()).toHaveText(`Moved ${issue.key} to the trash.`);
  await expect(row(issue)).toHaveCount(0);
  await page.locator("#toast-action").click();
  await expect(toast()).toHaveText(`Restored ${issue.key}.`);
  await expect(row(issue)).toBeVisible();
});

test("Fitts's and Parkinson's laws: a column's + adds a card in that column, title only, and stays open for the next", async () => {
  await go("");
  const todo = lane("To do");
  const add = todo.getByRole("button", { name: "New issue in To do", exact: true });
  await expect(add).toBeVisible();
  // A whole target on a mouse too.
  expect((await add.boundingBox())?.height ?? 0).toBeGreaterThanOrEqual(32);
  await add.click();
  const field = page.getByRole("textbox", { name: "New issue in To do", exact: true });
  await expect(field).toBeFocused();
  await field.fill(`Typed in the lane ${run}`);
  await field.press("Enter");
  await expect(todo.getByRole("link", { name: new RegExp(`Typed in the lane ${run}`, "u") })).toBeVisible();
  // Open, empty and focused for the next one; Escape gives focus back to the +.
  await expect(field).toHaveValue("");
  await expect(field).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(add).toBeFocused();
  // The foot of the column has the same, where a long column ends.
  await expect(todo.getByRole("button", { name: "Add issue to To do", exact: true })).toBeVisible();
});

test("Peak-end rule and Doherty threshold: a card moved into Done is said to be done, at once, with Undo", async () => {
  const issue = await make("Finish me", {}, "active");
  await go("");
  await expect(lane("In progress").getByRole("link", { name: new RegExp(issue.key, "u") })).toBeVisible();
  await moveCard(page, issue.key);
  const dialog = page.getByRole("dialog", { name: `Move ${issue.key}` });
  // The place is the top, the bottom or after a card named by key and title, found by typing (choice overload, working memory).
  await expect(dialog.getByRole("combobox", { name: "Position" })).toBeVisible();
  await dialog.getByRole("combobox", { name: "Column" }).click();
  await page.getByRole("listbox", { name: "Column" }).getByRole("option", { name: "Done", exact: true }).click();
  await expect(dialog.getByRole("combobox", { name: "Position" })).toHaveText("At the bottom");
  await dialog.getByRole("button", { name: "Move card" }).click();
  await expect(lane("Done").getByRole("link", { name: new RegExp(issue.key, "u") })).toBeVisible();
  await expect(toast()).toHaveText(`${issue.key} is done.`);
  await page.locator("#toast-action").click();
  await expect(lane("In progress").getByRole("link", { name: new RegExp(issue.key, "u") })).toBeVisible();
  await expect.poll(async () => (await call<Issue>(page, "GET", `${ws}/issues/${issue.id}`)).status).not.toBe("done");
});

test("Pareto and Postel: Assigned to me is one press, a due date is typed in words, and the sort in effect is a chip", async () => {
  await go("tab=issues&sort=priority");
  const bar = page.getByRole("group", { name: "Filters" });
  // Working memory: the order the reader chose stays in view and can be taken off.
  await expect(bar.getByText("Sort: Priority")).toBeVisible();
  await bar.getByRole("button", { name: "Remove sort Priority" }).click();
  await expect(page).not.toHaveURL(/sort=/u);
  const mine = bar.getByRole("button", { name: "Assigned to me", exact: true });
  await expect(mine).toHaveAttribute("aria-pressed", "false");
  await mine.click();
  await expect(mine).toHaveAttribute("aria-pressed", "true");
  await expect(bar.locator(".chip-edit")).toHaveText(["Assignee: Me"]);
  await mine.click();
  await expect(bar.locator(".chip-edit")).toHaveCount(0);
  await bar.getByRole("button", { name: "Filter", exact: true }).click();
  const fields = page.getByRole("dialog", { name: "Add a filter" });
  // The daily fields first, a search field for the rest.
  await fields.getByRole("searchbox", { name: "Find a field" }).fill("due");
  await expect(fields.getByRole("button", { name: "Status", exact: true })).toBeHidden();
  await fields.getByRole("button", { name: "Due date", exact: true }).click();
  const due = page.getByRole("dialog", { name: "Filter by Due date" });
  await due.getByLabel("Due date").fill("dec 31 2099");
  await expect(due.getByText("Thursday, December 31, 2099")).toBeVisible();
  await due.getByLabel("Due date").press("Enter");
  await expect(bar.getByRole("button", { name: "Due date before Dec 31, 2099", exact: true })).toBeVisible();
  await bar.getByRole("button", { name: "Clear filters" }).click();
});

test("Uniform connectedness and Hick's law: a sub-issue stands under its parent; rare bulk changes are folded", async () => {
  const parent = await make("Parent row", {}, "todo");
  await make("Between", {}, "todo");
  const child = await make("Child row", { parentId: parent.id }, "todo");
  await go("tab=issues");
  await expect(row(child)).toHaveAttribute("data-depth", "1");
  const order = await page.locator(".issue-list .issue-row[data-issue]").evaluateAll((all) => all.map((item) => (item as HTMLElement).dataset.issue));
  expect(order.indexOf(child.id)).toBe(order.indexOf(parent.id) + 1);
  await row(parent).getByRole("checkbox").check();
  await row(child).getByRole("checkbox").check();
  const bulk = page.getByRole("region", { name: "Bulk edit" });
  await expect(bulk.getByRole("combobox", { name: "Move to status" })).toBeVisible();
  await expect(bulk.getByLabel("Set priority")).toBeVisible();
  await expect(bulk.getByRole("combobox", { name: "Add label" })).toBeHidden();
  await bulk.getByText("More changes").click();
  await expect(bulk.getByRole("combobox", { name: "Add label" })).toBeVisible();
  await bulk.getByRole("button", { name: "Clear selection" }).click();
});

test("Hick's law, Fitts's law and peak-end: a milestone row keeps Edit and Delete in its menu, Delete last, and a save ends on a way to its issues", async () => {
  await call(page, "POST", `${ws}/projects/${project}/milestones`, { name: `Menu ${run}` });
  await go("tab=milestones");
  const item = page.getByRole("listitem", { name: `Menu ${run}` });
  await expect(item.getByRole("button", { name: `Release… Menu ${run}` })).toBeVisible();
  await expect(item.getByRole("button", { name: `Release notes of Menu ${run}` })).toBeVisible();
  await item.hover();
  await item.getByRole("button", { name: `More actions for Menu ${run}` }).click();
  const menu = page.getByRole("menu", { name: `More actions for Menu ${run}` });
  await expect(menu.getByRole("menuitem")).toHaveText(["Edit…", "Delete…"]);
  await menu.getByRole("menuitem", { name: "Edit…" }).click();
  const form = page.getByRole("dialog", { name: `Edit Menu ${run}` });
  await form.getByRole("button", { name: "Save milestone" }).click();
  await expect(form).toHaveCount(0);
  await expect(toast()).toHaveText(`Saved Menu ${run}.`);
  await expect(page.locator("#toast-action")).toHaveText("Show issues");
});

test("Goal-gradient, Postel and peak-end: a semicolon file with US dates imports in steps and ends in its result", async () => {
  await go("csv=1");
  const region = page.getByRole("region", { name: "Import CSV" });
  await expect(region.getByText("Step 1 of 4")).toBeVisible();
  const csv = `title;due date\nImported in steps ${run};12/31/2026\n`;
  await region.getByLabel("CSV file").setInputFiles({ name: "steps.csv", mimeType: "text/csv", buffer: Buffer.from(csv) });
  await expect(region.getByText(/Read as semicolon-separated/u)).toBeVisible();
  await expect(region.getByRole("combobox", { name: "Import column due date as" })).toHaveAttribute("data-value", "dueDate");
  await expect(region.getByText("Step 2 of 4")).toBeVisible();
  await region.getByRole("button", { name: "Preview" }).click();
  await expect(region.getByText("Step 3 of 4")).toBeVisible();
  await region.getByRole("button", { name: "Import 1 issue", exact: true }).click();
  const done = region.getByRole("status").filter({ hasText: "Imported 1 issue." });
  await expect(done).toBeFocused();
  await expect(region.getByText("Step 4 of 4")).toBeVisible();
  await expect(done.getByRole("link", { name: "Show them in Issues" })).toBeVisible();
  const imported = (await call<{ items: Issue[] }>(page, "POST", `${ws}/issues/query`, { filter: { kind: "project", id: project } }))
    .items.find((item) => item.title === `Imported in steps ${run}`);
  expect(imported?.dueDate).toBe("2026-12-31");
});

test("Doherty threshold and goal-gradient: a CSV import shows how far it has come as a measured bar, and ends in its result", async () => {
  const own = (await call<{ id: string }>(page, "POST", `${ws}/projects`, { slug: `imp-${run}`, key: `IM${run.toUpperCase()}`, name: `Imports ${run}`, visibility: "workspace" })).id;
  await page.goto(`/?workspace=${workspace}&project=${own}&csv=1`);
  const region = page.getByRole("region", { name: "Import CSV" });
  const csv = `title\n${Array.from({ length: 300 }, (_, at) => `Measured row ${String(at + 1)} ${run}`).join("\n")}\n`;
  await region.getByLabel("CSV file").setInputFiles({ name: "measured.csv", mimeType: "text/csv", buffer: Buffer.from(csv) });
  await region.getByRole("button", { name: "Preview" }).click();
  const start = region.getByRole("button", { name: "Import 300 issues", exact: true });
  await expect(start).toBeEnabled({ timeout: 30_000 });
  await start.click();
  // The upload's bytes, then the server's count of rows: a bar with a value and a maximum, not a moving band.
  const bar = region.getByRole("progressbar", { name: "Importing 300 issues" });
  await expect(bar).toHaveAttribute("aria-valuemax", "100");
  await expect(bar).toHaveAttribute("aria-valuenow", /^\d+$/u);
  const done = region.getByRole("status").filter({ hasText: "Imported 300 issues." });
  await expect(done).toBeVisible({ timeout: 60_000 });
  await expect(bar).toHaveCount(0);
});

test("Goal-gradient, Zeigarnik and Flow: a column's work-in-progress limit is counted in its head, and a move past it is made and said", async () => {
  // A project of its own, so the lane holds only this test's cards.
  const own = (await call<{ id: string }>(page, "POST", `${ws}/projects`, { slug: `wip-${run}`, key: `WP${run.toUpperCase()}`, name: `Limits ${run}`, visibility: "workspace" })).id;
  const issue = async (title: string, status: string) => {
    const made = await call<Issue>(page, "POST", `${ws}/issues`, { projectId: own, title: `${title} ${run}` });
    return call<Issue>(page, "POST", `${ws}/issues/${made.id}/transition`, { toStatus: status }, { "If-Match": `"${String(made.version)}"` });
  };
  const working = await issue("Working", "active");
  const waiting = await issue("Waiting", "todo");
  await page.goto(`/?workspace=${workspace}&project=${own}`);
  await expect(page.getByRole("region", { name: /^In progress 1 cards?$/u }).getByRole("link", { name: new RegExp(working.key, "u") })).toBeVisible();
  await viewAction(page, "Edit columns");
  const dialog = page.getByRole("dialog", { name: "Board columns" });
  // Typed as people write numbers (Postel's law); empty would mean no limit.
  await dialog.getByRole("textbox", { name: "Limit for In progress" }).fill(" 1 ");
  await dialog.getByRole("button", { name: "Save columns" }).click();
  await expect(dialog).toHaveCount(0);
  const lanes = (count: number) => page.getByRole("region", { name: new RegExp(`^In progress ${String(count)} of 1 cards$`, "u") });
  const meter = lanes(1).getByRole("progressbar", { name: "Work in progress in In progress" });
  await expect(meter).toHaveAttribute("aria-valuemax", "1");
  await expect(meter).toHaveAttribute("aria-valuetext", "1 of 1, at the limit");
  await expect(lanes(1).getByText(/Over limit/u)).toHaveCount(0);

  // A full column still takes the card (Flow); the toast says it is over, with Undo, and the head says by how much.
  await moveCard(page, waiting.key);
  const move = page.getByRole("dialog", { name: `Move ${waiting.key}` });
  await move.getByRole("combobox", { name: "Column" }).click();
  await page.getByRole("listbox", { name: "Column" }).getByRole("option", { name: "In progress", exact: true }).click();
  await move.getByRole("button", { name: "Move card" }).click();
  await expect(toast()).toHaveText(`Moved ${waiting.key} to In progress. In progress is over its limit of 1.`);
  const over = lanes(2);
  await expect(over.getByRole("link", { name: new RegExp(waiting.key, "u") })).toBeVisible();
  await expect(over.getByRole("progressbar", { name: "Work in progress in In progress" })).toHaveAttribute("aria-valuetext", "2 of 1, over the limit by 1");
  await expect(over.getByText("Over limit by 1", { exact: true })).toBeVisible();
  await page.locator("#toast-action").click();
  await expect(lanes(1).getByRole("link", { name: new RegExp(working.key, "u") })).toBeVisible();
  await expect.poll(async () => (await call<Issue>(page, "GET", `${ws}/issues/${waiting.id}`)).status).toBe("todo");
});
