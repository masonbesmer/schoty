import AxeBuilder from "@axe-core/playwright";
import { execFileSync } from "node:child_process";
import { expect, test, type Page } from "@playwright/test";
import { base, expectSwitcher, login, requiredEnv } from "./helpers.ts";

// v2.0 journeys (docs/27-v2.0.md). V20-2: the upgrade notice banner. The 2.0 migration writes the
// notices; this fresh instance has none, so the test adds one for a new member the way it does.
// V20-3: projects without teams (W04). V20-4: project views (W06, W07, W08).
test.describe.configure({ mode: "serial", timeout: 120_000 });

const wcag = ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"];
const run = Date.now().toString(36).slice(-6);

test("V20-2: the upgrade notice shows, passes axe in both themes, and stays dismissed", async ({ page, browser }) => {
  await page.goto("/login");
  await login(page);
  await expect(page.getByRole("button", { name: "Account: Workspace Owner" })).toBeVisible();
  const workspaces = (await (await page.request.get("/api/v4/workspaces")).json() as { items: { id: string }[] }).items;
  const workspace = workspaces[0]?.id ?? "";
  const invite = await page.request.post(`/api/v4/workspaces/${workspace}/invites`, { headers: { Origin: base }, data: { email: `nora-${run}@example.test`, role: "admin" } });
  expect(invite.status()).toBe(201);
  const { token } = await invite.json() as { token: string };

  const admin = await (await browser.newContext({ baseURL: base, viewport: { width: 1280, height: 900 } })).newPage();
  const redeemed = await admin.request.post(`/api/v4/workspaces/${workspace}/invites/redeem`, {
    headers: { Origin: base }, data: { token, displayName: `Nora ${run}`, password: "v20 admin fixture password only" },
  });
  expect(redeemed.status()).toBe(201);
  const { id } = await (await admin.request.get("/api/v4/me")).json() as { id: string };
  execFileSync("docker", ["exec", "-i", `${requiredEnv("COMPOSE_PROJECT_NAME")}-db-1`, "psql", "-U", "schoty_owner", "-d", "schoty", "-v", "ON_ERROR_STOP=1",
    "-c", `INSERT INTO upgrade_notices (user_id, key) VALUES ('${id}', 'workspaces-2.0')`]);

  await admin.goto(`/?workspace=${workspace}`);
  const banner = admin.getByRole("region", { name: "Schoty 2.0" });
  await expect(banner).toBeVisible();
  await expect(banner).toContainText("Organizations are now workspaces.");
  await expect(banner.getByRole("link", { name: "Settings → Projects" })).toBeVisible();
  await expect(banner.getByRole("link", { name: "Schoty 2.0 release notes" })).toBeVisible();
  for (const colorScheme of ["light", "dark"] as const) {
    await admin.emulateMedia({ colorScheme });
    const result = await new AxeBuilder({ page: admin }).withTags(wcag).analyze();
    expect(result.violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(" ")).join(", ")}`), colorScheme).toEqual([]);
  }

  await banner.getByRole("button", { name: "Dismiss" }).click();
  await expect(banner).toBeHidden();
  await admin.reload();
  await expect(admin.getByRole("heading", { level: 1 })).toBeVisible();
  await expect(admin.getByRole("region", { name: "Schoty 2.0" })).toHaveCount(0);
  expect((await (await admin.request.get("/api/v4/me/notices")).json() as { items: unknown[] }).items).toEqual([]);
  // Other people never had the notice.
  await expect(page.getByRole("region", { name: "Schoty 2.0" })).toHaveCount(0);
});

test("V20-3: a new workspace creates a project with no other setup, and its creator manages it", async ({ page, browser }) => {
  await page.goto("/login");
  await login(page);
  await expect(page.getByRole("button", { name: "Account: Workspace Owner" })).toBeVisible();
  const workspaces = (await (await page.request.get("/api/v4/workspaces")).json() as { items: { id: string }[] }).items;
  const invite = await page.request.post(`/api/v4/workspaces/${workspaces[0]?.id ?? ""}/invites`, { headers: { Origin: base }, data: { email: `wren-${run}@example.test`, role: "member" } });
  expect(invite.status()).toBe(201);
  const { token } = await invite.json() as { token: string };
  const person = await (await browser.newContext({ baseURL: base, viewport: { width: 1280, height: 900 } })).newPage();
  expect((await person.request.post(`/api/v4/workspaces/${workspaces[0]?.id ?? ""}/invites/redeem`, {
    headers: { Origin: base }, data: { token, displayName: `Wren ${run}`, password: "v20 member fixture password only" },
  })).status()).toBe(201);

  // A workspace of their own, then straight to Settings → Projects: no team to make first.
  const created = await person.request.post("/api/v4/workspaces", { headers: { Origin: base }, data: { slug: `wren-${run}`, name: `Wren ${run}` } });
  expect(created.status()).toBe(201);
  const { id: workspace } = await created.json() as { id: string };
  await person.goto(`/?workspace=${workspace}&settings=projects`);
  const form = person.locator("form", { has: person.getByRole("button", { name: "Create project" }) });
  await expect(form.getByLabel("New project name")).toBeVisible();
  await expect(form.getByLabel("Visibility")).toHaveValue("private");
  await expect(form.getByLabel(/team/iu)).toHaveCount(0);
  await expect(person.getByRole("link", { name: "Teams" })).toHaveCount(0);
  for (const colorScheme of ["light", "dark"] as const) {
    await person.emulateMedia({ colorScheme });
    const result = await new AxeBuilder({ page: person }).withTags(wcag).analyze();
    expect(result.violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(" ")).join(", ")}`), colorScheme).toEqual([]);
  }
  await form.getByLabel("New project name").fill("Garden");
  await form.getByLabel("Key").fill("GDN");
  await form.getByLabel("Visibility").selectOption("workspace");
  await form.getByRole("button", { name: "Create project" }).click();
  await expect(person.getByRole("heading", { name: "GDN Garden" })).toBeVisible();
  // The creator manages it: the project's own settings open for them.
  const settings = person.locator("section[aria-labelledby=project-settings]");
  await expect(settings.getByLabel("Visibility")).toHaveValue("workspace");

  const projects = (await (await person.request.get(`/api/v4/workspaces/${workspace}/projects`)).json() as
    { items: { id: string; key: string; visibility: string; capabilities: { administer: boolean } }[] }).items;
  const garden = projects.find((project) => project.key === "GDN");
  expect(garden).toMatchObject({ visibility: "workspace", capabilities: { administer: true } });
  const grants = (await (await person.request.get(`/api/v4/workspaces/${workspace}/projects/${garden?.id ?? ""}/grants`)).json() as
    { items: { userId: string; role: string }[] }).items;
  const { id: me } = await (await person.request.get("/api/v4/me")).json() as { id: string };
  expect(grants).toEqual([expect.objectContaining({ userId: me, role: "manager" })]);
});

