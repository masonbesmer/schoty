import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Browser, type Page } from "@playwright/test";
import { base, login } from "./helpers.ts";

// v1.2 journeys (docs/26-v1.2.md). V12-2: the filter bar on the project list, saved list views and
// boards. Names carry a per-run suffix so the file can run again on one stack.
test.describe.configure({ mode: "serial", timeout: 120_000 });

const wcag = ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"];
const run = Date.now().toString(36).slice(-6);

async function noViolations(page: Page, name: string) {
  for (const colorScheme of ["light", "dark"] as const) {
    await page.emulateMedia({ colorScheme });
    const result = await new AxeBuilder({ page }).withTags(wcag).analyze();
    const summary = result.violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(" ")).slice(0, 3).join(" | ")}`);
    expect(summary, `${name} (${colorScheme}) accessibility violations`).toEqual([]);
  }
  await page.emulateMedia({ colorScheme: "light" });
}

async function api<T>(page: Page, method: "GET" | "POST" | "PUT", path: string, body?: object, headers: Record<string, string> = {}, status = 200): Promise<T> {
  const response = await page.request.fetch(`/api/v1${path}`, { method, headers: { Origin: base, ...headers }, ...(body && { data: body }) });
  expect(response.status(), `${method} ${path}: ${await response.text()}`).toBe(status);
  return await response.json() as T;
}
const etag = async (page: Page, path: string) => (await page.request.get(`/api/v1${path}`)).headers().etag ?? "";
const key = () => ({ "Idempotency-Key": crypto.randomUUID() });

type Filter = { kind: string; id?: string; value?: string; operator?: string; children?: Filter[] };
type Issue = { id: string; key: string };
let owner: Page;
let viewer: Page;
let viewerId = "";
let org = "";
let core = "";
let ops = "";
let coreLabel = "";
let opsLabel = "";
const issues: Record<string, Issue> = {};
/** React's warnings for a render loop, as the owner's console reports them. */
const loops: string[] = [];

async function project(name: string, projectKey: string) {
  const team = (await api<{ items: { id: string }[] }>(owner, "GET", `/orgs/${org}/teams`)).items[0]?.id;
  return (await api<{ id: string }>(owner, "POST", `/orgs/${org}/projects`,
    { owningTeamId: team, slug: `${projectKey.toLowerCase()}-${run}`, key: projectKey, name, visibility: "private" }, {}, 201)).id;
}
const label = async (projectId: string, name: string) => (await api<{ id: string }>(owner, "POST", `/orgs/${org}/labels`, { projectId, name }, {}, 201)).id;
const createIssue = (projectId: string, title: string, extra: object = {}) =>
  api<Issue>(owner, "POST", `/orgs/${org}/issues`, { projectId, title, ...extra }, key(), 201);

/** Keys of every issue a direct issues/query call returns for this filter. */
async function queryKeys(page: Page, filter: Filter) {
  return (await api<{ items: Issue[] }>(page, "POST", `/orgs/${org}/issues/query?limit=100`, { filter })).items.map((i) => i.key).sort();
}
const rowKeys = async (page: Page) => (await page.locator("table.issues tbody tr code").allTextContents()).sort();
const cardKeys = async (page: Page) => (await page.locator(".board .card .card-key").allTextContents()).sort();
const urlFilter = (page: Page) => JSON.parse(new URL(page.url()).searchParams.get("filter") ?? "null") as Filter | null;

/** Adds a chip through the bar: "+ Filter", the field, then one value from its picker. */
async function addChip(page: Page, field: string, value: string, scope = page.locator("body")) {
  await scope.getByRole("button", { name: "+ Filter" }).click();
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
  await expect(owner.getByRole("link", { name: "Workspace Owner" })).toBeVisible();
  const orgs = await api<{ items: { id: string; slug: string }[] }>(owner, "GET", "/orgs");
  org = orgs.items.find((item) => item.slug === "workspace")?.id ?? orgs.items[0]?.id ?? "";
  core = await project(`Filter core ${run}`, `F${run.toUpperCase()}`);
  ops = await project(`Filter ops ${run}`, `G${run.toUpperCase()}`);
  coreLabel = await label(core, `frontend-${run}`);
  opsLabel = await label(ops, `secret-ops-${run}`);
  await api(owner, "POST", `/orgs/${org}/projects/${ops}/milestones`, { name: `Hidden milestone ${run}` }, key(), 201);
  const me = await api<{ id: string }>(owner, "GET", "/me");
  issues.urgent = await createIssue(core, `Urgent mine ${run}`, { priority: "urgent", assigneeIds: [me.id], labelIds: [coreLabel], dueDate: "2026-12-10" });
  issues.high = await createIssue(core, `High unassigned ${run}`, { priority: "high", dueDate: "2027-02-01" });
  issues.highLabelled = await createIssue(core, `High labelled ${run}`, { priority: "high", labelIds: [coreLabel] });
  issues.low = await createIssue(core, `Low ${run}`, { priority: "low" });
  issues.ops = await createIssue(ops, `Ops secret ${run}`, { priority: "high", labelIds: [opsLabel] });
  viewer = await invite(browser);
});

/** A member who can read CORE only, as a project viewer, signed in in their own context. */
async function invite(browser: Browser) {
  const { token } = await api<{ token: string }>(owner, "POST", `/orgs/${org}/invites`, { email: `vera-${run}@example.test`, role: "member" }, {}, 201);
  const page = await (await browser.newContext({ baseURL: base, viewport: { width: 1280, height: 900 } })).newPage();
  expect((await page.request.post(`/api/v1/orgs/${org}/invites/redeem`, {
    headers: { Origin: base }, data: { token, displayName: `Vera ${run}`, password: "v12 member fixture password only" },
  })).status()).toBe(201);
  viewerId = (await api<{ id: string }>(page, "GET", "/me")).id;
  await api(owner, "POST", `/orgs/${org}/projects/${core}/grants`, { userId: viewerId, role: "viewer" },
    { "If-Match": await etag(owner, `/orgs/${org}/projects/${core}`) }, 201);
  return page;
}

/** A project-scoped board of CORE with one column per status, built in the browser. */
async function board(name: string) {
  const view = await api<{ id: string }>(owner, "POST", `/orgs/${org}/views`, {
    name, scope: "project", scopeId: core, query: { filter: { kind: "project", id: core } }, display: { layout: "board", grouping: "none", columns: [] },
  }, key(), 201);
  await owner.goto(`/?org=${org}&view=${view.id}`);
  await owner.getByRole("button", { name: "Add status columns" }).click();
  await expect(owner.locator(".board .column").first()).toBeVisible();
  return view.id;
}

test("project list: chips filter like issues/query, live in the URL and survive a reload", async () => {
  await owner.goto(`/?org=${org}&project=${core}`);
  await expect(owner.locator("table.issues tbody tr")).toHaveCount(4);
  await addChip(owner, "Priority", "High");
  const priority: Filter = { kind: "priority", value: "high" };
  expect(urlFilter(owner)).toEqual(priority);
  await expect(owner.locator("table.issues tbody tr")).toHaveCount(2);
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
  await expect(owner.locator("table.issues tbody tr")).toHaveCount(2);
  expect(await rowKeys(owner)).toEqual([issues.urgent?.key, issues.highLabelled?.key].sort());
  expect(await rowKeys(owner)).toEqual(await queryKeys(owner, { kind: "and", children: [{ kind: "project", id: core }, ...both.children ?? []] }));

  await owner.reload();
  await expect(owner.getByRole("button", { name: "Priority: High, Urgent", exact: true })).toBeVisible();
  await expect(owner.getByRole("button", { name: `Label: frontend-${run}`, exact: true })).toBeVisible();
  await expect(owner.locator("table.issues tbody tr")).toHaveCount(2);

  // Assignee "me" and "unassigned", and a due-date condition.
  await owner.getByRole("button", { name: "Clear filters" }).click();
  await expect(owner.locator("table.issues tbody tr")).toHaveCount(4);
  await addChip(owner, "Assignee", "Me");
  await expect(owner.locator("table.issues tbody tr")).toHaveCount(1);
  expect(await rowKeys(owner)).toEqual(await queryKeys(owner, { kind: "and", children: [{ kind: "project", id: core }, { kind: "assigned-to-me" }] }));
  await owner.getByRole("button", { name: "Remove filter Assignee: Me" }).click();
  await addChip(owner, "Assignee", "Unassigned");
  await expect(owner.locator("table.issues tbody tr")).toHaveCount(3);
  expect(await rowKeys(owner)).toEqual(await queryKeys(owner, { kind: "and", children: [{ kind: "project", id: core }, { kind: "unassigned" }] }));
  await owner.getByRole("button", { name: "Clear filters" }).click();
  await owner.getByRole("button", { name: "+ Filter" }).click();
  await owner.getByRole("dialog", { name: "Add a filter" }).getByRole("button", { name: "Due date", exact: true }).click();
  const due = owner.getByRole("dialog", { name: "Filter by Due date" });
  await due.getByLabel("Condition").selectOption({ label: "before" });
  await due.getByLabel("Due date").fill("2027-01-01");
  await due.getByRole("button", { name: "Apply" }).click();
  await expect(owner.getByRole("button", { name: "Due date before 2027-01-01", exact: true })).toBeVisible();
  await expect(owner.locator("table.issues tbody tr")).toHaveCount(1);
  expect(await rowKeys(owner)).toEqual([issues.urgent?.key]);
  await noViolations(owner, "project list with filters");
  await owner.getByRole("button", { name: "Due date before 2027-01-01", exact: true }).click();
  await expect(owner.getByRole("dialog", { name: "Filter by Due date" })).toBeVisible();
  await noViolations(owner, "filter popover");
  await owner.keyboard.press("Escape");
  await expect(owner.getByRole("button", { name: "Due date before 2027-01-01", exact: true })).toBeFocused();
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
  await expect(viewer.getByRole("button", { name: "View settings" })).toHaveCount(0);

  await owner.getByRole("button", { name: "Save to view" }).click();
  await expect.poll(() => urlFilter(owner)).toBeNull();
  const saved = await api<{ query: { filter: Filter } }>(owner, "GET", `/orgs/${org}/views/${view}`);
  expect(saved.query.filter).toEqual({ kind: "and", children: [viewFilter, priority] });
  await expect(owner.locator(".board .card")).toHaveCount(2);
  await expect(owner.getByRole("button", { name: "Save to view" })).toHaveCount(0);
});

test("view settings: the filter editor edits the view's chips and keeps its project scope", async () => {
  const view = await api<{ id: string }>(owner, "POST", `/orgs/${org}/views`, {
    name: `Filter list ${run}`, scope: "personal", query: { filter: { kind: "and", children: [{ kind: "project", id: core }, { kind: "priority", value: "low" }] } },
    display: { layout: "list", grouping: "none", columns: [] },
  }, key(), 201);
  await owner.goto(`/?org=${org}&view=${view.id}`);
  await expect(owner.locator("table.issues tbody tr")).toHaveCount(1);
  await owner.getByRole("button", { name: "View settings" }).click();
  const dialog = owner.getByRole("dialog", { name: "View settings" });
  await expect(dialog.getByRole("button", { name: "Priority: Low", exact: true })).toBeVisible();
  await dialog.getByRole("button", { name: "Remove filter Priority: Low" }).click();
  await addChip(owner, "Priority", "Urgent", dialog);
  await noViolations(owner, "view settings filter editor");
  await dialog.getByRole("button", { name: "Save view" }).click();
  await expect(dialog).toBeHidden();
  const saved = await api<{ query: { filter: Filter } }>(owner, "GET", `/orgs/${org}/views/${view.id}`);
  expect(saved.query.filter).toEqual({ kind: "and", children: [{ kind: "project", id: core }, { kind: "priority", value: "urgent" }] });
  await expect(owner.locator("table.issues tbody tr")).toHaveCount(1);
  expect(await rowKeys(owner)).toEqual([issues.urgent?.key]);

  // A list view with URL chips equals issues/query with the view's filter and the chips.
  await owner.getByRole("button", { name: "View settings" }).click();
  await owner.getByRole("dialog", { name: "View settings" }).getByRole("button", { name: "Remove filter Priority: Urgent" }).click();
  await owner.getByRole("dialog", { name: "View settings" }).getByRole("button", { name: "Save view" }).click();
  await expect(owner.locator("table.issues tbody tr")).toHaveCount(4);
  await addChip(owner, "Label", `frontend-${run}`);
  await expect(owner.locator("table.issues tbody tr")).toHaveCount(2);
  expect(await rowKeys(owner)).toEqual(await queryKeys(owner, { kind: "and", children: [{ kind: "project", id: core }, { kind: "label", id: coreLabel }] }));
});

test("options and results never include an unreadable project", async () => {
  // The viewer reads CORE only. Their own organization-wide view offers CORE's values, never OPS's.
  const view = await api<{ id: string }>(viewer, "POST", `/orgs/${org}/views`, {
    name: `Everything ${run}`, scope: "personal", query: {}, display: { layout: "list", grouping: "none", columns: [] },
  }, key(), 201);
  await viewer.goto(`/?org=${org}&view=${view.id}`);
  await expect(viewer.getByRole("heading", { name: `Everything ${run}` })).toBeVisible();
  for (const [field, hidden, shown] of [["Label", `secret-ops-${run}`, `frontend-${run}`], ["Milestone", `Hidden milestone ${run}`, undefined]] as const) {
    await viewer.getByRole("button", { name: "+ Filter" }).click();
    await viewer.getByRole("dialog", { name: "Add a filter" }).getByRole("button", { name: field, exact: true }).click();
    const popover = viewer.getByRole("dialog", { name: `Filter by ${field}` });
    await popover.getByRole("combobox", { name: field }).focus();
    if (shown) await expect(popover.getByRole("option", { name: shown, exact: true })).toBeVisible();
    await expect(popover.getByRole("option", { name: hidden })).toHaveCount(0);
    await viewer.keyboard.press("Escape");
    if (await popover.isVisible()) await viewer.keyboard.press("Escape");
  }

  // A hand-made URL naming OPS's label shows no OPS issue.
  await viewer.goto(`/?org=${org}&view=${view.id}&filter=${encodeURIComponent(JSON.stringify({ kind: "label", id: opsLabel }))}`);
  await expect(viewer.getByRole("button", { name: "Label: Unknown", exact: true })).toBeVisible();
  await expect(viewer.locator("table.issues")).toHaveCount(0);
  await expect(viewer.getByText(issues.ops?.key ?? "missing")).toHaveCount(0);

  // On CORE's own list the viewer sees CORE's label and filters by it.
  await viewer.goto(`/?org=${org}&project=${core}`);
  await addChip(viewer, "Label", `frontend-${run}`);
  await expect(viewer.locator("table.issues tbody tr")).toHaveCount(2);
  expect(await rowKeys(viewer)).toEqual(await queryKeys(viewer, { kind: "and", children: [{ kind: "project", id: core }, { kind: "label", id: coreLabel }] }));
  expect(await rowKeys(viewer)).not.toContain(issues.ops?.key);
});

// V12-3: grouping, columns and sort on the project list, sort on the board.
const param = (page: Page, name: string) => new URL(page.url()).searchParams.get(name);
const headings = (page: Page) => page.locator(".view-group h3");
const headers = (page: Page) => page.locator("table.issues").first().locator("thead th").allTextContents();

/** Texts of headers and date cells that take more than one line box. */
const wrapped = (page: Page) => page.locator("table.issues th, table.issues td.date").evaluateAll((cells) => cells.flatMap((cell) => {
  const range = document.createRange();
  range.selectNodeContents(cell);
  const tops = new Set([...range.getClientRects()].filter((rect) => rect.width > 0).map((rect) => Math.round(rect.top)));
  return tops.size > 1 ? [cell.textContent] : [];
}));

test("project list: grouping, columns and sort live in the URL, survive a reload and never wrap at 1280px", async () => {
  await owner.goto(`/?org=${org}&project=${core}`);
  await expect(owner.locator("table.issues tbody tr")).toHaveCount(4);
  expect(await headers(owner)).toEqual(["", "Key", "Title", "Type", "Status", "Priority", "Due"]);

  await owner.getByRole("combobox", { name: "Group by", exact: true }).selectOption({ label: "Priority" });
  expect(param(owner, "group")).toBe("priority");
  await expect(headings(owner)).toHaveText(["Urgent 1", "High 2", "Low 1"]);

  await owner.locator(".column-menu summary").click();
  const menu = owner.locator(".column-menu");
  await menu.getByRole("checkbox", { name: "Type", exact: true }).uncheck();
  for (const column of ["Assignees", "Labels", "Start", "Updated"]) await menu.getByRole("checkbox", { name: column, exact: true }).check();
  expect(param(owner, "columns")).toBe("key,title,status,priority,due-date,assignees,labels,start-date,updated-at");
  await noViolations(owner, "project list column menu");
  await owner.keyboard.press("Escape");
  await expect(menu.getByRole("group", { name: "Columns" })).toBeHidden();
  await expect(owner.locator(".column-menu summary")).toBeFocused();
  await owner.getByRole("combobox", { name: "Sort", exact: true }).selectOption({ label: "Due date" });
  expect(param(owner, "sort")).toBe("due");

  const columns = ["", "Key", "Title", "Status", "Priority", "Due", "Assignees", "Labels", "Start", "Updated"];
  await owner.reload();
  await expect(headings(owner)).toHaveText(["Urgent 1", "High 2", "Low 1"]);
  expect(await headers(owner)).toEqual(columns);
  await expect(owner.getByRole("combobox", { name: "Group by", exact: true })).toHaveValue("priority");
  await expect(owner.getByRole("combobox", { name: "Sort", exact: true })).toHaveValue("due");
  // Within a group the server's order holds: due 2027-02-01 before no due date.
  expect(await owner.locator(".view-group").nth(1).locator("tbody code").allTextContents()).toEqual([issues.high?.key, issues.highLabelled?.key]);
  expect(await wrapped(owner)).toEqual([]);
  // Opening an issue keeps the list's grouping, columns and sort beside it.
  await owner.getByRole("link", { name: `Urgent mine ${run}` }).click();
  await expect.poll(() => param(owner, "issue")).toBe(issues.urgent?.key);
  expect([param(owner, "group"), param(owner, "sort"), param(owner, "columns")]).toEqual(["priority", "due", "key,title,status,priority,due-date,assignees,labels,start-date,updated-at"]);
  await expect(headings(owner)).toHaveText(["Urgent 1", "High 2", "Low 1"]);
  await owner.goBack();
  await expect.poll(() => param(owner, "issue")).toBeNull();

  // A label grouping lists issues without a label last, and the chips still apply.
  await owner.getByRole("combobox", { name: "Group by", exact: true }).selectOption({ label: "Label" });
  await expect(headings(owner)).toHaveText([`frontend-${run} 2`, "No label 2"]);
  await addChip(owner, "Priority", "High");
  await expect(owner.locator("table.issues tbody tr")).toHaveCount(2);
  await expect(headings(owner)).toHaveText([`frontend-${run} 1`, "No label 1"]);
  expect(param(owner, "group")).toBe("label");
  expect(await rowKeys(owner)).toEqual(await queryKeys(owner, { kind: "and", children: [{ kind: "project", id: core }, { kind: "priority", value: "high" }] }));
  await owner.getByRole("checkbox", { name: `Select all in frontend-${run}` }).check();
  await expect(owner.getByText("1 selected")).toBeVisible();
  await noViolations(owner, "grouped project list");
});

test("board: a URL sort orders the cards like issues/query and survives a reload", async () => {
  await board(`Sort board ${run}`);
  await owner.getByRole("combobox", { name: "Sort", exact: true }).selectOption({ label: "Priority" });
  expect(param(owner, "sort")).toBe("priority");
  await expect(owner.locator(".board .card")).toHaveCount(4);
  await expect(owner.getByText("Sorted: choose Board order to reorder cards.")).toBeVisible();
  const order = (await api<{ items: Issue[] }>(owner, "POST", `/orgs/${org}/issues/query?limit=100`,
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
  await expect(owner.getByRole("combobox", { name: "Sort", exact: true })).toHaveValue("priority");
  await check();
  await owner.getByRole("combobox", { name: "Sort", exact: true }).selectOption({ label: "Board order" });
  expect(param(owner, "sort")).toBeNull();
  await expect(owner.getByText("Sorted: choose Board order to reorder cards.")).toHaveCount(0);
  await expect(owner.locator(".board .card")).toHaveCount(4);
});

/** Card titles the hover "Move…" button overlaps: the button sits in the card's foot (V12-4). */
async function movesOverTitles(page: Page) {
  const overlaps: string[] = [];
  for (const card of await page.locator(".board .card:has(.card-move)").all()) {
    await card.hover();
    const button = await card.locator(".card-move").boundingBox();
    const title = await card.locator(".card-title").boundingBox();
    if (!button || !title) throw new Error("card without a title or Move button");
    if (button.x < title.x + title.width && title.x < button.x + button.width && button.y < title.y + title.height && title.y < button.y + button.height) {
      overlaps.push(await card.locator(".card-title").innerText());
    }
  }
  return overlaps;
}

test("cards and rows: type, avatars, labels, blocker and short dates, each switchable per view", async ({ browser }) => {
  // HIGH blocks URGENT; LOW blocks HIGH LABELLED but is then completed, so that issue is not blocked.
  const issuePath = (issue: Issue | undefined) => `/orgs/${org}/issues/${issue?.id ?? ""}`;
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
  await expect(urgent.locator(".type")).toHaveAttribute("title", "Task");
  await expect(urgent.locator(".lozenge")).toBeVisible();
  await expect(urgent.getByText("Urgent", { exact: true })).toBeVisible();
  await expect(urgent.locator(".avatar")).toHaveText(["WO"]);
  await expect(urgent.locator(".avatar")).toHaveAttribute("title", "Workspace Owner");
  await expect(urgent.locator(".label-chip")).toHaveText([`frontend-${run}`]);
  await expect(urgent.getByText("Blocked", { exact: true })).toBeVisible();
  const due = urgent.locator("time");
  await expect(due).toHaveText(/^Due Dec 10(, 2026)?$/u);
  await expect(due).toHaveAttribute("dateTime", "2026-12-10");
  await expect(due).toHaveAttribute("title", "Thursday, December 10, 2026");
  await expect(card(issues.highLabelled).getByText("Blocked", { exact: true })).toHaveCount(0);
  await expect(card(longTitle)).toBeVisible();
  expect(await movesOverTitles(owner)).toEqual([]);
  await noViolations(owner, "board with every card field");

  // A touch screen (44px targets, the button always shown) keeps the Move button off the title too.
  const touch = await (await browser.newContext({ baseURL: base, viewport: { width: 1280, height: 900 }, hasTouch: true, isMobile: true,
    storageState: await owner.context().storageState() })).newPage();
  await touch.goto(`/?org=${org}&view=${view}`);
  await expect(touch.locator(".board .card")).toHaveCount(5);
  await expect(touch.locator(".board .card .card-move").first()).toBeVisible();
  expect(await touch.locator(".card-move").first().evaluate((el) => el.getBoundingClientRect().height)).toBeGreaterThanOrEqual(44);
  expect(await movesOverTitles(touch)).toEqual([]);
  await touch.context().close();

  // View settings turn every card field off; the view stores it and a reload keeps it.
  await owner.getByRole("button", { name: "View settings" }).click();
  const settings = owner.getByRole("dialog", { name: "View settings" });
  const fields = settings.getByRole("group", { name: "Card fields" });
  for (const field of ["Type", "Status", "Priority", "Assignees", "Labels", "Dates", "Blocked"]) await fields.getByRole("checkbox", { name: field, exact: true }).uncheck();
  await noViolations(owner, "view settings card fields");
  await settings.getByRole("button", { name: "Save view" }).click();
  await expect(settings).toBeHidden();
  expect((await api<{ display: { cardFields?: string[] } }>(owner, "GET", `/orgs/${org}/views/${view}`)).display.cardFields).toEqual([]);
  await owner.reload();
  await expect(urgent.locator(".card-title")).toBeVisible();
  for (const part of [".type", ".lozenge", ".priority", ".avatar", ".label-chip", ".blocked", "time"]) await expect(urgent.locator(part), part).toHaveCount(0);
  await expect(urgent.locator(".card-key")).toHaveText(issues.urgent?.key ?? "");

  // Only labels and the blocker back on.
  await owner.getByRole("button", { name: "View settings" }).click();
  for (const field of ["Labels", "Blocked"]) await fields.getByRole("checkbox", { name: field, exact: true }).check();
  await settings.getByRole("button", { name: "Save view" }).click();
  await expect(settings).toBeHidden();
  await expect(urgent.locator(".label-chip")).toHaveText([`frontend-${run}`]);
  await expect(urgent.locator(".blocked")).toBeVisible();
  await expect(urgent.locator(".avatar")).toHaveCount(0);

  // Project list rows: avatars with names, label chips, short dates with the full date, the blocker mark beside the title.
  await owner.goto(`/?org=${org}&project=${core}&columns=key,title,type,assignees,labels,due-date`);
  const row = owner.locator("table.issues tbody tr").filter({ hasText: `Urgent mine ${run}` });
  await expect(row.locator(".avatars")).toContainText("You");
  await expect(row.locator(".label-chip")).toHaveText([`frontend-${run}`]);
  await expect(row.locator("td.date time")).toHaveAttribute("title", "Thursday, December 10, 2026");
  await expect(row.locator(".blocked")).toBeVisible();
  expect(await wrapped(owner)).toEqual([]);
  await noViolations(owner, "project list rows");
  await owner.locator(".column-menu summary").click();
  await owner.locator(".column-menu").getByRole("checkbox", { name: "Mark blocked issues" }).uncheck();
  expect(param(owner, "blocked")).toBe("hide");
  await expect(row.locator(".blocked")).toHaveCount(0);
  await owner.reload();
  await expect(row.locator(".avatars")).toBeVisible();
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
const focused = (page: Page) => page.evaluate(() => document.activeElement?.textContent ?? "");

test("action menu: keyboard only on a list row, offering only valid transitions", async () => {
  await owner.context().grantPermissions(["clipboard-read", "clipboard-write"], { origin: base });
  const parent = await createIssue(core, `Menu parent ${run}`);
  const issue = await createIssue(core, `Menu keys ${run}`);
  await owner.goto(`/?org=${org}&project=${core}`);
  const title = owner.getByRole("link", { name: `Menu keys ${run}`, exact: true });
  await title.focus();
  await owner.keyboard.press("Shift+F10");
  const menu = owner.getByRole("menu", { name: `Actions for ${issue.key}` });
  await expect(menu).toBeVisible();
  await expect(menu.getByRole("menuitem", { name: "Open", exact: true })).toBeFocused();
  await owner.keyboard.press("ArrowDown");
  await expect(menu.getByRole("menuitem", { name: "Open in new tab" })).toBeFocused();
  await owner.keyboard.press("End");
  await expect(menu.getByRole("menuitem", { name: "Move to trash…" })).toBeFocused();
  await owner.keyboard.press("ArrowDown");
  await expect(menu.getByRole("menuitem", { name: "Open", exact: true })).toBeFocused();
  await owner.keyboard.press("ArrowUp");
  await expect(menu.getByRole("menuitem", { name: "Move to trash…" })).toBeFocused();
  expect(await menu.getByRole("menuitem").allTextContents()).toEqual(["Open", "Open in new tab", "Change status…", "Priority…", "Assignees…", "Labels…",
    "Milestone…", "Due date…", "Copy key", "Copy link", "Set parent…", "Move to project…", "Move to trash…"]);
  await noViolations(owner, "row action menu");
  await owner.keyboard.press("Escape");
  await expect(menu).toBeHidden();
  await expect(title).toBeFocused();

  // Change status offers exactly the transitions the server allows: from Backlog only "Plan", never "Start" or "Complete".
  const allowed = (await api<{ items: { name: string }[] }>(owner, "GET", `/orgs/${org}/issues/${issue.id}/transitions`)).items.map((t) => t.name);
  await owner.keyboard.press("Shift+F10");
  await toItem(owner, "Change status…");
  await owner.keyboard.press("Enter");
  const status = owner.getByRole("dialog", { name: `Change status: ${issue.key}` });
  expect(allowed).toEqual(["Plan"]);
  await expect(status.getByRole("button", { name: "Plan" })).toBeVisible();
  expect(await status.locator(".transitions button").allTextContents()).toEqual(allowed);
  await noViolations(owner, "status dialog");
  for (let tabs = 0; tabs < 10 && await focused(owner) !== "Plan"; tabs++) await owner.keyboard.press("Tab");
  expect(await focused(owner)).toBe("Plan");
  await owner.keyboard.press("Enter");
  await expect(status).toBeHidden();
  await expect(title).toBeFocused();
  await expect.poll(async () => (await api<{ status: string }>(owner, "GET", `/orgs/${org}/issues/${issue.id}`)).status).toBe("todo");

  // Set the parent by typing its key; Enter saves.
  await owner.keyboard.press("Shift+F10");
  await toItem(owner, "Set parent…");
  await owner.keyboard.press("Enter");
  await expect(owner.getByRole("textbox", { name: "Parent issue key" })).toBeFocused();
  await owner.keyboard.type(parent.key);
  await owner.keyboard.press("Enter");
  await expect(owner.getByRole("dialog", { name: `Parent: ${issue.key}` })).toBeHidden();
  await expect(title).toBeFocused();
  await expect.poll(async () => (await api<{ parentId?: string }>(owner, "GET", `/orgs/${org}/issues/${issue.id}`)).parentId).toBe(parent.id);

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
  await viewer.goto(`/?org=${org}&project=${core}`);
  await viewer.getByRole("button", { name: `Actions for ${issue.key}` }).click();
  expect(await viewer.getByRole("menu", { name: `Actions for ${issue.key}` }).getByRole("menuitem").allTextContents())
    .toEqual(["Open", "Open in new tab", "Copy key", "Copy link"]);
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
  await owner.keyboard.press("Escape");
  await expect(labels.getByRole("listbox")).toBeHidden();
  await labels.getByRole("button", { name: "Save" }).click();
  await expect(labels).toBeHidden();
  await expect(card.locator(".label-chip")).toHaveText([`frontend-${run}`]);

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
  await due.getByLabel("Due date").fill("2026-12-24");
  await due.getByRole("button", { name: "Save" }).click();
  await expect(card.locator("time")).toHaveAttribute("dateTime", "2026-12-24");
  await expect(card.getByRole("button", { name: `Actions for ${issue.key}` })).toBeFocused();

  // Move to project: the confirmation names the new key's project prefix, the workflow and the kept status.
  const opsKey = `G${run.toUpperCase()}`;
  await card.getByRole("button", { name: `Actions for ${issue.key}` }).click();
  await menu.getByRole("menuitem", { name: "Move to project…" }).click();
  const move = owner.getByRole("dialog", { name: `Move to project: ${issue.key}` });
  await move.getByRole("combobox", { name: "Project" }).selectOption({ label: `Filter ops ${run}` });
  await expect(move.getByRole("status")).toContainText(`${issue.key} gets a new key in Filter ops ${run}: ${opsKey}-`);
  await expect(move.getByRole("status")).toContainText(`It follows ${opsKey}'s Task workflow (the same workflow as now) and keeps the status Backlog.`);
  await expect(move.getByRole("status")).toContainText("Its labels belong to this project and are removed.");
  await noViolations(owner, "move confirmation");
  await move.getByRole("button", { name: `Move to ${opsKey}` }).click();
  await expect(move).toBeHidden();
  const moved = await api<{ key: string; projectId: string; labelIds: string[] }>(owner, "GET", `/orgs/${org}/issues/${issue.id}`);
  expect(moved.projectId).toBe(ops);
  expect(moved.key).toMatch(new RegExp(`^${opsKey}-\\d+$`, "u"));
  expect(moved.labelIds).toEqual([]);
  await expect(owner.locator("#announcer")).toHaveText(`Moved ${issue.key} to Filter ops ${run} as ${moved.key}.`);
  await expect(card).toHaveCount(0);

  // The issue header has the same menu; trash from there.
  const trashed = await createIssue(core, `Menu trash ${run}`);
  await owner.goto(`/?org=${org}&project=${core}&issue=${trashed.key}`);
  const header = owner.locator(".detail-head");
  await header.getByRole("button", { name: `Actions for ${trashed.key}` }).click();
  await noViolations(owner, "issue header menu");
  await owner.getByRole("menuitem", { name: "Move to trash…" }).click();
  const confirm = owner.getByRole("dialog", { name: `Move to trash: ${trashed.key}` });
  await expect(confirm).toContainText(`Move ${trashed.key} “Menu trash ${run}” to the trash?`);
  await confirm.getByRole("button", { name: "Move to trash" }).click();
  await expect(confirm).toBeHidden();
  expect((await owner.request.get(`/api/v1/orgs/${org}/issues/${trashed.id}`)).status()).toBe(404);

  // Touch screens: the "…" button and every menu item are 44px targets.
  const parentless = await createIssue(core, `Menu touch ${run}`);
  const touch = await (await browser.newContext({ baseURL: base, viewport: { width: 1280, height: 900 }, hasTouch: true, isMobile: true,
    storageState: await owner.context().storageState() })).newPage();
  await touch.goto(`/?org=${org}&project=${core}`);
  const button = touch.getByRole("button", { name: `Actions for ${parentless.key}` });
  expect((await button.boundingBox())?.height).toBeGreaterThanOrEqual(44);
  await button.tap();
  const heights = await touch.getByRole("menuitem").evaluateAll((items) => items.map((item) => item.getBoundingClientRect().height));
  expect(heights.length).toBeGreaterThan(0);
  expect(heights.filter((height) => height < 44)).toEqual([]);
  await noViolations(touch, "touch action menu");
  await touch.context().close();
});
