import AxeBuilder from "@axe-core/playwright";
import { createHash } from "node:crypto";
import { expect, test, type Browser, type Page } from "@playwright/test";
import { base, login, viewAction, viewOptions, openBacklogGroups, issueSettled } from "./helpers.ts";

// v1.2 journeys (docs/26-v1.2.md). V12-2: the filter bar on the project list, saved list views and
// boards. Names carry a per-run suffix so the file can run again on one stack.
test.describe.configure({ mode: "serial", timeout: 120_000 });

const wcag = ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"];
const run = Date.now().toString(36).slice(-6);

async function noViolations(page: Page, name: string) {
  await issueSettled(page);
  for (const colorScheme of ["light", "dark"] as const) {
    await page.emulateMedia({ colorScheme });
    const result = await new AxeBuilder({ page }).withTags(wcag).analyze();
    const summary = result.violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(" ")).slice(0, 3).join(" | ")}`);
    expect(summary, `${name} (${colorScheme}) accessibility violations`).toEqual([]);
  }
  await page.emulateMedia({ colorScheme: "light" });
}

async function api<T>(page: Page, method: "GET" | "POST" | "PUT" | "DELETE", path: string, body?: object, headers: Record<string, string> = {}, status = 200): Promise<T> {
  const response = await page.request.fetch(`/api/v4${path}`, { method, headers: { Origin: base, ...headers }, ...(body && { data: body }) });
  expect(response.status(), `${method} ${path}: ${await response.text()}`).toBe(status);
  return await response.json() as T;
}
const etag = async (page: Page, path: string) => (await page.request.get(`/api/v4${path}`)).headers().etag ?? "";
const key = () => ({ "Idempotency-Key": crypto.randomUUID() });

type Filter = { kind: string; id?: string; value?: string; operator?: string; children?: Filter[] };
type Issue = { id: string; key: string; title: string; priority: string; dueDate?: string; description?: unknown };
let owner: Page;
let viewer: Page;
let viewerId = "";
let workspace = "";
let core = "";
let ops = "";
let coreLabel = "";
let opsLabel = "";
/** 2027-01-01 as the filter chips write dates. */
const newYear = "Jan 1, 2027";
const issues: Record<string, Issue> = {};
/** React's warnings for a render loop, as the owner's console reports them. */
const loops: string[] = [];

async function project(name: string, projectKey: string) {
  return (await api<{ id: string }>(owner, "POST", `/workspaces/${workspace}/projects`,
    { slug: `${projectKey.toLowerCase()}-${run}`, key: projectKey, name, visibility: "private" }, {}, 201)).id;
}
const label = async (projectId: string, name: string) => (await api<{ id: string }>(owner, "POST", `/workspaces/${workspace}/labels`, { projectId, name }, {}, 201)).id;
const createIssue = (projectId: string, title: string, extra: object = {}) =>
  api<Issue>(owner, "POST", `/workspaces/${workspace}/issues`, { projectId, title, ...extra }, key(), 201);

/** Keys of every issue a direct issues/query call returns for this filter. */
async function queryKeys(page: Page, filter: Filter) {
  return (await api<{ items: Issue[] }>(page, "POST", `/workspaces/${workspace}/issues/query?limit=100`, { filter })).items.map((i) => i.key).sort();
}
const rowKeys = async (page: Page) => (await page.locator(".issue-row code").filter({ visible: true }).allTextContents()).sort();
const cardKeys = async (page: Page) => (await page.locator(".board .card .card-key").allTextContents()).sort();
const urlFilter = (page: Page) => JSON.parse(new URL(page.url()).searchParams.get("filter") ?? "null") as Filter | null;

/** Adds a chip through the bar: "+ Filter", the field, then one value from its picker. */
async function addChip(page: Page, field: string, value: string, scope = page.locator("body")) {
  await scope.getByRole("button", { name: "Filter", exact: true }).click();
  await page.getByRole("dialog", { name: "Add a filter" }).getByRole("button", { name: field, exact: true }).click();
  const popover = page.getByRole("dialog", { name: `Filter by ${field}` });
  await popover.getByRole("combobox", { name: field }).fill(value);
  await popover.getByRole("option", { name: value, exact: true }).click();
  // The chip stays open for more values; Escape closes the picker list, then the popover.
  await expect(page.getByRole("dialog", { name: `Filter by ${field}` })).toBeVisible();
  await page.keyboard.press("Escape");
  if (await popover.isVisible()) await page.keyboard.press("Escape");
  await expect(popover).toBeHidden();
}

test.beforeAll(async ({ browser }) => {
  owner = await (await browser.newContext({ baseURL: base, viewport: { width: 1280, height: 900 } })).newPage();
  owner.on("console", (message) => { if (message.text().includes("Maximum update depth")) loops.push(message.text()); });
  await owner.goto("/login");
  await login(owner);
  await expect(owner.getByRole("button", { name: "Account: Workspace Owner" })).toBeVisible();
  const workspaces = await api<{ items: { id: string; slug: string }[] }>(owner, "GET", "/workspaces");
  workspace = workspaces.items.find((item) => item.slug === "workspace")?.id ?? workspaces.items[0]?.id ?? "";
  core = await project(`Filter core ${run}`, `F${run.toUpperCase()}`);
  ops = await project(`Filter ops ${run}`, `G${run.toUpperCase()}`);
  coreLabel = await label(core, `frontend-${run}`);
  opsLabel = await label(ops, `secret-ops-${run}`);
  await api(owner, "POST", `/workspaces/${workspace}/projects/${ops}/milestones`, { name: `Hidden milestone ${run}` }, key(), 201);
  const me = await api<{ id: string }>(owner, "GET", "/me");
  issues.urgent = await createIssue(core, `Urgent mine ${run}`, { priority: "urgent", assigneeIds: [me.id], labelIds: [coreLabel], dueDate: "2026-12-10" });
  issues.high = await createIssue(core, `High unassigned ${run}`, { priority: "high", dueDate: "2027-02-01" });
  issues.highLabelled = await createIssue(core, `High labelled ${run}`, { priority: "high", labelIds: [coreLabel] });
  issues.low = await createIssue(core, `Low ${run}`, { priority: "low" });
  issues.ops = await createIssue(ops, `Ops secret ${run}`, { priority: "high", labelIds: [opsLabel] });
  viewer = await invite(browser);
  await openBacklogGroups(owner, [core, ops]);
  await openBacklogGroups(viewer, [core]);
});

/** A member who can read CORE only, as a project viewer, signed in in their own context. */
async function invite(browser: Browser) {
  const { token } = await api<{ token: string }>(owner, "POST", `/workspaces/${workspace}/invites`, { email: `vera-${run}@example.test`, role: "member" }, {}, 201);
  const page = await (await browser.newContext({ baseURL: base, viewport: { width: 1280, height: 900 } })).newPage();
  expect((await page.request.post(`/api/v4/workspaces/${workspace}/invites/redeem`, {
    headers: { Origin: base }, data: { token, displayName: `Vera ${run}`, password: "v12 member fixture password only" },
  })).status()).toBe(201);
  viewerId = (await api<{ id: string }>(page, "GET", "/me")).id;
  await api(owner, "POST", `/workspaces/${workspace}/projects/${core}/grants`, { userId: viewerId, role: "viewer" },
    { "If-Match": await etag(owner, `/workspaces/${workspace}/projects/${core}`) }, 201);
  return page;
}

/** A member who contributes to CORE only, signed in in their own context. */
async function contributor(browser: Browser, name: string) {
  const { token } = await api<{ token: string }>(owner, "POST", `/workspaces/${workspace}/invites`, { email: `${name}-${run}@example.test`, role: "member" }, {}, 201);
  const page = await (await browser.newContext({ baseURL: base, viewport: { width: 1280, height: 900 } })).newPage();
  expect((await page.request.post(`/api/v4/workspaces/${workspace}/invites/redeem`, {
    headers: { Origin: base }, data: { token, displayName: `${name[0]?.toUpperCase() ?? ""}${name.slice(1)} ${run}`, password: "v12 member fixture password only" },
  })).status()).toBe(201);
  const id = (await api<{ id: string }>(page, "GET", "/me")).id;
  await api(owner, "POST", `/workspaces/${workspace}/projects/${core}/grants`, { userId: id, role: "contributor" },
    { "If-Match": await etag(owner, `/workspaces/${workspace}/projects/${core}`) }, 201);
  return { page, id };
}

/** A project-scoped board of CORE with one column per status, built in the browser. */
async function board(name: string) {
  const view = await api<{ id: string }>(owner, "POST", `/workspaces/${workspace}/views`, {
    name, scope: "project", scopeId: core, query: { filter: { kind: "project", id: core } }, display: { layout: "board", grouping: "none", columns: [] },
  }, key(), 201);
  await owner.goto(`/?workspace=${workspace}&view=${view.id}`);
  await owner.getByRole("button", { name: "Add status columns" }).click();
  await expect(owner.locator(".board .column").first()).toBeVisible();
  return view.id;
}

test("project list: chips filter like issues/query, live in the URL and survive a reload", async () => {
  await owner.goto(`/?workspace=${workspace}&project=${core}&tab=issues`);
  await expect(owner.locator(".issue-row[data-issue]")).toHaveCount(4);
  await addChip(owner, "Priority", "High");
  const priority: Filter = { kind: "priority", value: "high" };
  expect(urlFilter(owner)).toEqual(priority);
  await expect(owner.locator(".issue-row[data-issue]")).toHaveCount(2);
  expect(await rowKeys(owner)).toEqual(await queryKeys(owner, { kind: "and", children: [{ kind: "project", id: core }, priority] }));

  // A second value in the same chip matches with OR; a second chip combines with AND.
  await owner.getByRole("button", { name: "Priority: High", exact: true }).click();
  const popover = owner.getByRole("dialog", { name: "Filter by Priority" });
  await popover.getByRole("combobox", { name: "Priority" }).fill("Urgent");
  await popover.getByRole("option", { name: "Urgent", exact: true }).click();
  await owner.keyboard.press("Escape");
  if (await popover.isVisible()) await owner.keyboard.press("Escape");
  await addChip(owner, "Label", `frontend-${run}`);
  const both: Filter = { kind: "and", children: [
    { kind: "or", children: [priority, { kind: "priority", value: "urgent" }] }, { kind: "label", id: coreLabel },
  ] };
  expect(urlFilter(owner)).toEqual(both);
  await expect(owner.locator(".issue-row[data-issue]")).toHaveCount(2);
  expect(await rowKeys(owner)).toEqual([issues.urgent?.key, issues.highLabelled?.key].sort());
  expect(await rowKeys(owner)).toEqual(await queryKeys(owner, { kind: "and", children: [{ kind: "project", id: core }, ...both.children ?? []] }));

  await owner.reload();
  await expect(owner.getByRole("button", { name: "Priority: High, Urgent", exact: true })).toBeVisible();
  await expect(owner.getByRole("button", { name: `Label: frontend-${run}`, exact: true })).toBeVisible();
  await expect(owner.locator(".issue-row[data-issue]")).toHaveCount(2);

  // Assignee "me" and "unassigned", and a due-date condition.
  await owner.getByRole("button", { name: "Clear filters" }).click();
  await expect(owner.locator(".issue-row[data-issue]")).toHaveCount(4);
  await addChip(owner, "Assignee", "Me");
  await expect(owner.locator(".issue-row[data-issue]")).toHaveCount(1);
  expect(await rowKeys(owner)).toEqual(await queryKeys(owner, { kind: "and", children: [{ kind: "project", id: core }, { kind: "assigned-to-me" }] }));
  await owner.getByRole("button", { name: "Remove filter Assignee: Me" }).click();
  await addChip(owner, "Assignee", "Unassigned");
  await expect(owner.locator(".issue-row[data-issue]")).toHaveCount(3);
  expect(await rowKeys(owner)).toEqual(await queryKeys(owner, { kind: "and", children: [{ kind: "project", id: core }, { kind: "unassigned" }] }));
  await owner.getByRole("button", { name: "Clear filters" }).click();
  await owner.getByRole("button", { name: "Filter", exact: true }).click();
  await owner.getByRole("dialog", { name: "Add a filter" }).getByRole("button", { name: "Due date", exact: true }).click();
  const due = owner.getByRole("dialog", { name: "Filter by Due date" });
  await due.getByLabel("Condition").selectOption({ label: "before" });
  await due.getByLabel("Due date").fill("2027-01-01");
  await due.getByRole("button", { name: "Apply" }).click();
  await expect(owner.getByRole("button", { name: `Due date before ${newYear}`, exact: true })).toBeVisible();
  await expect(owner.locator(".issue-row[data-issue]")).toHaveCount(1);
  expect(await rowKeys(owner)).toEqual([issues.urgent?.key]);
  await noViolations(owner, "project list with filters");
  await owner.getByRole("button", { name: `Due date before ${newYear}`, exact: true }).click();
  await expect(owner.getByRole("dialog", { name: "Filter by Due date" })).toBeVisible();
  await noViolations(owner, "filter popover");
  await owner.keyboard.press("Escape");
  await expect(owner.getByRole("button", { name: `Due date before ${newYear}`, exact: true })).toBeFocused();
});

test("board: a filtered board shows the issues/query results, and Save to view needs edit rights", async () => {
  const view = await board(`Filter board ${run}`);
  const viewFilter: Filter = { kind: "project", id: core };
  const priority: Filter = { kind: "priority", value: "high" };
  await addChip(owner, "Priority", "High");
  await expect(owner.locator(".board .card")).toHaveCount(2);
  expect(await cardKeys(owner)).toEqual(await queryKeys(owner, { kind: "and", children: [viewFilter, priority] }));
  await expect(owner.getByText("Showing 2 of 2 matching issues.")).toBeVisible();
  // Empty columns of a filtered board must not re-render forever.
  await owner.waitForTimeout(1000);
  expect(loops).toEqual([]);
  await owner.reload();
  await expect(owner.locator(".board .card")).toHaveCount(2);

  // Someone who may not edit the view filters it too, but sees no Save.
  await viewer.goto(owner.url());
  await expect(viewer.getByRole("button", { name: "Priority: High", exact: true })).toBeVisible();
  await expect(viewer.locator(".board .card")).toHaveCount(2);
  await expect(viewer.getByRole("button", { name: "Save to view" })).toHaveCount(0);
  await viewer.getByRole("button", { name: "Board actions" }).click();
  await expect(viewer.getByRole("menu", { name: "Board actions" }).getByRole("menuitem", { name: "View settings" })).toHaveCount(0);
  await viewer.keyboard.press("Escape");
  // A06-10: a read-only viewer gets no move affordances: the cards do not drag and their "…" menu has no Move….
  const viewerCard = viewer.locator(".board .card").first();
  await expect(viewerCard).toHaveAttribute("draggable", "false");
  await viewerCard.hover();
  await viewerCard.getByRole("button", { name: /^Actions for /u }).click();
  await expect(viewer.getByRole("menuitem", { name: "Open", exact: true })).toBeVisible();
  await expect(viewer.getByRole("menuitem", { name: "Move…" })).toHaveCount(0);
  await viewer.keyboard.press("Escape");

  await owner.getByRole("button", { name: "Save to view" }).click();
  await expect.poll(() => urlFilter(owner)).toBeNull();
  const saved = await api<{ query: { filter: Filter } }>(owner, "GET", `/workspaces/${workspace}/views/${view}`);
  expect(saved.query.filter).toEqual({ kind: "and", children: [viewFilter, priority] });
  await expect(owner.locator(".board .card")).toHaveCount(2);
  await expect(owner.getByRole("button", { name: "Save to view" })).toHaveCount(0);
});

test("view settings: the filter editor edits the view's chips and keeps its project scope", async () => {
  const view = await api<{ id: string }>(owner, "POST", `/workspaces/${workspace}/views`, {
    name: `Filter list ${run}`, scope: "personal", query: { filter: { kind: "and", children: [{ kind: "project", id: core }, { kind: "priority", value: "low" }] } },
    display: { layout: "list", grouping: "none", columns: [] },
  }, key(), 201);
  await owner.goto(`/?workspace=${workspace}&view=${view.id}`);
  await expect(owner.locator(".issue-row[data-issue]")).toHaveCount(1);
  await viewAction(owner, "View settings");
  const dialog = owner.getByRole("dialog", { name: "View settings" });
  await expect(dialog.getByRole("button", { name: "Priority: Low", exact: true })).toBeVisible();
  await dialog.getByRole("button", { name: "Remove filter Priority: Low" }).click();
  await addChip(owner, "Priority", "Urgent", dialog);
  await noViolations(owner, "view settings filter editor");
  await dialog.getByRole("button", { name: "Save view" }).click();
  await expect(dialog).toBeHidden();
  const saved = await api<{ query: { filter: Filter } }>(owner, "GET", `/workspaces/${workspace}/views/${view.id}`);
  expect(saved.query.filter).toEqual({ kind: "and", children: [{ kind: "project", id: core }, { kind: "priority", value: "urgent" }] });
  await expect(owner.locator(".issue-row[data-issue]")).toHaveCount(1);
  expect(await rowKeys(owner)).toEqual([issues.urgent?.key]);

  // A list view with URL chips equals issues/query with the view's filter and the chips.
  await viewAction(owner, "View settings");
  await owner.getByRole("dialog", { name: "View settings" }).getByRole("button", { name: "Remove filter Priority: Urgent" }).click();
  await owner.getByRole("dialog", { name: "View settings" }).getByRole("button", { name: "Save view" }).click();
  await expect(owner.getByRole("dialog", { name: "View settings" })).toBeHidden();
  await expect(owner.locator(".issue-row[data-issue]")).toHaveCount(4);
  await addChip(owner, "Label", `frontend-${run}`);
  await expect(owner.locator(".issue-row[data-issue]")).toHaveCount(2);
  expect(await rowKeys(owner)).toEqual(await queryKeys(owner, { kind: "and", children: [{ kind: "project", id: core }, { kind: "label", id: coreLabel }] }));
});

test("options and results never include an unreadable project", async () => {
  // The viewer reads CORE only. Their own workspace-wide view offers CORE's values, never OPS's.
  const view = await api<{ id: string }>(viewer, "POST", `/workspaces/${workspace}/views`, {
    name: `Everything ${run}`, scope: "personal", query: {}, display: { layout: "list", grouping: "none", columns: [] },
  }, key(), 201);
  await viewer.goto(`/?workspace=${workspace}&view=${view.id}`);
  await expect(viewer.getByRole("heading", { name: `Everything ${run}` })).toBeVisible();
  for (const [field, hidden, shown] of [["Label", `secret-ops-${run}`, `frontend-${run}`], ["Milestone", `Hidden milestone ${run}`, undefined]] as const) {
    await viewer.getByRole("button", { name: "Filter", exact: true }).click();
    await viewer.getByRole("dialog", { name: "Add a filter" }).getByRole("button", { name: field, exact: true }).click();
    const popover = viewer.getByRole("dialog", { name: `Filter by ${field}` });
    await popover.getByRole("combobox", { name: field }).focus();
    if (shown) await expect(popover.getByRole("option", { name: shown, exact: true })).toBeVisible();
    await expect(popover.getByRole("option", { name: hidden })).toHaveCount(0);
    await viewer.keyboard.press("Escape");
    if (await popover.isVisible()) await viewer.keyboard.press("Escape");
  }

  // A hand-made URL naming OPS's label shows no OPS issue.
  await viewer.goto(`/?workspace=${workspace}&view=${view.id}&filter=${encodeURIComponent(JSON.stringify({ kind: "label", id: opsLabel }))}`);
  await expect(viewer.getByRole("button", { name: "Label: Unknown", exact: true })).toBeVisible();
  await expect(viewer.locator(".issue-list")).toHaveCount(0);
  await expect(viewer.getByText(issues.ops?.key ?? "missing")).toHaveCount(0);

  // On CORE's own list the viewer sees CORE's label and filters by it.
  await viewer.goto(`/?workspace=${workspace}&project=${core}&tab=issues`);
  await addChip(viewer, "Label", `frontend-${run}`);
  await expect(viewer.locator(".issue-row[data-issue]")).toHaveCount(2);
  expect(await rowKeys(viewer)).toEqual(await queryKeys(viewer, { kind: "and", children: [{ kind: "project", id: core }, { kind: "label", id: coreLabel }] }));
  expect(await rowKeys(viewer)).not.toContain(issues.ops?.key);
});

// V12-3: grouping, columns and sort on the project list, sort on the board.
const param = (page: Page, name: string) => new URL(page.url()).searchParams.get(name);
const headings = (page: Page) => page.locator(".view-group h3");
/** Texts of keys and right-hand row dates that take more than one line (taller than two em; hidden labels don't count). */
const wrapped = (page: Page) => page.locator(".issue-row .row-key, .issue-row .row-meta > :not(.avatars)").evaluateAll((cells) => cells.flatMap((cell) =>
  cell.getBoundingClientRect().height > 2 * parseFloat(getComputedStyle(cell).fontSize) ? [cell.textContent] : []));
const properties = "key,title,status,priority,labels,due-date,assignees,start-date,updated-at";

test("project list: grouping, display properties and sort live in the URL, survive a reload and never wrap at 1280px", async () => {
  await owner.goto(`/?workspace=${workspace}&project=${core}&tab=issues`);
  await expect(owner.locator(".issue-row[data-issue]")).toHaveCount(4);
  // Grouped by status without group= (ADR 0084), with the workflow's empty statuses; no header row.
  await expect(headings(owner)).toHaveText(["Backlog 4", "To do 0", "In progress 0", "Done 0", "Canceled 0"]);
  await expect(owner.getByRole("columnheader")).toHaveCount(0);

  const menu = await viewOptions(owner);
  await menu.getByRole("combobox", { name: "Group by", exact: true }).selectOption({ label: "Priority" });
  expect(param(owner, "group")).toBe("priority");
  await expect(headings(owner)).toHaveText(["Urgent 1", "High 2", "Low 1"]);

  const shown = menu.getByRole("group", { name: "Display properties" });
  await expect(shown.getByRole("checkbox", { name: "Key", exact: true })).toHaveCount(0);
  await shown.getByRole("checkbox", { name: "Type", exact: true }).uncheck();
  for (const column of ["Assignees", "Labels", "Start", "Updated"]) await shown.getByRole("checkbox", { name: column, exact: true }).check();
  expect(param(owner, "columns")).toBe(properties);
  await menu.getByRole("combobox", { name: "Sort", exact: true }).selectOption({ label: "Due date" });
  expect(param(owner, "sort")).toBe("due");
  await noViolations(owner, "project list view options");
  await owner.keyboard.press("Escape");
  await expect(menu).toBeHidden();
  await expect(owner.getByRole("button", { name: "View options" })).toBeFocused();

  await owner.reload();
  await expect(headings(owner)).toHaveText(["Urgent 1", "High 2", "Low 1"]);
  await expect((await viewOptions(owner)).getByRole("combobox", { name: "Group by", exact: true })).toHaveValue("priority");
  await expect(menu.getByRole("combobox", { name: "Sort", exact: true })).toHaveValue("due");
  await expect(menu.getByRole("checkbox", { name: "Updated", exact: true })).toBeChecked();
  await owner.keyboard.press("Escape");
  // Within a group the server's order holds: due 2027-02-01 before no due date.
  expect(await owner.locator(".view-group").nth(1).locator(".issue-row code").filter({ visible: true }).allTextContents()).toEqual([issues.high?.key, issues.highLabelled?.key]);
  expect(await wrapped(owner)).toEqual([]);
  // Opening an issue keeps the list's grouping, properties and sort beside it.
  await owner.getByRole("link", { name: `Urgent mine ${run}` }).click();
  await expect.poll(() => param(owner, "issue")).toBe(issues.urgent?.key);
  expect([param(owner, "group"), param(owner, "sort"), param(owner, "columns")]).toEqual(["priority", "due", properties]);
  await expect(headings(owner)).toHaveText(["Urgent 1", "High 2", "Low 1"]);
  await owner.goBack();
  await expect.poll(() => param(owner, "issue")).toBeNull();

  // A label grouping lists issues without a label last, and the chips still apply.
  await (await viewOptions(owner)).getByRole("combobox", { name: "Group by", exact: true }).selectOption({ label: "Label" });
  await owner.keyboard.press("Escape");
  await expect(headings(owner)).toHaveText([`frontend-${run} 2`, "No label 2"]);
  await addChip(owner, "Priority", "High");
  await expect(owner.locator(".issue-row[data-issue]")).toHaveCount(2);
  await expect(headings(owner)).toHaveText([`frontend-${run} 1`, "No label 1"]);
  expect(param(owner, "group")).toBe("label");
  expect(await rowKeys(owner)).toEqual(await queryKeys(owner, { kind: "and", children: [{ kind: "project", id: core }, { kind: "priority", value: "high" }] }));
  await owner.getByRole("checkbox", { name: `Select all in frontend-${run}` }).check();
  await expect(owner.getByText("1 selected")).toBeVisible();
  await noViolations(owner, "grouped project list");

  // No grouping is group=none.
  await (await viewOptions(owner)).getByRole("combobox", { name: "Group by", exact: true }).selectOption({ label: "No grouping" });
  await owner.keyboard.press("Escape");
  expect(param(owner, "group")).toBe("none");
  await expect(headings(owner)).toHaveCount(0);
  await expect(owner.locator(".issue-row[data-issue]")).toHaveCount(2);
});

test("board: a URL sort orders the cards like issues/query and survives a reload", async () => {
  await board(`Sort board ${run}`);
  await (await viewOptions(owner)).getByRole("combobox", { name: "Sort", exact: true }).selectOption({ label: "Priority" });
  await owner.keyboard.press("Escape");
  expect(param(owner, "sort")).toBe("priority");
  await expect(owner.locator(".board .card")).toHaveCount(4);
  await expect(owner.getByText("Sorted: choose Board order to reorder cards.")).toBeVisible();
  const order = (await api<{ items: Issue[] }>(owner, "POST", `/workspaces/${workspace}/issues/query?limit=100`,
    { filter: { kind: "project", id: core }, sort: { field: "priority", direction: "desc" } })).items.map((i) => i.key);
  const check = async () => {
    for (const column of await owner.locator(".board .column").all()) {
      const keys = await column.locator(".card-key").allTextContents();
      expect(keys).toEqual(order.filter((k) => keys.includes(k)));
    }
  };
  await check();
  await owner.reload();
  await expect(owner.locator(".board .card")).toHaveCount(4);
  await check();
  const options = await viewOptions(owner);
  await expect(options.getByRole("combobox", { name: "Sort", exact: true })).toHaveValue("priority");
  await options.getByRole("combobox", { name: "Sort", exact: true }).selectOption({ label: "Board order" });
  expect(param(owner, "sort")).toBeNull();
  await expect(owner.getByText("Sorted: choose Board order to reorder cards.")).toHaveCount(0);
  await expect(owner.locator(".board .card")).toHaveCount(4);
});

/** Card titles the hover "…" button overlaps: the button sits in the card's footer (V12-4, ADR 0091). */
async function movesOverTitles(page: Page) {
  const overlaps: string[] = [];
  for (const card of await page.locator(".board .card:has(.card-actions .menu-button)").all()) {
    await card.hover();
    const button = await card.locator(".card-actions .menu-button").boundingBox();
    const title = await card.locator(".card-title").boundingBox();
    if (!button || !title) throw new Error("card without a title or actions button");
    if (button.x < title.x + title.width && title.x < button.x + button.width && button.y < title.y + title.height && title.y < button.y + button.height) {
      overlaps.push(await card.locator(".card-title").innerText());
    }
  }
  return overlaps;
}

test("cards and rows: type, avatars, labels, blocker and short dates, each switchable per view", async ({ browser }) => {
  // HIGH blocks URGENT; LOW blocks HIGH LABELLED but is then completed, so that issue is not blocked.
  const issuePath = (issue: Issue | undefined) => `/workspaces/${workspace}/issues/${issue?.id ?? ""}`;
  const block = async (from: Issue | undefined, to: Issue | undefined) => api(owner, "POST", `${issuePath(from)}/relations`, { kind: "blocks", issueId: to?.id },
    { ...key(), "If-Match": await etag(owner, issuePath(from)) }, 201);
  await block(issues.high, issues.urgent);
  await block(issues.low, issues.highLabelled);
  for (const transition of ["1", "2", "3"]) {
    await api(owner, "POST", `${issuePath(issues.low)}/transition`, { transitionId: `00000000-0000-4000-8000-00000000000${transition}` },
      { ...key(), "If-Match": await etag(owner, issuePath(issues.low)) });
  }
  const longTitle = await createIssue(core, `A card title long enough to wrap across several lines of a narrow board column ${run}`);

  const view = await board(`Card board ${run}`);
  const card = (issue: Issue | undefined) => owner.locator(".board .card").filter({ has: owner.locator(".card-key", { hasText: new RegExp(`^${issue?.key ?? ""}$`, "u") }) });
  const urgent = card(issues.urgent);
  // ADR 0091: Task is the default type, so no type icon; the status icon always shows, named in its tooltip.
  await expect(urgent.locator(".type, .lozenge")).toHaveCount(0);
  await expect(urgent.locator(".row-status")).toHaveAttribute("data-tooltip", "Backlog");
  await expect(urgent).toHaveAccessibleName(`${issues.urgent?.key ?? ""} Urgent mine ${run}, Backlog`);
  await expect(urgent.locator(".card-priority")).toHaveAttribute("data-tooltip", "Set priority…");
  await expect(urgent.locator(".card-assignee .select-avatar")).toHaveText(["WO"]);
  await expect(urgent.locator(".card-assignee")).toHaveAttribute("data-tooltip", "Assigned to Workspace Owner");
  await expect(urgent.locator(".card-label")).toHaveText([`frontend-${run}`]);
  await expect(urgent.getByText("Blocked", { exact: true })).toBeVisible();
  const due = urgent.locator("time");
  // Past and still open, so it reads as overdue (P07-018).
  await expect(due).toHaveText(/^Overdue, Dec 10(, 2026)?$/u);
  await expect(due).toHaveAttribute("dateTime", "2026-12-10");
  await expect(due).toHaveAttribute("data-tooltip", "Overdue, due Thursday, December 10, 2026");
  await expect(card(issues.highLabelled).getByText("Blocked", { exact: true })).toHaveCount(0);
  await expect(card(longTitle)).toBeVisible();
  expect(await movesOverTitles(owner)).toEqual([]);
  await noViolations(owner, "board with every card field");

  // A touch screen (44px targets, the "…" button always shown) keeps it off the title too.
  const touch = await (await browser.newContext({ baseURL: base, viewport: { width: 1280, height: 900 }, hasTouch: true, isMobile: true,
    storageState: await owner.context().storageState() })).newPage();
  await touch.goto(`/?workspace=${workspace}&view=${view}`);
  await expect(touch.locator(".board .card")).toHaveCount(5);
  await expect(touch.locator(".board .card .card-actions .menu-button").first()).toBeVisible();
  // The "…" is a 24px glyph with a 44px touch area around it, and a card without a checklist has no band under its last row (A15-9).
  const target = await touch.locator(".card-actions .menu-button").first().evaluate((el) => {
    const area = getComputedStyle(el, "::after");
    const card = el.closest(".card")?.getBoundingClientRect();
    return { width: parseFloat(area.width), height: parseFloat(area.height), below: card ? card.bottom - el.getBoundingClientRect().bottom : Infinity };
  });
  expect(Math.min(target.width, target.height)).toBeGreaterThanOrEqual(44);
  expect(target.below).toBeLessThanOrEqual(12);
  expect(await movesOverTitles(touch)).toEqual([]);
  await touch.context().close();

  // View settings turn every card field off; the view stores it and a reload keeps it.
  await viewAction(owner, "View settings");
  const settings = owner.getByRole("dialog", { name: "View settings" });
  const fields = settings.getByRole("group", { name: "Card fields" });
  for (const field of ["Type", "Status", "Priority", "Assignees", "Labels", "Dates", "Milestone", "Sub-issues", "Blocked"]) await fields.getByRole("checkbox", { name: field, exact: true }).uncheck();
  await noViolations(owner, "view settings card fields");
  await settings.getByRole("button", { name: "Save view" }).click();
  await expect(settings).toBeHidden();
  expect((await api<{ display: { cardFields?: string[] } }>(owner, "GET", `/workspaces/${workspace}/views/${view}`)).display.cardFields).toEqual([]);
  await owner.reload();
  await expect(urgent.locator(".card-title")).toBeVisible();
  for (const part of [".type", ".lozenge", ".row-status", ".card-priority", ".card-assignee", ".card-label", ".blocked", "time"]) await expect(urgent.locator(part), part).toHaveCount(0);
  await expect(urgent.locator(".card-key")).toHaveText(issues.urgent?.key ?? "");

  // Only labels and the blocker back on.
  await viewAction(owner, "View settings");
  for (const field of ["Labels", "Blocked"]) await fields.getByRole("checkbox", { name: field, exact: true }).check();
  await settings.getByRole("button", { name: "Save view" }).click();
  await expect(settings).toBeHidden();
  await expect(urgent.locator(".card-label")).toHaveText([`frontend-${run}`]);
  await expect(urgent.locator(".blocked")).toBeVisible();
  await expect(urgent.locator(".card-assignee")).toHaveCount(0);

  // Project list rows: avatars with names, label chips, short dates with the full date, the blocker mark beside the title.
  await owner.goto(`/?workspace=${workspace}&project=${core}&tab=issues&columns=key,title,type,assignees,labels,due-date`);
  const row = owner.locator(".issue-row[data-issue]").filter({ hasText: `Urgent mine ${run}` });
  await expect(row.locator(".avatars").filter({ visible: true })).toContainText("You");
  // The Labels column gives way below 72rem of list width (ADR 0183, 0186), as at 1280px beside the navigator.
  await owner.setViewportSize({ width: 1600, height: 900 });
  await expect(row.locator(".label-chip").filter({ visible: true })).toHaveText([`frontend-${run}`]);
  await owner.setViewportSize({ width: 1280, height: 900 });
  await expect(row.locator(".row-meta time")).toHaveAttribute("data-tooltip", "Overdue, due Thursday, December 10, 2026");
  await expect(row.locator(".blocked")).toBeVisible();
  expect(await wrapped(owner)).toEqual([]);
  await noViolations(owner, "project list rows");
  await (await viewOptions(owner)).getByRole("checkbox", { name: "Mark blocked issues" }).uncheck();
  expect(param(owner, "blocked")).toBe("hide");
  await expect(row.locator(".blocked")).toHaveCount(0);
  await owner.reload();
  await expect(row.locator(".avatars").filter({ visible: true })).toBeVisible();
  await expect(row.locator(".blocked")).toHaveCount(0);
});

/** Presses ArrowDown until the focused menu item reads `name`. */
async function toItem(page: Page, name: string) {
  for (let i = 0; i < 20; i++) {
    if (await page.evaluate(() => document.activeElement?.getAttribute("role") === "menuitem" ? document.activeElement.textContent : null) === name) return;
    await page.keyboard.press("ArrowDown");
  }
  throw new Error(`no menu item ${name}`);
}

test("action menu: keyboard only on a list row, offering only valid transitions", async () => {
  await owner.context().grantPermissions(["clipboard-read", "clipboard-write"], { origin: base });
  const parent = await createIssue(core, `Menu parent ${run}`);
  const issue = await createIssue(core, `Menu keys ${run}`);
  // Ungrouped, so the row stays in place when its status changes (grouped by status it moves to another group).
  await owner.goto(`/?workspace=${workspace}&project=${core}&tab=issues&group=none`);
  const title = owner.getByRole("link", { name: `Menu keys ${run}`, exact: true });
  await title.focus();
  await owner.keyboard.press("Shift+F10");
  const menu = owner.getByRole("menu", { name: `Actions for ${issue.key}` });
  await expect(menu).toBeVisible();
  await expect(menu.getByRole("menuitem", { name: "Open", exact: true })).toBeFocused();
  await owner.keyboard.press("ArrowDown");
  await expect(menu.getByRole("menuitem", { name: "Open in new tab" })).toBeFocused();
  await owner.keyboard.press("End");
  await expect(menu.getByRole("menuitem", { name: "Move to trash", exact: true })).toBeFocused();
  await owner.keyboard.press("ArrowDown");
  await expect(menu.getByRole("menuitem", { name: "Open", exact: true })).toBeFocused();
  await owner.keyboard.press("ArrowUp");
  await expect(menu.getByRole("menuitem", { name: "Move to trash", exact: true })).toBeFocused();
  expect(await menu.getByRole("menuitem").allTextContents()).toEqual(["Open", "Open in new tab", "Change status…", "Priority…", "Assignees…", "Labels…",
    "Milestone…", "Start date…", "Due date…", "Select", "Copy key", "Copy link", "Download as Markdown", "Set parent…", "Add relation…", "Attach files…", "Move to project…", "Move to trash"]);
  await noViolations(owner, "row action menu");
  await owner.keyboard.press("Escape");
  await expect(menu).toBeHidden();
  await expect(title).toBeFocused();

  // Change status offers what the server allows, as the Status popup does (P12-002): the transition from Backlog ("Plan"), and
  // direct moves to the other statuses, as this workflow has open transitions.
  const allowed = (await api<{ items: { name: string }[] }>(owner, "GET", `/workspaces/${workspace}/issues/${issue.id}/transitions`)).items.map((t) => t.name);
  await owner.keyboard.press("Shift+F10");
  await toItem(owner, "Change status…");
  await owner.keyboard.press("Enter");
  const status = owner.getByRole("dialog", { name: `Status: ${issue.key}` });
  expect(allowed).toEqual(["Plan"]);
  // The popup of the Status property (ADR 0198): each row names the status it leads to (A17-2), the present one is checked.
  await expect(status.getByRole("option")).toHaveText(["Backlog", "To do", "In progress", "Done", "Canceled"]);
  await expect(status.getByRole("option", { name: "Backlog" })).toHaveAttribute("aria-selected", "true");
  await expect(status.getByRole("option", { disabled: true })).toHaveCount(0);
  await noViolations(owner, "status popup");
  await expect(status.getByRole("listbox", { name: "Status" })).toBeFocused();
  await owner.keyboard.press("ArrowDown");
  await owner.keyboard.press("Enter");
  await expect(status).toBeHidden();
  await expect(title).toBeFocused();
  await expect.poll(async () => (await api<{ status: string }>(owner, "GET", `/workspaces/${workspace}/issues/${issue.id}`)).status).toBe("todo");

  // Set the parent by searching its key (A17-6): Enter picks the match, then Save.
  await owner.keyboard.press("Shift+F10");
  await toItem(owner, "Set parent…");
  await owner.keyboard.press("Enter");
  await expect(owner.getByRole("combobox", { name: "Parent issue" })).toBeFocused();
  await owner.keyboard.type(parent.key);
  await expect(owner.getByRole("dialog", { name: `Parent: ${issue.key}` }).getByRole("option").first()).toContainText(parent.key);
  await owner.keyboard.press("Enter");
  await owner.getByRole("dialog", { name: `Parent: ${issue.key}` }).getByRole("button", { name: "Save" }).click();
  await expect(owner.getByRole("dialog", { name: `Parent: ${issue.key}` })).toBeHidden();
  await expect(title).toBeFocused();
  await expect.poll(async () => (await api<{ parentId?: string }>(owner, "GET", `/workspaces/${workspace}/issues/${issue.id}`)).parentId).toBe(parent.id);

  // Copy key, then the context-menu key opens the same menu.
  await owner.keyboard.press("Shift+F10");
  await toItem(owner, "Copy key");
  await owner.keyboard.press("Enter");
  await expect(menu).toBeHidden();
  await expect(title).toBeFocused();
  expect(await owner.evaluate(() => navigator.clipboard.readText())).toBe(issue.key);
  await expect(owner.locator("#announcer")).toHaveText(`Copied ${issue.key}.`);
  await owner.keyboard.press("ContextMenu");
  await expect(menu).toBeVisible();
  await owner.keyboard.press("Escape");
  await expect(title).toBeFocused();

  // Tab leaves the menu and focus goes on from where it was opened.
  await owner.keyboard.press("Shift+F10");
  await expect(menu).toBeVisible();
  await owner.keyboard.press("Tab");
  await expect(menu).toBeHidden();
  expect(await owner.evaluate(() => document.activeElement?.closest("[role=menu]") ?? null)).toBeNull();

  // A project viewer gets the read-only actions only.
  await viewer.goto(`/?workspace=${workspace}&project=${core}&tab=issues`);
  await viewer.getByRole("button", { name: `Actions for ${issue.key}` }).click();
  expect(await viewer.getByRole("menu", { name: `Actions for ${issue.key}` }).getByRole("menuitem").allTextContents())
    .toEqual(["Open", "Open in new tab", "Copy key", "Copy link", "Download as Markdown"]);
  await viewer.keyboard.press("Escape");
});

test("action menu: mouse on a board card and the issue header, move with a confirmation naming the new key", async ({ browser }) => {
  const issue = await createIssue(core, `Menu mouse ${run}`);
  await board(`Menu board ${run}`);
  const card = owner.locator(".board .card").filter({ hasText: `Menu mouse ${run}` });

  // Right-click opens the menu at the pointer; Labels… picks a label with the mouse.
  await card.locator(".card-title").click({ button: "right" });
  const menu = owner.getByRole("menu", { name: `Actions for ${issue.key}` });
  await menu.getByRole("menuitem", { name: "Labels…" }).click();
  const labels = owner.getByRole("dialog", { name: `Labels: ${issue.key}` });
  await labels.getByRole("combobox", { name: "Labels" }).click();
  await labels.getByRole("option", { name: `frontend-${run}` }).click();
  // The list is part of the dialog (drawn in flow, R12-1): it stays shown and never covers Save.
  await expect(labels.getByRole("listbox")).toBeVisible();
  await labels.getByRole("button", { name: "Save" }).click();
  await expect(labels).toBeHidden();
  await expect(card.locator(".card-label")).toHaveText([`frontend-${run}`]);

  // The "…" button toggles the menu; a click outside closes it.
  const dots = card.getByRole("button", { name: `Actions for ${issue.key}` });
  await dots.click();
  await expect(menu).toBeVisible();
  await dots.click();
  await expect(menu).toBeHidden();
  await dots.click();
  await expect(menu).toBeVisible();
  await owner.locator("h1").first().click();
  await expect(menu).toBeHidden();

  // The "…" button: due date.
  await dots.click();
  await expect(dots).toHaveAttribute("aria-expanded", "true");
  await menu.getByRole("menuitem", { name: "Due date…" }).click();
  const due = owner.getByRole("dialog", { name: `Due date: ${issue.key}` });
  await due.getByLabel("Needs to be completed by this date").fill("2026-12-24");
  await due.getByRole("button", { name: "Save" }).click();
  await expect(card.locator("time")).toHaveAttribute("dateTime", "2026-12-24");
  await expect(card.getByRole("button", { name: `Actions for ${issue.key}` })).toBeFocused();

  // Move to project: the confirmation names the new key's project prefix, the workflow and the kept status.
  const opsKey = `G${run.toUpperCase()}`;
  await card.getByRole("button", { name: `Actions for ${issue.key}` }).click();
  await menu.getByRole("menuitem", { name: "Move to project…" }).click();
  const move = owner.getByRole("dialog", { name: `Move to project: ${issue.key}` });
  await move.getByRole("combobox", { name: "Project" }).click();
  await owner.getByRole("listbox", { name: "Project" }).getByRole("option", { name: `Filter ops ${run}` }).click();
  await expect(move.getByRole("status")).toContainText(`${issue.key} gets a new key in Filter ops ${run}: ${opsKey}-`);
  await expect(move.getByRole("status")).toContainText(`It follows ${opsKey}’s Task workflow (the same workflow as now) and keeps the status Backlog.`);
  await expect(move.getByRole("status")).toContainText("Its labels belong to this project and are removed.");
  await noViolations(owner, "move confirmation");
  await move.getByRole("button", { name: `Move to ${opsKey}` }).click();
  await expect(move).toBeHidden();
  const moved = await api<{ key: string; projectId: string; labelIds: string[] }>(owner, "GET", `/workspaces/${workspace}/issues/${issue.id}`);
  expect(moved.projectId).toBe(ops);
  expect(moved.key).toMatch(new RegExp(`^${opsKey}-\\d+$`, "u"));
  expect(moved.labelIds).toEqual([]);
  await expect(owner.locator("#announcer")).toHaveText(`Moved ${issue.key} to Filter ops ${run} as ${moved.key}.`);
  await expect(card).toHaveCount(0);

  // The issue header has the same menu; trash from there.
  const trashed = await createIssue(core, `Menu trash ${run}`);
  await owner.goto(`/?workspace=${workspace}&project=${core}&tab=issues&issue=${trashed.key}`);
  const header = owner.locator(".issue-head");
  await header.getByRole("button", { name: `Actions for ${trashed.key}` }).click();
  await noViolations(owner, "issue header menu");
  // No confirmation: the trash keeps it, and the toast's Undo brings it back (Laws of UX: Tesler's law, Flow).
  await owner.getByRole("menuitem", { name: "Move to trash", exact: true }).click();
  await expect(owner.locator("#toast-text")).toHaveText(`Moved ${trashed.key} to the trash.`);
  await expect.poll(async () => (await owner.request.get(`/api/v4/workspaces/${workspace}/issues/${trashed.id}`)).status()).toBe(404);
  await owner.locator("#toast-action").click();
  await expect(owner.locator("#toast-text")).toHaveText(`Restored ${trashed.key}.`);
  expect((await owner.request.get(`/api/v4/workspaces/${workspace}/issues/${trashed.id}`)).status()).toBe(200);

  // Touch screens: the "…" button and every menu item are 44px targets.
  const parentless = await createIssue(core, `Menu touch ${run}`);
  const touch = await (await browser.newContext({ baseURL: base, viewport: { width: 1280, height: 900 }, hasTouch: true, isMobile: true,
    storageState: await owner.context().storageState() })).newPage();
  await touch.goto(`/?workspace=${workspace}&project=${core}&tab=issues`);
  const button = touch.getByRole("button", { name: `Actions for ${parentless.key}` });
  expect((await button.boundingBox())?.height).toBeGreaterThanOrEqual(44);
  await button.tap();
  const heights = await touch.getByRole("menuitem").evaluateAll((items) => items.map((item) => item.getBoundingClientRect().height));
  expect(heights.length).toBeGreaterThan(0);
  expect(heights.filter((height) => height < 44)).toEqual([]);
  await noViolations(touch, "touch action menu");
  await touch.context().close();
});

const localDay = (offset = 0) => {
  const day = new Date();
  day.setDate(day.getDate() + offset);
  return `${String(day.getFullYear())}-${String(day.getMonth() + 1).padStart(2, "0")}-${String(day.getDate()).padStart(2, "0")}`;
};

test("issue view: opening replaces the list; Escape, × and back close it with scroll, filters and focus kept; a deep link opens it", async () => {
  const proj = await project(`Issue view ${run}`, `H${run.toUpperCase()}`);
  await openBacklogGroups(owner, [proj]);
  const made: Issue[] = [];
  for (let i = 0; i < 40; i++) made.push(await createIssue(proj, `View row ${String(i).padStart(2, "0")} ${run}`, { priority: i % 2 ? "high" : "low" }));
  const target = made[31];
  if (!target) throw new Error("no target issue");
  await owner.setViewportSize({ width: 1280, height: 600 });
  const filter = encodeURIComponent(JSON.stringify({ kind: "priority", value: "high" }));
  const list = `/?workspace=${workspace}&project=${proj}&tab=issues&filter=${filter}&sort=title&columns=key,title,priority`;
  await owner.goto(list);
  const link = owner.getByRole("link", { name: target.title, exact: true });
  await expect(owner.locator(".issue-row[data-issue]")).toHaveCount(20);
  await link.scrollIntoViewIfNeeded();
  const scrolled = await owner.evaluate(() => scrollY);
  expect(scrolled).toBeGreaterThan(100);
  const view = owner.getByRole("region", { name: `${target.key} ${target.title}` });
  const opened = async () => {
    await expect(view).toBeVisible();
    await expect(owner.locator(".issue-list")).toBeHidden();
    expect(new URL(owner.url()).searchParams.get("issue")).toBe(target.key);
  };
  const closed = async () => {
    await expect(view).toHaveCount(0);
    await expect(link).toBeFocused();
    expect(await owner.evaluate(() => scrollY)).toBe(scrolled);
    const url = new URL(owner.url());
    expect([url.searchParams.get("issue"), url.searchParams.get("filter"), url.searchParams.get("sort"), url.searchParams.get("columns")])
      .toEqual([null, JSON.stringify({ kind: "priority", value: "high" }), "title", "key,title,priority"]);
    await expect(owner.locator(".issue-row[data-issue]")).toHaveCount(20);
  };

  // Keyboard: Enter opens, focus moves into the view, Escape closes.
  await link.focus();
  await owner.keyboard.press("Enter");
  await opened();
  await expect(view).toBeFocused();
  await noViolations(owner, "issue view");
  await owner.keyboard.press("Escape");
  await closed();

  // Mouse: a click opens, × closes.
  await link.click();
  await opened();
  await view.getByRole("button", { name: "Close issue" }).click();
  await closed();

  // Browser back closes the view; forward opens it again.
  await link.click();
  await opened();
  await owner.goBack();
  await closed();
  await owner.goForward();
  await opened();
  await owner.goBack();
  await closed();

  // A deep link opens the full view; closing it shows the list with focus on the issue.
  await owner.goto(`${list}&issue=${target.key}`);
  await opened();
  await view.getByRole("button", { name: "Close issue" }).click();
  await expect(view).toHaveCount(0);
  await expect(link).toBeFocused();
  await owner.setViewportSize({ width: 1280, height: 900 });
});

test("issue view: breadcrumb with the parent, sibling arrows, copy link and the remembered properties toggle", async () => {
  await owner.context().grantPermissions(["clipboard-read", "clipboard-write"], { origin: base });
  const parent = await createIssue(core, `View parent ${run}`);
  const first = await createIssue(core, `View child one ${run}`, { parentId: parent.id });
  const second = await createIssue(core, `View child two ${run}`, { parentId: parent.id });
  await owner.goto(`/?workspace=${workspace}&project=${core}&tab=issues`);
  await owner.getByRole("link", { name: first.title, exact: true }).click();
  const view = owner.getByRole("region", { name: `${first.key} ${first.title}` });
  const path = view.getByRole("navigation", { name: "Issue path" });
  await expect(path.getByRole("listitem")).toHaveText([`Filter core ${run}`, parent.key, `${first.key} (Task)`]);
  // The sibling arrows sit in the parent card above the title (ADR 0089).
  const card = view.getByRole("group", { name: "Parent issue" });
  await expect(card).toContainText(`${parent.key}View parent ${run}Sibling 1/ of 2`);
  await expect(card.getByRole("button", { name: "No previous sibling" })).toBeDisabled();
  await card.getByRole("button", { name: `Next sibling: ${second.key}` }).click();
  const next = owner.getByRole("region", { name: `${second.key} ${second.title}` });
  await expect(next).toBeVisible();
  // Focus stays on the arrows; at the last sibling it moves to the one still enabled.
  await expect(next.getByRole("group", { name: "Parent issue" }).getByRole("button", { name: `Previous sibling: ${first.key}` })).toBeFocused();
  // Stepping did not add history: × still returns to the list.
  await next.getByRole("button", { name: "Close issue" }).click();
  await expect(owner.getByRole("link", { name: first.title, exact: true })).toBeVisible();
  expect(new URL(owner.url()).searchParams.get("issue")).toBeNull();

  await owner.getByRole("link", { name: second.title, exact: true }).click();
  await next.getByRole("button", { name: "Copy link" }).click();
  expect(await owner.evaluate(() => navigator.clipboard.readText())).toBe(`${base}/?workspace=${workspace}&issue=${second.key}`);
  await expect(owner.locator("#announcer")).toHaveText(`Copied the link to ${second.key}.`);
  await next.getByRole("navigation", { name: "Issue path" }).getByRole("link", { name: parent.key }).click();
  await expect(owner.getByRole("region", { name: `${parent.key} ${parent.title}` })).toBeVisible();

  // The properties aside hides and stays hidden after a reload (per device).
  const view2 = owner.getByRole("region", { name: `${parent.key} ${parent.title}` });
  const toggle = view2.getByRole("button", { name: "Properties", exact: true });
  await expect(toggle).toHaveAttribute("aria-pressed", "true");
  await expect(view2.getByRole("complementary", { name: "Properties" })).toBeVisible();
  await toggle.click();
  await expect(view2.getByRole("complementary", { name: "Properties" })).toHaveCount(0);
  await owner.reload();
  await expect(view2.getByRole("button", { name: "Properties", exact: true })).toHaveAttribute("aria-pressed", "false");
  await expect(view2.getByRole("complementary", { name: "Properties" })).toHaveCount(0);
  await view2.getByRole("button", { name: "Properties", exact: true }).click();
  await expect(view2.getByRole("complementary", { name: "Properties" })).toBeVisible();

  // From 651px to 1100px the navigator is a drawer over the page, so the view keeps the aside beside the description
  // (ADR 0162) while it is at least 840px wide; narrower than that the aside stacks below the description, which would
  // otherwise be no wider than the aside (R03-5).
  await owner.setViewportSize({ width: 1024, height: 900 });
  const at1024 = [await view2.locator(".description-field").boundingBox(), await view2.getByRole("complementary", { name: "Properties" }).boundingBox()];
  expect(at1024[1] && at1024[0] && at1024[1].x >= at1024[0].x + at1024[0].width).toBe(true);
  for (const width of [800, 600]) {
    await owner.setViewportSize({ width, height: 900 });
    const description = await view2.locator(".description-field").boundingBox();
    const aside = await view2.getByRole("complementary", { name: "Properties" }).boundingBox();
    expect(aside && description && aside.y >= description.y + description.height, `stacked at ${String(width)}`).toBe(true);
  }
  await noViolations(owner, "narrow issue view");
  await owner.setViewportSize({ width: 1280, height: 900 });
});

test("issue view: properties save on change with app popovers, and a stale version opens the conflict choice for that field", async () => {
  const issue = await createIssue(core, `View properties ${run}`);
  await owner.goto(`/?workspace=${workspace}&project=${core}&tab=issues&issue=${issue.key}`);
  const view = owner.getByRole("region", { name: `${issue.key} ${issue.title}` });
  const saved = () => api<Issue>(owner, "GET", `/workspaces/${workspace}/issues/${issue.id}`);

  // Priority with the keyboard: the select popup (ADR 0089) opens with its search focused and the current value
  // active and checked; arrows (wrapping), Home and End move, Enter picks.
  const priority = view.getByRole("button", { name: "Priority Set priority" });
  await priority.focus();
  await owner.keyboard.press("Enter");
  const choices = owner.getByRole("dialog", { name: "Priority" });
  const option = (name: string) => choices.getByRole("option", { name, exact: true });
  await expect(choices.getByRole("combobox", { name: "Priority" })).toBeFocused();
  await expect(option("No priority")).toHaveAttribute("aria-selected", "true");
  await expect(option("No priority")).toHaveClass(/active/u);
  await noViolations(owner, "priority popover");
  await owner.keyboard.press("ArrowUp");
  await expect(option("Urgent")).toHaveClass(/active/u);
  await owner.keyboard.press("Home");
  await owner.keyboard.press("ArrowDown");
  await expect(option("Low")).toHaveClass(/active/u);
  await owner.keyboard.press("End");
  await expect(option("Urgent")).toHaveClass(/active/u);
  await owner.keyboard.press("Enter");
  await expect(choices).toBeHidden();
  await expect(view.getByRole("button", { name: "Priority Urgent" })).toBeFocused();
  await expect.poll(async () => (await saved()).priority).toBe("urgent");

  // Due date: the two-month card (ADR 0089); today's cell, then the day after with the arrow keys.
  await view.getByRole("button", { name: "Due date Add date" }).click();
  const calendar = owner.getByRole("dialog", { name: "Due date" });
  await expect(calendar.getByRole("grid")).toHaveCount(2);
  await noViolations(owner, "date popover");
  const day = (offset = 0) => calendar.locator(`[data-day="${localDay(offset)}"]:not(.other-month)`);
  await day().click();
  await expect.poll(async () => (await saved()).dueDate).toBe(localDay());
  await view.getByRole("button", { name: /^Due date / }).click();
  await expect(day()).toHaveAttribute("aria-pressed", "true");
  await day().focus();
  await owner.keyboard.press("ArrowRight");
  await owner.keyboard.press("Enter");
  await expect.poll(async () => (await saved()).dueDate).toBe(localDay(1));

  // Someone else changes the priority just before: the pick stays and the choice is offered. (A change of another field is
  // no conflict, ADR 0177.)
  let once = true;
  await owner.route("**/api/v4/workspaces/*/issues/*", async (route) => {
    if (once && route.request().method() === "PATCH") {
      once = false;
      const { version } = await api<{ version: number }>(owner, "GET", `/workspaces/${workspace}/issues/${issue.id}`);
      expect((await owner.request.patch(`/api/v4/workspaces/${workspace}/issues/${issue.id}`, {
        headers: { Origin: base, "If-Match": `"${String(version)}"` }, data: { priority: "high" },
      })).ok()).toBe(true);
      await route.continue();
    } else await route.continue();
  });
  await view.getByRole("button", { name: "Priority Urgent" }).click();
  await option("Low").click();
  const conflict = view.getByRole("alert").filter({ hasText: "Your priority edit is still here" });
  await expect(conflict).toContainText("This issue changed since you started editing");
  await expect(view.getByRole("button", { name: "Priority Low" })).toBeVisible();
  expect((await saved()).priority).toBe("high");
  await noViolations(owner, "property conflict");
  await conflict.getByRole("button", { name: "Save my edits over the newer version" }).click();
  await expect(conflict).toHaveCount(0);
  await expect.poll(async () => (await saved()).priority).toBe("low");
  await owner.unroute("**/api/v4/workspaces/*/issues/*");
});

test("issue view: two sessions edit the same title, and description text survives a failed save and a network failure", async ({ browser }) => {
  const issue = await createIssue(core, `View conflict ${run}`);
  const url = `/?workspace=${workspace}&project=${core}&tab=issues&issue=${issue.key}`;
  const second = await (await browser.newContext({ baseURL: base, viewport: { width: 1280, height: 900 }, storageState: await owner.context().storageState() })).newPage();
  await owner.goto(url);
  await second.goto(url);
  const mine = owner.getByRole("region", { name: new RegExp(issue.key, "u") });
  const theirs = second.getByRole("region", { name: new RegExp(issue.key, "u") });
  await expect(theirs.getByLabel("Title")).toHaveValue(issue.title);

  // Both edit the title; the second to save sees the conflict and keeps their text.
  await mine.getByLabel("Title").fill(`Mine ${run}`);
  await theirs.getByLabel("Title").fill(`Theirs ${run}`);
  await theirs.getByLabel("Title").press("Enter");
  await expect.poll(async () => (await api<Issue>(owner, "GET", `/workspaces/${workspace}/issues/${issue.id}`)).title).toBe(`Theirs ${run}`);
  await mine.getByLabel("Title").press("Enter");
  const conflict = mine.getByRole("alert").filter({ hasText: "This issue changed since you started editing" });
  await expect(conflict).toContainText("Your title edit is still here");
  await expect(mine.getByLabel("Title")).toHaveValue(`Mine ${run}`);
  await conflict.getByRole("button", { name: "Discard my edits" }).click();
  await expect(mine.getByLabel("Title")).toHaveValue(`Theirs ${run}`);
  await second.context().close();

  // The description is always the editor and saves itself (ADR 0085). It keeps unsaved text when the network
  // fails, and again when the server refuses.
  const editor = mine.getByRole("textbox", { name: "Description" });
  await owner.route("**/api/v4/workspaces/*/issues/*", (route) => route.request().method() === "PATCH" ? route.abort("internetdisconnected") : route.continue());
  await editor.click();
  await owner.keyboard.type(`Unsaved words ${run}`);
  const failed = mine.getByRole("alert").filter({ hasText: "Your description edit is still here" });
  await expect(failed).toContainText("Check your connection");
  await expect(editor).toContainText(`Unsaved words ${run}`);
  await owner.unroute("**/api/v4/workspaces/*/issues/*");
  await owner.route("**/api/v4/workspaces/*/issues/*", (route) => route.request().method() === "PATCH"
    ? route.fulfill({ status: 503, contentType: "application/problem+json", body: JSON.stringify({ title: "Unavailable", status: 503, detail: "The server is busy." }) })
    : route.continue());
  await failed.getByRole("button", { name: "Try again" }).click();
  await expect(failed).toContainText("The server is busy.");
  await expect(editor).toContainText(`Unsaved words ${run}`);
  await owner.unroute("**/api/v4/workspaces/*/issues/*");
  // Closing the view keeps the unsaved text; reopening saves it.
  await mine.getByRole("button", { name: "Close issue" }).click();
  await owner.getByRole("link", { name: `Theirs ${run}`, exact: true }).click();
  await expect(editor).toContainText(`Unsaved words ${run}`);
  await expect(mine.getByRole("status").filter({ hasText: /^Saved$/u })).toBeVisible();
  await expect(failed).toHaveCount(0);
  await expect.poll(async () => JSON.stringify((await api<Issue>(owner, "GET", `/workspaces/${workspace}/issues/${issue.id}`)).description)).toContain(`Unsaved words ${run}`);
});

test("activity: comments, replies, mentions and chips; edit and delete only for permitted users; history matches the audit", async ({ browser }) => {
  // Cole contributes to CORE; Vera only reads it.
  const { page: cole, id: coleId } = await contributor(browser, "cole");

  const issue = await createIssue(core, `Activity ${run}`);
  const path = `/workspaces/${workspace}/issues/${issue.id}`;
  type Comment = { id: string; version: number };
  const post = async (page: Page, content: object[]) => api<Comment>(page, "POST", `${path}/comments`,
    { body: { type: "doc", schemaVersion: 1, content: [{ type: "paragraph", content }] } }, { ...key(), "If-Match": await etag(page, path) }, 201);
  const ownerComment = await post(owner, [{ type: "text", text: "Over to " }, { type: "mention", attrs: { id: coleId, label: "Cole" } },
    { type: "text", text: ", see " }, { type: "issueRef", attrs: { id: issues.high?.id } }]);
  await post(cole, [{ type: "text", text: `Cole's note ${run}` }]);

  // The API refuses Cole's edit and delete of the owner's comment.
  for (const method of ["PATCH", "DELETE"]) {
    const response = await cole.request.fetch(`/api/v4${path}/comments/${ownerComment.id}`, {
      method, headers: { Origin: base, "If-Match": `"${String(ownerComment.version)}"` }, ...(method === "PATCH" && { data: { body: { type: "doc", schemaVersion: 1, content: [] } } }),
    });
    expect(response.status(), `${method} by another member`).toBe(403);
  }
  const unchanged = (await api<{ items: (Comment & { body: unknown })[] }>(owner, "GET", `${path}/comments`)).items.find((c) => c.id === ownerComment.id);
  expect(unchanged?.version).toBe(ownerComment.version);

  const open = async (page: Page) => {
    await page.goto(`/?workspace=${workspace}&issue=${issue.key}`);
    const activity = page.getByRole("region", { name: `${issue.key} ${issue.title}` }).getByRole("region", { name: "Activity" });
    await expect(activity.locator(".activity-list > .comment")).toHaveCount(2);
    return activity;
  };
  const item = (activity: ReturnType<Page["getByRole"]>, text: string) => activity.locator(".comment").filter({ hasText: text });
  // ADR 0092: Edit, Copy link and Delete sit in the comment's "More actions" menu of the hover toolbar.
  const actions = async (entry: ReturnType<Page["locator"]>) => {
    await entry.getByRole("button", { name: /^More actions for the comment by /u }).first().click();
    const menu = entry.page().getByRole("menu", { name: /^Comment by /u });
    const items = (await menu.getByRole("menuitem").allTextContents()).map((text) => text.trim());
    return { menu, items };
  };
  const close = async (page: Page) => { await page.keyboard.press("Escape"); await expect(page.getByRole("menu")).toHaveCount(0); };

  // Owner (project manager): edits only their own comment, deletes either. The mention and the chip render.
  const mine = await open(owner);
  const ownerItem = item(mine, "Over to");
  await expect(ownerItem.locator(".mention")).toHaveText(`@Cole ${run}`);
  const chip = ownerItem.getByRole("link", { name: new RegExp(`^${issues.high?.key ?? ""} High unassigned ${run}`, "u") });
  await expect(chip).toContainText("Backlog");
  expect((await actions(ownerItem)).items).toEqual(["Edit", "Copy link", "Delete"]);
  await close(owner);
  expect((await actions(item(mine, "Cole's note"))).items).toEqual(["Copy link", "Delete"]);
  await close(owner);
  await noViolations(owner, "issue activity");

  // Cole: edit and delete on his own comment only; he replies to the owner.
  const theirs = await open(cole);
  expect((await actions(item(theirs, "Over to"))).items).toEqual(["Copy link"]);
  await close(cole);
  const coleItem = item(theirs, "Cole's note");
  await (await actions(coleItem)).menu.getByRole("menuitem", { name: "Edit" }).click();
  const edit = cole.getByRole("dialog", { name: "Edit comment" });
  const editor = edit.getByRole("textbox", { name: "Comment" });
  await expect(editor).toContainText(`Cole's note ${run}`);
  await noViolations(cole, "edit comment dialog");
  await editor.click();
  await cole.keyboard.press("End");
  await cole.keyboard.type(" revised");
  await edit.getByRole("button", { name: "Save comment" }).click();
  await expect(edit).toHaveCount(0);
  await expect(coleItem).toContainText(`Cole's note ${run} revised`);
  await expect(coleItem).toContainText("edited");
  await expect(coleItem.getByRole("button", { name: /^More actions/u })).toBeFocused();
  await item(theirs, "Over to").getByRole("button", { name: `Reply to Workspace Owner` }).click();
  await expect(theirs.getByRole("textbox", { name: "Reply to Workspace Owner" })).toBeFocused();
  await theirs.getByRole("textbox", { name: "Reply to Workspace Owner" }).fill(`A reply ${run}`);
  await theirs.getByRole("button", { name: "Reply", exact: true }).click();
  await expect(item(theirs, "Over to").getByRole("list", { name: "Replies to Workspace Owner" })).toContainText(`A reply ${run}`);
  await expect(item(theirs, "Over to").getByRole("button", { name: "Reply to Workspace Owner" })).toBeFocused();

  // Vera (viewer): no reply, edit, delete or comment box.
  const read = await open(viewer);
  await expect(read.getByRole("button", { name: /^(Reply|Edit|Delete)/u })).toHaveCount(0);
  expect((await actions(item(read, "Over to"))).items).toEqual(["Copy link"]);
  await close(viewer);
  await expect(read.getByLabel("Add a comment")).toHaveCount(0);
  await expect(read.getByRole("button", { name: "Comment", exact: true })).toHaveCount(0);

  // The owner deletes Cole's comment; focus returns to the filter.
  await owner.reload();
  const deleting = item(mine, "Cole's note");
  await (await actions(deleting)).menu.getByRole("menuitem", { name: "Delete" }).click();
  const confirm = owner.getByRole("dialog", { name: "Delete comment" });
  await expect(confirm).toContainText(`Delete this comment by Cole ${run}?`);
  await noViolations(owner, "delete comment dialog");
  await confirm.getByRole("button", { name: "Delete comment" }).click();
  await expect(confirm).toHaveCount(0);
  await expect(mine.getByText("Deleted comment")).toBeVisible();
  await expect(mine.getByRole("button", { name: "Show in activity: All" })).toBeFocused();

  // Changes: a status change made in the view shows as the audit recorded it.
  const issueView = owner.getByRole("region", { name: `${issue.key} ${issue.title}` });
  await issueView.getByRole("button", { name: /^Status /u }).click();
  await owner.getByRole("dialog", { name: "Status" }).getByRole("option", { name: "To do", exact: true }).click();
  await expect(issueView.getByRole("button", { name: "Status To do" })).toBeVisible();
  await mine.getByRole("button", { name: "Show in activity: All" }).click();
  await owner.getByRole("menu", { name: "Show in activity" }).getByRole("menuitemradio", { name: "Changes" }).click();
  await expect(mine.getByRole("button", { name: "Show in activity: Changes" })).toBeFocused();
  const transitioned = mine.locator('.history[data-kind="issue.transitioned"]');
  await expect(transitioned).toHaveCount(1);
  type Audit = { actorId?: string; actorDisplayName?: string; action: string; targetId?: string; occurredAt: string };
  const audit = (await api<{ items: Audit[] }>(owner, "GET", `/workspaces/${workspace}/audit-events?targetType=issue&action=issue.transitioned`)).items
    .filter((event) => event.targetId === issue.id);
  expect(audit).toHaveLength(1);
  await expect(transitioned).toContainText("Status set to To do");
  await expect(mine.locator(".change-group").filter({ has: owner.locator('.history[data-kind="issue.transitioned"]') }).locator(".entry-head")).toContainText("You");
  expect(audit[0]?.actorDisplayName).toBe("Workspace Owner");
  await expect(transitioned).toHaveAttribute("data-actor", audit[0]?.actorId ?? "");
  // The activity row and the audit row are written in one transaction, each with its own clock reading.
  const shown = Date.parse(await transitioned.getAttribute("data-at") ?? "");
  expect(Math.abs(shown - Date.parse(audit[0]?.occurredAt ?? ""))).toBeLessThan(1000);
  // Every audited issue event of this issue is a change line, newest first.
  const events = (await api<{ items: Audit[] }>(owner, "GET", `/workspaces/${workspace}/audit-events?targetType=issue`)).items.filter((event) => event.targetId === issue.id);
  // A run of description saves is one line that stands for data-count events (R03b-15).
  const kinds = await mine.locator(".history").evaluateAll((lines) => lines.flatMap((line) =>
    Array.from({ length: Number(line.getAttribute("data-count") ?? 1) }, () => line.getAttribute("data-kind"))));
  expect(kinds.filter((kind) => kind?.startsWith("issue."))).toEqual(events.map((event) => event.action));
  expect(kinds).toEqual(expect.arrayContaining(["comment.created", "comment.updated", "comment.deleted"]));
  await noViolations(owner, "issue history");
  await cole.context().close();
});