async function call<T>(page: Page, method: "GET" | "POST" | "PUT", path: string, body?: object, headers: Record<string, string> = {}, status = 200): Promise<T> {
  const response = await page.request.fetch(`/api/v4${path}`, { method, headers: { Origin: base, ...headers }, ...(body && { data: body }) });
  expect(response.status(), `${method} ${path}: ${await response.text()}`).toBe(status);
  return await response.json() as T;
}
const once = () => ({ "Idempotency-Key": crypto.randomUUID() });
const tagOf = async (page: Page, path: string) => (await page.request.get(`/api/v4${path}`)).headers().etag ?? "";
async function axe(page: Page, what: string) {
  for (const colorScheme of ["light", "dark"] as const) {
    await page.emulateMedia({ colorScheme });
    const result = await new AxeBuilder({ page }).withTags(wcag).analyze();
    expect(result.violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(" ")).join(", ")}`), `${what}, ${colorScheme}`).toEqual([]);
  }
  await page.emulateMedia({ colorScheme: "light" });
}

test("V20-4: Board first, backlog reorder and Move to board, epics with progress, axe on the new pages", async ({ page }) => {
  await page.goto("/login");
  await login(page);
  await expect(page.getByRole("button", { name: "Account: Workspace Owner" })).toBeVisible();
  const workspaces = (await call<{ items: { id: string; slug: string }[] }>(page, "GET", "/workspaces")).items;
  const workspace = workspaces.find((item) => item.slug === "workspace")?.id ?? workspaces[0]?.id ?? "";
  type Issue = { id: string; key: string; version: number };
  const newProject = async (name: string, key: string) => (await call<{ id: string }>(page, "POST", `/workspaces/${workspace}/projects`,
    { slug: `${key.toLowerCase()}-${run}`, key, name, visibility: "private" }, {}, 201)).id;
  const project = await newProject(`Views ${run}`, `W${run.toUpperCase()}`);
  const issue = (projectId: string, title: string, extra: object = {}) =>
    call<Issue>(page, "POST", `/workspaces/${workspace}/issues`, { projectId, title, ...extra }, once(), 201);
  const [a, b, c] = [await issue(project, `Alpha ${run}`), await issue(project, `Bravo ${run}`), await issue(project, `Charlie ${run}`)];
  const epic = await issue(project, `Launch ${run}`, { type: "epic" });
  const open = await issue(project, `Open child ${run}`, { type: "task", parentId: epic.id });
  let done = await issue(project, `Done child ${run}`, { type: "task", parentId: epic.id });
  for (const transitionId of ["00000000-0000-4000-8000-000000000001", "00000000-0000-4000-8000-000000000002", "00000000-0000-4000-8000-000000000003"]) {
    done = await call<Issue>(page, "POST", `/workspaces/${workspace}/issues/${done.id}/transition`, { transitionId }, { "If-Match": `"${String(done.version)}"`, ...once() });
  }

  // Board is the first tab and the page a project opens on.
  await page.goto(`/?workspace=${workspace}&project=${project}`);
  await expectSwitcher(page, "Board");
  const tab = (label: string) => label === "Epics"
    ? page.getByRole("complementary", { name: "Workspace navigation" }).getByRole("link", { name: `Epics of Views ${run}`, exact: true })
    : page.getByRole("navigation", { name: "Project pages" }).getByRole("link", { name: label, exact: true });
  // ADR 0084: the tab names the board's region; no heading repeats it.
  await expect(page.getByRole("region", { name: "Board", exact: true })).toBeVisible();
  await expect(page.getByRole("heading", { name: "Board", exact: true })).toHaveCount(0);
  const toDo = page.getByRole("region", { name: /^To do/u });
  await expect(toDo).toBeVisible();
  await expect(page.getByRole("region", { name: /^Done/u })).toContainText(done.key);
  await axe(page, "board");

  // The backlog (Issues in Backlog mode, ADR 0084): drag Charlie to the top, then Alt+ArrowUp moves Bravo above Alpha.
  await tab("Issues").click();
  await page.getByRole("radio", { name: "Backlog" }).check();
  const rows = page.getByRole("region", { name: "Backlog", exact: true }).getByRole("listitem");
  const row = (item: Issue) => rows.filter({ hasText: item.key });
  await expect(rows.first()).toContainText(a.key);
  // Dropped on the upper half of a row it lands before it, on the lower half after it.
  await row(c).dragTo(row(a), { targetPosition: { x: 200, y: 6 } });
  await expect(rows.nth(0)).toContainText(c.key);
  await expect(rows.nth(1)).toContainText(a.key);
  await row(b).getByRole("link").focus();
  await page.keyboard.press("Alt+ArrowUp");
  await expect(rows.nth(1)).toContainText(b.key);
  await expect(rows.nth(2)).toContainText(a.key);
  const ranked = await call<{ items: Issue[] }>(page, "GET", `/workspaces/${workspace}/projects/${project}/backlog`);
  expect(ranked.items.slice(0, 3).map((item) => item.key)).toEqual([c.key, b.key, a.key]);
  await axe(page, "backlog");

  // Move to board plans Alpha through the workflow's Plan transition into To do.
  await row(a).getByRole("button", { name: `Move to board ${a.key}` }).click();
  await expect(row(a)).toHaveCount(0);
  await expect(page.getByRole("status").filter({ hasText: `Moved ${a.key} to the board.` })).toBeAttached();
  expect((await call<{ status: string }>(page, "GET", `/workspaces/${workspace}/issues/${a.id}`)).status).toBe("todo");
  await tab("Board").click();
  await expect(toDo).toContainText(a.key);

  // The Epic chip keeps the epic's issues on the board.
  await page.getByRole("button", { name: "Filter", exact: true }).click();
  await page.getByRole("dialog", { name: "Add a filter" }).getByRole("button", { name: "Epic", exact: true }).click();
  const picker = page.getByRole("dialog", { name: "Filter by Epic" });
  await picker.getByRole("combobox", { name: "Epic" }).fill(epic.key);
  await picker.getByRole("option", { name: `${epic.key} Launch ${run}` }).click();
  expect(new URL(page.url()).searchParams.get("epic")).toBe(epic.id);
  await page.keyboard.press("Escape");
  if (await picker.isVisible()) await page.keyboard.press("Escape");
  await expect(page.getByRole("region", { name: /^Done/u })).toContainText(done.key);
  await expect(toDo).not.toContainText(a.key);

  // Epics: progress counts the epic's children, and the epic page lists the same children.
  await tab("Epics").click();
  const entry = page.getByRole("listitem").filter({ hasText: epic.key });
  // ADR 0091: rows with a "done/total" progress pill.
  await expect(entry.locator(".epic-progress")).toHaveText("1/2");
  await axe(page, "epics");
  await entry.getByRole("link").click();
  const page2 = page.getByRole("region", { name: new RegExp(epic.key, "u") });
  await expect(page2.locator(".epic-head .epic-progress")).toHaveText("1/2");
  await page2.getByRole("button", { name: "Done 1" }).click();
  await expect(page2.getByRole("region", { name: /^Done/u })).toContainText(done.key);
  await expect(page2.getByRole("region", { name: /^Backlog/u })).toContainText(open.key);
  await expect(page2.locator("li[data-issue]")).toHaveCount(2);
  await axe(page, "epic page");

  // A workflow with no transition from the backlog to its To do status: the move is refused and explained.
  const strict = await newProject(`Strict ${run}`, `X${run.toUpperCase()}`);
  const status = (id: string, category: string) => ({ id, name: id, category, color: "#456789" });
  const flow = await call<{ id: string }>(page, "POST", `/workspaces/${workspace}/workflows`, { name: `Strict ${run}`, definition: {
    initialStatus: "idea", statuses: [status("idea", "backlog"), status("ready", "todo"), status("shipped", "done")],
    transitions: [{ id: crypto.randomUUID(), name: "Ship", from: "ready", to: "shipped" }],
  } }, once(), 201);
  const flowPath = `/workspaces/${workspace}/workflows/${flow.id}`;
  const { previewToken } = await call<{ previewToken: string }>(page, "POST", `${flowPath}/preview`, { mappings: [] }, { "If-Match": "\"1\"" });
  await call(page, "POST", `${flowPath}/publish`, { mappings: [], previewToken }, { "If-Match": "\"1\"", ...once() });
  // Workflows allow any status to any status by default (ADR 0093); this one keeps only its defined transitions.
  await call(page, "PUT", `${flowPath}/settings`, { openTransitions: false }, { "If-Match": await tagOf(page, flowPath) });
  await call(page, "PUT", `/workspaces/${workspace}/projects/${strict}/issue-types/task/workflow`, { workflowId: flow.id, version: 1 },
    { "If-Match": await tagOf(page, `/workspaces/${workspace}/projects/${strict}`) });
  const idea = await issue(strict, `Idea ${run}`);
  await page.goto(`/?workspace=${workspace}&project=${strict}&tab=backlog`);
  await row(idea).getByRole("button", { name: `Move to board ${idea.key}` }).click();
  await expect(page.getByRole("alert")).toHaveText(`${idea.key} can’t move to the board: its workflow has no transition from its status to the board’s first To do column.`);
  await expect(row(idea)).toBeVisible();
  expect((await call<{ status: string }>(page, "GET", `/workspaces/${workspace}/issues/${idea.id}`)).status).toBe("idea");
});
