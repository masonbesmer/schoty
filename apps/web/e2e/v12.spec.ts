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