test("attachments, relations and children: each works for permitted users only, and the size limit holds in the UI and on the server", async ({ browser }) => {
  const { page: dana } = await contributor(browser, "dana");
  const issue = await createIssue(core, `Links ${run}`);
  const blocker = await createIssue(core, `Blocker ${run}`);
  const path = (target: Issue) => `/workspaces/${workspace}/issues/${target.id}`;
  const view = (page: Page, target: Issue) => page.getByRole("region", { name: `${target.key} ${target.title}` });
  const open = async (page: Page, target: Issue) => { await page.goto(`/?workspace=${workspace}&issue=${target.key}`); await expect(view(page, target)).toBeVisible(); };
  const state = (page: Page) => view(page, issue).getByRole("complementary", { name: "Properties" });

  // Relations: "Blocked by" marks the issue blocked until the relation goes; the other side sees "Blocks".
  // The form opens from "Add relation…" in the issue's "…" menu (ADR 0089) and closes once saved; focus returns to "…".
  const more = (page: Page) => view(page, issue).locator(".issue-tools").getByRole("button", { name: `Actions for ${issue.key}` });
  const addRelation = async (page: Page, kind: string | undefined, other: string) => {
    await more(page).click();
    await page.getByRole("menuitem", { name: "Add relation…" }).click();
    const form = page.getByRole("dialog", { name: `Add relation: ${issue.key}` }).locator("form.relation-form");
    await expect(form.getByLabel("Relation")).toBeFocused();
    if (kind) await form.getByLabel("Relation").selectOption({ label: kind });
    // The issue search (A17-6): the exact key is the first match.
    await form.getByRole("combobox", { name: "Issue" }).fill(other);
    await form.getByRole("option").filter({ has: page.locator(".select-detail", { hasText: new RegExp(`^${other}$`, "iu") }) }).click();
    await form.getByRole("button", { name: "Add relation" }).click();
    return form;
  };
  await open(owner, issue);
  const relations = view(owner, issue).getByRole("group", { name: "Relations" });
  await expect(relations).toHaveCount(0);
  const relationForm = await addRelation(owner, "Blocked by", blocker.key.toLowerCase());
  await expect(relationForm).toHaveCount(0);
  await expect(more(owner)).toBeFocused();
  // Relations are rows of the properties panel, such as "Blocked by" (ADR 0089).
  await expect(relations.getByRole("list", { name: "Blocked by" }).getByRole("listitem")).toHaveText(new RegExp(`^${blocker.key} Blocker ${run}`, "u"));
  // The title stands after the key, seen as well as read out (ADR 0196).
  await expect(relations.getByRole("link", { name: `${blocker.key} Blocker ${run}` }).getByText(`Blocker ${run}`)).toBeVisible();
  // exact: the panel also has a "Blocked by" row now.
  await expect(state(owner).getByText("Blocked", { exact: true })).toBeVisible();
  expect((await api<{ blocked?: boolean }>(owner, "GET", path(issue))).blocked).toBe(true);
  expect((await api<{ items: { kind: string; issue: { id: string } }[] }>(owner, "GET", `${path(blocker)}/relations`)).items)
    .toEqual([expect.objectContaining({ kind: "blocks", issue: expect.objectContaining({ id: issue.id }) })]);
  await addRelation(owner, "Duplicates", issues.low?.key ?? "");
  await expect(relations.getByRole("listitem")).toHaveCount(2);
  await relations.getByRole("button", { name: `Remove blocked by ${blocker.key}` }).click();
  await expect(relations.getByRole("listitem")).toHaveCount(1);
  await expect(relations.getByRole("list", { name: "Duplicates" }).getByRole("listitem")).toContainText(issues.low?.key ?? "");
  await expect(relations.getByRole("button", { name: `Remove duplicates ${issues.low?.key ?? ""}` })).toBeFocused();
  await expect(state(owner).getByText("Blocked", { exact: true })).toHaveCount(0);
  expect((await api<{ blocked?: boolean }>(owner, "GET", path(issue))).blocked).toBeUndefined();
  await addRelation(owner, "Relates to", blocker.key);
  await expect(relations.getByRole("listitem")).toHaveCount(2);

  // Children: a new child from the view, then the menu's parent action sets and clears another parent.
  const children = view(owner, issue).getByRole("region", { name: "Sub-issues" });
  await expect(children).toHaveCount(0);
  await view(owner, issue).getByRole("button", { name: "Add sub-issue" }).click();
  const create = owner.getByRole("dialog", { name: `New sub-issue of ${issue.key}` });
  await create.getByLabel("Title").fill(`Child ${run}`);
  await create.getByRole("button", { name: "Create issue" }).click();
  await expect(children.getByRole("listitem")).toHaveCount(1);
  await expect(children.getByRole("link", { name: `Child ${run}` })).toBeVisible();
  await expect(view(owner, issue)).toBeVisible();
  // The parent is set from the issue's "…" menu.
  const parentItem = async (name: string) => {
    await view(owner, blocker).getByRole("button", { name: `Actions for ${blocker.key}` }).click();
    await owner.getByRole("menu", { name: `Actions for ${blocker.key}` }).getByRole("menuitem", { name }).click();
  };
  await open(owner, blocker);
  await parentItem("Set parent…");
  await owner.getByRole("dialog", { name: `Parent: ${blocker.key}` }).getByRole("combobox", { name: "Parent issue" }).fill(issue.key);
  await owner.getByRole("dialog", { name: `Parent: ${blocker.key}` }).getByRole("option").filter({ hasText: issue.key }).first().click();
  await owner.getByRole("dialog", { name: `Parent: ${blocker.key}` }).getByRole("button", { name: "Save" }).click();
  await expect(view(owner, blocker).locator(".parent-chip")).toHaveText(issue.key);
  expect((await api<{ parentId?: string }>(owner, "GET", path(blocker))).parentId).toBe(issue.id);
  await open(owner, issue);
  await expect(children.getByRole("listitem")).toHaveCount(2);
  await open(owner, blocker);
  await parentItem("Change or clear parent…");
  await expect(owner.getByRole("dialog", { name: `Parent: ${blocker.key}` }).getByRole("status").filter({ hasText: "Parent:" })).toHaveText(`Parent: ${issue.key}`);
  await owner.getByRole("dialog", { name: `Parent: ${blocker.key}` }).getByRole("option", { name: "No parent" }).click();
  await owner.getByRole("dialog", { name: `Parent: ${blocker.key}` }).getByRole("button", { name: "Clear parent" }).click();
  await expect(view(owner, blocker).locator(".parent-chip")).toHaveCount(0);
  expect((await api<{ parentId?: string }>(owner, "GET", path(blocker))).parentId).toBeUndefined();

  // Attachments: the limit shows, and a larger file is refused before any request; the server refuses it too.
  const limit = (await api<{ attachmentMaxBytes?: number }>(dana, "GET", "/instance")).attachmentMaxBytes ?? 0;
  expect(limit).toBeGreaterThan(0);
  await open(dana, issue);
  const files = view(dana, issue).getByRole("region", { name: "Attachments" });
  await expect(files).toHaveCount(0);
  // "Attach files…" in the "…" menu opens the form in a dialog (ADR 0089); Escape closes it and focus returns to "…".
  const attachFiles = view(dana, issue).locator(".issue-tools").getByRole("button", { name: `Actions for ${issue.key}` });
  const attachForm = dana.locator(".attach-form");
  const openAttach = async () => { await attachFiles.click(); await dana.getByRole("menuitem", { name: "Attach files…" }).click(); };
  await openAttach();
  await expect(attachForm.getByLabel("Choose files")).toBeFocused();
  await dana.keyboard.press("Escape");
  await expect(attachForm).toHaveCount(0);
  await expect(attachFiles).toBeFocused();
  await expect(view(dana, issue)).toBeVisible();
  await openAttach();
  await expect(attachForm).toContainText(`Up to ${String(limit / (1 << 20))} MB per file.`);
  const reserved: string[] = [];
  dana.on("request", (request) => { if (request.url().includes("/attachments/initiate")) reserved.push(request.url()); });
  await attachForm.getByLabel("Choose files").setInputFiles({ name: "big.bin", mimeType: "application/octet-stream", buffer: Buffer.alloc(limit + 1) });
  await expect(attachForm.getByRole("alert")).toContainText(`big.bin is ${(limit + 1).toLocaleString("en")} bytes; files can be at most ${limit.toLocaleString("en")} bytes (${String(limit / (1 << 20))} MB).`);
  expect(reserved).toEqual([]);
  const sha = (bytes: Buffer) => createHash("sha256").update(bytes).digest("hex");
  const big = Buffer.alloc(limit + 1);
  const refused = await dana.request.post(`/api/v4${path(issue)}/attachments/initiate`, {
    headers: { Origin: base, "If-Match": await etag(dana, path(issue)), ...key() }, data: { name: "big.bin", byteSize: big.length, sha256: sha(big) },
  });
  expect(refused.status()).toBe(422);
  expect(await refused.text()).toContain("invalid_file_size");

  // Dana uploads in the UI; the owner uploads by API, here and in OPS, which Dana and Vera cannot read.
  const mine = Buffer.from(`Dana's notes ${run}`);
  await attachForm.getByLabel("Choose files").setInputFiles({ name: "dana.txt", mimeType: "text/plain", buffer: mine });
  await expect(files.getByRole("link", { name: "dana.txt" })).toBeVisible();
  await expect(attachForm).toHaveCount(0);
  await expect(attachFiles).toBeFocused();
  expect(reserved).toHaveLength(1);
  const attach = async (target: Issue, name: string) => {
    const bytes = Buffer.from(`${name} ${run}`);
    const row = await api<{ id: string; version: number }>(owner, "POST", `${path(target)}/attachments/initiate`, { name, byteSize: bytes.length, sha256: sha(bytes) },
      { "If-Match": await etag(owner, path(target)), ...key() }, 201);
    const content = await owner.request.put(`/api/v4${path(target)}/attachments/${row.id}/content`, {
      headers: { Origin: base, "If-Match": `"${String(row.version)}"`, "Content-Type": "application/octet-stream" }, data: bytes,
    });
    expect(content.status()).toBe(200);
    return api<{ id: string; version: number }>(owner, "POST", `${path(target)}/attachments/${row.id}/complete`, undefined,
      { "If-Match": `"${String(row.version + 1)}"`, ...key() });
  };
  const ownerFile = await attach(issue, "owner.txt");
  const secret = await attach(issues.ops as Issue, "secret.txt");
  await dana.reload();
  await expect(files.getByRole("link")).toHaveCount(2);
  await expect(files.getByRole("button", { name: "Delete dana.txt" })).toBeVisible();
  await expect(files.getByRole("button", { name: "Delete owner.txt" })).toHaveCount(0);
  const download = dana.waitForEvent("download");
  await files.getByRole("link", { name: "dana.txt" }).click();
  const saved = await download;
  expect(saved.suggestedFilename()).toBe("dana.txt");
  expect(await (await import("node:fs/promises")).readFile(await saved.path())).toEqual(mine);

  // Authorization: Dana cannot delete the owner's file, Vera cannot delete or add anything, and nobody
  // downloads from a project they cannot read, by its own path or through a readable issue.
  const removeAs = (page: Page, file: { id: string; version: number }) => page.request.delete(`/api/v4${path(issue)}/attachments/${file.id}`,
    { headers: { Origin: base, "If-Match": `"${String(file.version)}"` } });
  expect((await removeAs(dana, ownerFile)).status()).toBe(403);
  expect((await removeAs(viewer, ownerFile)).status()).toBe(403);
  expect((await viewer.request.post(`/api/v4${path(issue)}/relations`, {
    headers: { Origin: base, "If-Match": await etag(viewer, path(issue)), ...key() }, data: { kind: "relates", issueId: blocker.id },
  })).status()).toBe(403);
  for (const page of [dana, viewer]) {
    expect((await page.request.get(`/api/v4${path(issues.ops as Issue)}/attachments/${secret.id}/content`)).status()).toBe(404);
    expect((await page.request.get(`/api/v4${path(issue)}/attachments/${secret.id}/content`)).status()).toBe(404);
  }
  expect((await owner.request.get(`/api/v4${path(issues.ops as Issue)}/attachments/${secret.id}/content`)).status()).toBe(200);
  await viewer.goto(`/?workspace=${workspace}&issue=${issues.ops?.key ?? ""}`);
  await expect(viewer.getByRole("status").filter({ hasText: "This issue is not available." })).toBeVisible();
  await expect(viewer.getByRole("link", { name: "secret.txt" })).toHaveCount(0);
  await open(viewer, issue);
  const read = view(viewer, issue);
  await expect(read.getByRole("link", { name: "owner.txt" })).toBeVisible();
  await expect(read.getByRole("group", { name: "Relations" }).getByRole("listitem")).toHaveCount(2);
  await expect(read.getByRole("region", { name: "Sub-issues" }).getByRole("listitem")).toHaveCount(1);
  await expect(read.getByRole("button", { name: /^(Delete|Remove|Add sub-issue|Set parent|Edit description|Add a description)/u })).toHaveCount(0);

  // Dana cannot relate an issue she cannot read; the owner, as manager, may delete Dana's file.
  // The issue search (A17-6) offers only issues she can read, so that key finds nothing to pick.
  await more(dana).click();
  await dana.getByRole("menuitem", { name: "Add relation…" }).click();
  const danaRelations = dana.getByRole("dialog", { name: `Add relation: ${issue.key}` }).locator("form.relation-form");
  const searched = dana.waitForResponse((response) => response.url().includes("/search?") && response.url().includes(encodeURIComponent(issues.ops?.key ?? "")));
  await danaRelations.getByRole("combobox", { name: "Issue" }).fill(issues.ops?.key ?? "");
  await searched;
  await expect(danaRelations.getByText("Searching…")).toHaveCount(0);
  await expect(danaRelations.getByRole("option").filter({ hasText: issues.ops?.key ?? "" })).toHaveCount(0);
  await danaRelations.getByRole("button", { name: "Cancel" }).click();
  await expect(more(dana)).toBeFocused();
  await open(owner, issue);
  const ownerFiles = view(owner, issue).getByRole("region", { name: "Attachments" });
  await expect(ownerFiles.getByRole("button", { name: /^Delete/u })).toHaveCount(2);
  await noViolations(owner, "issue view with relations, children and attachments");
  await ownerFiles.getByRole("button", { name: "Delete dana.txt" }).click();
  const confirm = owner.getByRole("dialog", { name: "Delete attachment" });
  await expect(confirm).toContainText("dana.txt");
  await noViolations(owner, "delete attachment dialog");
  await confirm.getByRole("button", { name: "Delete attachment" }).click();
  await expect(ownerFiles.getByRole("link")).toHaveCount(1);
  // With no file left to focus, focus goes to the description's Attach files button.
  await expect(view(owner, issue).locator(".description-field").getByRole("button", { name: "Attach files" })).toBeFocused();
  await dana.context().close();
});

test("shortcuts and New issue: keys work outside fields only, the draft survives closing, and the dialog has every field", async () => {
  const me = await api<{ id: string }>(owner, "GET", "/me");
  await owner.goto(`/?workspace=${workspace}&project=${core}&tab=issues`);
  await expect(owner.locator(".issue-list [data-issue]").first()).toBeVisible();
  const heading = (name: string) => owner.getByRole("heading", { level: 1, name, exact: true });

  // Typed into a field, the keys stay text.
  const search = owner.getByRole("combobox", { name: "Search" });
  await search.click();
  await owner.keyboard.type("cgm?");
  await expect(search).toHaveValue("cgm?");
  await expect(owner.getByRole("dialog")).toHaveCount(0);
  await expect(heading(`Filter core ${run}`)).toBeVisible();
  await search.fill("");
  await heading(`Filter core ${run}`).click();

  // ? lists the shortcuts; while that dialog is open, C does nothing.
  await owner.keyboard.type("?");
  const list = owner.getByRole("dialog", { name: "Keyboard shortcuts" });
  await expect(list.getByRole("row", { name: "New issue C" })).toBeVisible();
  await expect(list.getByRole("row", { name: "Go to My work G then M" })).toBeVisible();
  await noViolations(owner, "keyboard shortcut list");
  await owner.keyboard.press("c");
  await expect(owner.getByRole("dialog", { name: "New issue" })).toHaveCount(0);
  await owner.keyboard.press("Escape");
  await expect(list).toHaveCount(0);

  // G then M, I, S go to My work, Inbox and Settings; G then B opens the first project's board and focuses its Board link
  // in the navigator (V21-9, ADR 0086, A17-12).
  for (const [second, name] of [["m", "My work"], ["i", "Inbox"], ["s", "Settings"]] as const) {
    await owner.keyboard.press("g");
    await owner.keyboard.press(second);
    await expect(heading(name)).toBeVisible();
  }
  await owner.keyboard.press("g");
  await owner.keyboard.press("b");
  await expect(owner.locator(":focus")).toHaveAccessibleName(/^Board of /u);
  await expect(owner.locator(":focus")).toHaveAttribute("aria-current", "page");
  // M alone, or G and M too far apart, goes nowhere.
  await owner.goto(`/?workspace=${workspace}&project=${core}&tab=issues`);
  await expect(owner.locator(".issue-list [data-issue]").first()).toBeVisible();
  await owner.keyboard.press("m");
  await owner.keyboard.press("g");
  await owner.waitForTimeout(1600);
  await owner.keyboard.press("m");
  await expect(heading(`Filter core ${run}`)).toBeVisible();
  // Right after characters typed into no field, C is more typing, not New issue (A17-11).
  await owner.keyboard.press("c");
  await expect(owner.getByRole("dialog", { name: "New issue" })).toHaveCount(0);
  await owner.waitForTimeout(1100);

  // C opens New issue with only the projects the owner may create issues in; the draft outlives the dialog.
  await owner.keyboard.press("c");
  const create = owner.getByRole("dialog", { name: "New issue" });
  // Options follow the sidebar's project order, which is the API's.
  const writable = (await api<{ items: { name: string; key: string; capabilities: { mutateIssues: boolean } }[] }>(owner, "GET", `/workspaces/${workspace}/projects?limit=100`))
    .items.filter((item) => item.capabilities.mutateIssues).map((item) => `${item.key} ${item.name}`);
  // The project chip (ADR 0088) opens the list; the chip names the chosen project.
  const coreProject = await api<{ key: string; name: string }>(owner, "GET", `/workspaces/${workspace}/projects/${core}`);
  await expect(create.getByRole("button", { name: `Project ${coreProject.key} ${coreProject.name}` })).toBeVisible();
  await create.getByRole("button", { name: /^Project /u }).click();
  await expect(create.getByRole("listbox", { name: "Project" }).getByRole("option")).toHaveText(writable, { useInnerText: true });
  // Escape closes the popup only, and focus goes back to the chip (ADR 0088).
  await owner.keyboard.press("Escape");
  await expect(create.getByRole("button", { name: /^Project /u })).toBeFocused();
  await create.getByLabel("Title").fill(`Drafted ${run}`);
  const editor = create.getByRole("textbox", { name: "Description" });
  await editor.click();
  await owner.keyboard.type("Plain then ");
  await owner.keyboard.press("ControlOrMeta+b");
  await owner.keyboard.type("bold");
  await expect.poll(() => owner.evaluate((key) => localStorage.getItem(key), `schoty:draft:new-issue:${me.id}:${workspace}`)).toContain("bold");
  await create.getByRole("button", { name: "Close" }).click();
  await expect(create).toHaveCount(0);
  await owner.reload();
  await expect(owner.locator(".issue-list [data-issue]").first()).toBeVisible();
  // The navigator's button opens it too, and closing returns focus to the button.
  const button = owner.getByRole("complementary", { name: "Workspace navigation" }).getByRole("button", { name: /^New issue/u });
  await button.click();
  await expect(create.getByLabel("Title")).toHaveValue(`Drafted ${run}`);
  await owner.keyboard.press("Escape");
  await expect(button).toBeFocused();
  await button.click();
  await expect(create.getByLabel("Title")).toHaveValue(`Drafted ${run}`);
  await expect(editor).toContainText("Plain then bold");
  // Assignees and Labels are chips whose popovers hold the pickers (ADR 0088).
  await create.getByRole("button", { name: /^Assignees/u }).click();
  await create.getByRole("combobox", { name: "Assignees" }).fill("Workspace Owner");
  await create.getByRole("option", { name: "Workspace Owner" }).click();
  await expect(create.getByRole("option", { name: "Workspace Owner" })).toHaveAttribute("aria-selected", "true");
  await owner.keyboard.press("Escape");
  await expect(create.getByRole("button", { name: "Assignees Workspace Owner" })).toBeVisible();
  await create.getByRole("button", { name: /^Labels/u }).click();
  await create.getByRole("combobox", { name: "Labels" }).fill(`frontend-${run}`);
  await create.getByRole("option", { name: `frontend-${run}` }).click();
  await owner.keyboard.press("Escape");
  await expect(create.getByRole("button", { name: `Labels frontend-${run}` })).toBeVisible();
  await noViolations(owner, "New issue dialog");
  await create.getByRole("button", { name: "Create issue" }).click();
  const made = owner.getByRole("region", { name: new RegExp(`Drafted ${run}$`, "u") });
  await expect(made).toBeVisible();
  const key = new URL(owner.url()).searchParams.get("issue") ?? "";
  const issue = await api<Issue & { assigneeIds: string[]; labelIds: string[]; projectId: string }>(owner, "GET", `/workspaces/${workspace}/issues/by-key/${key}`);
  expect(issue).toEqual(expect.objectContaining({ projectId: core, assigneeIds: [me.id], labelIds: [coreLabel] }));
  type Node = { type: string; text?: string; marks?: { type: string }[]; content?: Node[] };
  const texts = (node: Node): Node[] => [...(node.type === "text" ? [node] : []), ...(node.content ?? []).flatMap(texts)];
  expect(texts(issue.description as Node)).toEqual(expect.arrayContaining([expect.objectContaining({ text: "bold", marks: [expect.objectContaining({ type: "bold" })] })]));
  expect(await owner.evaluate((name) => localStorage.getItem(name), `schoty:draft:new-issue:${me.id}:${workspace}`)).toBeNull();
  await made.getByRole("button", { name: "Close issue" }).click();
  await owner.keyboard.press("c");
  await expect(create.getByLabel("Title")).toHaveValue("");
  await owner.keyboard.press("Escape");

  // The palette lists the shortcuts with their keys.
  await owner.keyboard.press("ControlOrMeta+k");
  await owner.keyboard.type("new issue");
  await expect(owner.getByRole("option", { name: /New issue C$/u })).toBeVisible();
  await owner.keyboard.press("Enter");
  await expect(create).toBeVisible();
  await owner.keyboard.press("Escape");
  await expect(create).toHaveCount(0);
  await owner.keyboard.press("ControlOrMeta+k");
  await owner.keyboard.type("go to board");
  await expect(owner.getByRole("option", { name: /Go to Board.*G then B$/u })).toBeVisible();
  await owner.keyboard.press("Enter");
  await expect(owner.locator(":focus")).toHaveAccessibleName(/^Board of /u);
  await expect(owner.locator(":focus")).toHaveAttribute("aria-current", "page");

  // Vera only reads CORE, so her picker leaves it out and offers only projects she may create in.
  const pick = await project(`Vera writes ${run}`, `V${run.toUpperCase()}`);
  await api(owner, "POST", `/workspaces/${workspace}/projects/${pick}/grants`, { userId: viewerId, role: "contributor" },
    { "If-Match": await etag(owner, `/workspaces/${workspace}/projects/${pick}`) }, 201);
  await viewer.goto(`/?workspace=${workspace}&project=${core}&tab=issues`);
  await expect(viewer.locator(".issue-list [data-issue]").first()).toBeVisible();
  const allowed = (await api<{ items: { id: string; name: string; key: string; capabilities: { mutateIssues: boolean } }[] }>(viewer, "GET", `/workspaces/${workspace}/projects?limit=100`)).items;
  expect(allowed.find((item) => item.id === core)?.capabilities.mutateIssues).toBe(false);
  const hersAllowed = allowed.filter((item) => item.capabilities.mutateIssues).map((item) => `${item.key} ${item.name}`);
  expect(hersAllowed).toContain(`V${run.toUpperCase()} Vera writes ${run}`);
  await viewer.keyboard.press("c");
  const hers = viewer.getByRole("dialog", { name: "New issue" });
  await expect(hers).toBeVisible();
  await hers.getByRole("button", { name: /^Project /u }).click();
  await expect(hers.getByRole("listbox", { name: "Project" }).getByRole("option")).toHaveText(hersAllowed, { useInnerText: true });
  await viewer.keyboard.press("Escape");
  await viewer.keyboard.press("Escape");
});

test("shell: sidebar collapse remembered per device, project pages, app confirmations, and issues close back to the page they opened from", async ({ browser }) => {
  const nav = owner.getByRole("complementary", { name: "Workspace navigation" });
  const toggle = owner.getByRole("button", { name: "Sidebar", exact: true });
  const projects = owner.getByRole("navigation", { name: "Projects" });
  await api(owner, "POST", `/workspaces/${workspace}/views`, {
    name: `Shell board ${run}`, scope: "project", scopeId: core, query: { filter: { kind: "project", id: core } }, display: { layout: "board", grouping: "none", columns: [] },
  }, key(), 201);
  await owner.goto(`/?workspace=${workspace}&project=${core}&tab=issues`);
  await expect(owner.locator(".issue-list [data-issue]").first()).toBeVisible();

  // The project name is the only page heading; "Issues" is the current tab, not a second heading.
  await expect(owner.getByRole("heading", { name: "Issues", exact: true })).toHaveCount(0);
  await expect(owner.getByRole("navigation", { name: "Project pages" }).getByRole("link", { name: "Issues" })).toHaveAttribute("aria-current", "page");

  // The current project's pages are listed under it; another project's open on request.
  await expect(projects.getByRole("button", { name: `Pages of Filter core ${run}` })).toHaveAttribute("aria-expanded", "true");
  await expect(projects.getByRole("link", { name: `Issues of Filter core ${run}` })).toHaveAttribute("aria-current", "page");
  const opsPages = projects.getByRole("button", { name: `Pages of Filter ops ${run}` });
  await expect(opsPages).toHaveAttribute("aria-expanded", "false");
  await expect(projects.getByRole("link", { name: `Milestones of Filter ops ${run}` })).toHaveCount(0);
  await opsPages.click();
  await projects.getByRole("link", { name: `Milestones of Filter ops ${run}` }).click();
  await expect(owner.getByRole("region", { name: "Milestones" })).toContainText(`Hidden milestone ${run}`);
  // ADR 0091: the header's switcher holds Issues and Board only; Milestones is named in the header and current in the navigator.
  await expect(owner.locator(".view-head .view-page-name")).toHaveText("Milestones");
  await expect(projects.getByRole("link", { name: `Milestones of Filter ops ${run}` })).toHaveAttribute("aria-current", "page");
  await projects.getByRole("link", { name: `Board of Filter core ${run}` }).click();
  // The project's saved views are listed under it in the sidebar, not under its Board page (ADR 0084, V21-9).
  await expect(owner.getByRole("region", { name: "Board", exact: true })).toBeVisible();
  await expect(projects.getByRole("link", { name: `Shell board ${run} in Filter core ${run}` })).toBeVisible();
  await noViolations(owner, "sidebar expanded, project boards");

  // Collapsed, the navigator hides and the account button moves to the top bar (ADR 0168); the choice outlives a reload on this device.
  await expect(toggle).toHaveAttribute("aria-expanded", "true");
  await toggle.click();
  await expect(toggle).toHaveAttribute("aria-expanded", "false");
  await expect(nav).toBeHidden();
  await expect(owner.getByRole("banner").getByRole("button", { name: "Account: Workspace Owner" })).toBeVisible();
  await noViolations(owner, "sidebar collapsed");
  await owner.reload();
  await expect(toggle).toHaveAttribute("aria-expanded", "false");
  await expect(nav).toBeHidden();

  // Narrow screens ignore it: Menu shows the whole sidebar.
  for (const state of ["collapsed", "expanded"]) {
    await owner.setViewportSize({ width: 390, height: 844 });
    await expect(toggle).toBeHidden();
    await owner.getByRole("button", { name: "Menu" }).click();
    await expect(nav.getByText("My work", { exact: true })).toBeVisible();
    await noViolations(owner, `narrow sidebar (${state} on desktop)`);
    await owner.getByRole("button", { name: "Menu" }).click();
    await owner.setViewportSize({ width: 1280, height: 900 });
    if (state === "collapsed") await toggle.click();
  }
  await expect(toggle).toHaveAttribute("aria-expanded", "true");
  await owner.reload();
  await expect(toggle).toHaveAttribute("aria-expanded", "true");
  await expect(nav.getByText("My work", { exact: true })).toBeVisible();

  // Bulk trash asks nothing: the issues go at once, and the toast's Undo restores both (Laws of UX: Tesler's law).
  const doomed = [await createIssue(core, `Doomed one ${run}`), await createIssue(core, `Doomed two ${run}`)];
  await owner.goto(`/?workspace=${workspace}&project=${core}&tab=issues`);
  for (const issue of doomed) await owner.getByRole("checkbox", { name: `Select ${issue.key}` }).check();
  await owner.getByRole("button", { name: "Move to trash", exact: true }).click();
  await expect(owner.locator("#toast-text")).toHaveText("Moved 2 issues to the trash.");
  await expect(owner.getByRole("link", { name: `Doomed one ${run}` })).toHaveCount(0);
  await expect(owner.getByRole("link", { name: `Doomed two ${run}` })).toHaveCount(0);
  await noViolations(owner, "trash toast with Undo");
  await owner.locator("#toast-action").click();
  await expect(owner.locator("#toast-text")).toHaveText("Restored 2 of 2 issues.");
  await expect(owner.getByRole("link", { name: `Doomed one ${run}` })).toBeVisible();
  await owner.getByRole("checkbox", { name: `Select ${doomed[0]?.key ?? ""}` }).check();
  await owner.getByRole("checkbox", { name: `Select ${doomed[1]?.key ?? ""}` }).check();
  await owner.getByRole("button", { name: "Move to trash", exact: true }).click();
  await expect(owner.getByRole("link", { name: `Doomed one ${run}` })).toHaveCount(0);

  // An issue opened from My work, search or the inbox closes back to that page, not to its project.
  const close = async (page: Page, heading: string, expected: Record<string, string>) => {
    await page.getByRole("button", { name: "Close issue" }).click();
    await expect(page.getByRole("heading", { name: heading, exact: true })).toBeVisible();
    expect(Object.fromEntries(new URL(page.url()).searchParams)).toEqual({ workspace, ...expected });
  };
  await owner.goto(`/?workspace=${workspace}&page=home`);
  // My work shows seven rows a group and says how many more there are (laws of UX: Miller's law): open the overdue ones whole.
  await expect(owner.getByRole("region", { name: /^Overdue/u })).toBeVisible();
  const more = owner.getByRole("button", { name: /^Show \d+ more in Overdue$/u });
  if (await more.isVisible()) await more.click();
  await owner.getByRole("link", { name: `Urgent mine ${run}` }).first().click();
  await expect(owner.getByRole("region", { name: new RegExp(`Urgent mine ${run}$`, "u") })).toBeVisible();
  expect(new URL(owner.url()).searchParams.get("project")).toBeNull();
  await close(owner, "My work", { page: "home" });

  const search = owner.getByRole("combobox", { name: "Search" });
  await search.fill(`Low ${run}`);
  await owner.getByRole("option", { name: new RegExp(`Low ${run}`, "u") }).click();
  await expect(owner.getByRole("region", { name: new RegExp(`Low ${run}$`, "u") })).toBeVisible();
  await close(owner, "My work", { page: "home" });
  await search.fill(`Low ${run}`);
  await search.press("Enter");
  await owner.getByRole("region", { name: "Issues" }).getByRole("link", { name: new RegExp(`Low ${run}`, "u") }).click();
  await expect(owner.getByRole("region", { name: new RegExp(`Low ${run}$`, "u") })).toBeVisible();
  await close(owner, `Results for “Low ${run}”`, { q: `Low ${run}` });

  const dana = await contributor(browser, "inbox");
  const pinged = await createIssue(core, `Inbox ping ${run}`, { assigneeIds: [dana.id] });
  await dana.page.goto(`/?workspace=${workspace}&page=inbox`);
  await dana.page.getByRole("link", { name: new RegExp(`${pinged.key} Inbox ping ${run}`, "u") }).click();
  await expect(dana.page.getByRole("region", { name: new RegExp(`Inbox ping ${run}$`, "u") })).toBeVisible();
  await close(dana.page, "Inbox", { page: "inbox" });
});
