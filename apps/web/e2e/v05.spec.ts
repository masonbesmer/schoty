import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Page } from "@playwright/test";
import { base, login } from "./helpers.ts";

// v0.5 journeys (docs/17-v0.5.md, V5-4). Runs after the v0.4 journeys.
test.describe.configure({ mode: "serial" });

const wcag = ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"];
type Issue = { id: string; key: string; version: number; startDate?: string; dueDate?: string; status: string };

/** Local calendar date `offset` days from today, as the browser computes it. */
function day(offset: number) {
  const d = new Date();
  d.setDate(d.getDate() + offset);
  return `${String(d.getFullYear())}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

async function signIn(page: Page) {
  await page.goto("/login");
  await login(page);
  await expect(page.getByRole("link", { name: "Workspace Owner" })).toBeVisible();
  const orgs = await (await page.request.get("/api/v1/orgs")).json() as { items: { id: string }[] };
  for (const org of orgs.items) {
    const projects = await (await page.request.get(`/api/v1/orgs/${org.id}/projects`)).json() as { items: { id: string; key: string }[] };
    const project = projects.items.find((item) => item.key === "START");
    if (project) return { org: org.id, project: project.id };
  }
  throw new Error("starter organization not found");
}

async function api<T>(page: Page, method: "POST" | "PUT" | "PATCH", path: string, body: object, headers: Record<string, string> = {}, status = 200): Promise<T> {
  const response = await page.request.fetch(`/api/v1${path}`, { method, headers: { Origin: base, ...headers }, data: body });
  expect(response.status(), `${method} ${path}`).toBe(status);
  return await response.json() as T;
}
const get = async <T>(page: Page, path: string) => await (await page.request.get(`/api/v1${path}`)).json() as T;

async function createIssue(page: Page, org: string, project: string, title: string, dates: { startDate?: string; dueDate?: string }) {
  return api<Issue>(page, "POST", `/orgs/${org}/issues`, { projectId: project, title, ...dates }, { "Idempotency-Key": crypto.randomUUID() }, 201);
}

async function createView(page: Page, org: string, project: string, name: string, scope: "personal" | "organization") {
  return api<{ id: string }>(page, "POST", `/orgs/${org}/views`, { name, scope, query: { filter: { kind: "project", id: project } } },
    { "Idempotency-Key": crypto.randomUUID() }, 201);
}

async function blocks(page: Page, org: string, from: Issue, to: Issue) {
  const current = await get<Issue>(page, `/orgs/${org}/issues/${from.id}`);
  await api(page, "POST", `/orgs/${org}/issues/${from.id}/relations`, { kind: "blocks", issueId: to.id },
    { "If-Match": `"${String(current.version)}"`, "Idempotency-Key": crypto.randomUUID() }, 201);
}

/** Walks the issue's workflow until it reaches a done or canceled status. */
async function close(page: Page, org: string, issue: Issue) {
  for (let attempt = 0; attempt < 6; attempt++) {
    const current = await get<Issue>(page, `/orgs/${org}/issues/${issue.id}`);
    const page_ = await get<{ items: { id: string; to: string }[]; statuses: { id: string; category: string }[] }>(page, `/orgs/${org}/issues/${issue.id}/transitions`);
    const closedStatus = (status: string) => ["done", "canceled"].includes(page_.statuses.find((s) => s.id === status)?.category ?? "");
    if (closedStatus(current.status)) return;
    const next = page_.items.find((t) => closedStatus(t.to)) ?? page_.items[0];
    if (!next) break;
    await api(page, "POST", `/orgs/${org}/issues/${issue.id}/transition`, { transitionId: next.id },
      { "If-Match": `"${String(current.version)}"`, "Idempotency-Key": crypto.randomUUID() });
  }
  const final = await get<Issue>(page, `/orgs/${org}/issues/${issue.id}`);
  throw new Error(`could not close ${issue.key} (status ${final.status})`);
}

// One sign-in for the file: the login rate limit is shared with later specs.
let page: Page;
let org = "";
let project = "";
test.beforeAll(async ({ browser }) => {
  page = await (await browser.newContext({ baseURL: base })).newPage();
  ({ org, project } = await signIn(page));
});
test.afterAll(async () => { await page.context().close(); });

async function noViolations(page: Page, include = "#main-content") {
  const result = await new AxeBuilder({ page }).include(include).withTags(wcag).analyze();
  expect(result.violations, JSON.stringify(result.violations, null, 1)).toEqual([]);
}

test("calendar shows dated issues, moves one by drag and by date fields (V5-4, D01)", async () => {
  const view = await createView(page, org, project, "Calendar view", "personal");
  const issue = await createIssue(page, org, project, "Calendar: plan launch", { startDate: day(0), dueDate: day(0) });

  await page.goto(`/?org=${org}&view=${view.id}`);
  await page.getByRole("navigation", { name: "Show view as" }).getByRole("link", { name: "Calendar" }).click();
  const calendar = page.getByRole("table", { name: "Calendar view · Calendar" });
  const today = calendar.locator(`td:has([data-day="${day(0)}"])`);
  await expect(today.getByRole("link", { name: `${issue.key} Calendar: plan launch` })).toBeVisible();
  await noViolations(page);

  // Keyboard: arrows move between days and focus follows.
  const todayButton = calendar.locator(`[data-day="${day(0)}"]`);
  await todayButton.focus();
  await page.keyboard.press("ArrowRight");
  await expect(calendar.locator(`[data-day="${day(1)}"]`)).toBeFocused();
  await page.keyboard.press("ArrowLeft");
  await expect(todayButton).toBeFocused();
  await expect(todayButton).toHaveAttribute("aria-pressed", "true");

  // Drag the chip to a neighbouring day in the visible grid.
  const offset = await calendar.locator(`[data-day="${day(-1)}"]`).count() > 0 ? -1 : 1;
  await today.locator("li.chip", { hasText: issue.key }).dragTo(calendar.locator(`td:has([data-day="${day(offset)}"])`));
  await expect.poll(async () => (await get<Issue>(page, `/orgs/${org}/issues/${issue.id}`)).dueDate).toBe(day(offset));
  await expect(calendar.locator(`td:has([data-day="${day(offset)}"])`).getByRole("link", { name: new RegExp(issue.key, "u") })).toBeVisible();

  // Keyboard alternative: choose the day, then change dates in fields.
  await calendar.locator(`[data-day="${day(offset)}"]`).click();
  await page.getByRole("button", { name: `Change dates for ${issue.key}` }).click();
  const dialog = page.getByRole("dialog", { name: `Dates for ${issue.key}` });
  await dialog.getByLabel("Start date").fill(day(offset));
  await dialog.getByLabel("Due date").fill(day(offset + 2));
  await dialog.getByRole("button", { name: "Preview changes" }).click();
  await expect.poll(async () => (await get<Issue>(page, `/orgs/${org}/issues/${issue.id}`)).dueDate).toBe(day(offset + 2));
});

test("timeline drag previews a successor change and a locked conflict, survives a stale plan, applies (V5-4, D02)", async () => {
  const view = await createView(page, org, project, "Timeline view", "personal");
  // Offsets from this week's Monday keep every date inside the week the timeline opens on.
  const monday = -((new Date().getDay() + 6) % 7);
  const d = (offset: number) => day(monday + offset);
  const a = await createIssue(page, org, project, "Timeline: design", { startDate: d(0), dueDate: d(2) });
  const b = await createIssue(page, org, project, "Timeline: build", { startDate: d(3), dueDate: d(5) });
  const c = await createIssue(page, org, project, "Timeline: shipped already", { startDate: d(1), dueDate: d(1) });
  await close(page, org, c);
  await blocks(page, org, a, b);
  await blocks(page, org, a, c);

  await page.goto(`/?org=${org}&view=${view.id}&as=timeline`);
  await page.getByRole("combobox", { name: "Zoom" }).selectOption("week");
  const bar = page.locator(`.bar[data-issue="${a.key}"]`);
  await expect(bar).toBeVisible();
  await expect(page.locator(".timeline-links path")).not.toHaveCount(0);
  await noViolations(page);

  // Drag A's due edge one day later (96 px per day at week zoom): B must start after it, C is done.
  const box = await bar.locator('[data-edge="due"]').boundingBox();
  if (!box) throw new Error("no bar");
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width / 2 + 96, box.y + box.height / 2, { steps: 6 });
  await page.mouse.up();
  const dialog = page.getByRole("dialog", { name: `Reschedule ${a.key}` });
  const changes = dialog.getByRole("table", { name: "Changes" });
  await expect(changes.getByRole("row", { name: new RegExp(a.key, "u") })).toContainText(`${d(0)} → ${d(3)}`);
  await expect(changes.getByRole("row", { name: new RegExp(b.key, "u") })).toContainText(`${d(3)} → ${d(5)}${d(4)} → ${d(6)}`);
  await expect(dialog.getByRole("table", { name: "Not moved" }).getByRole("row", { name: new RegExp(c.key, "u") })).toContainText("Done or canceled");
  await noViolations(page, "dialog");

  // Someone edits B after the preview: applying is refused and a fresh preview is offered.
  const current = await get<Issue>(page, `/orgs/${org}/issues/${b.id}`);
  await api(page, "PATCH", `/orgs/${org}/issues/${b.id}`, { title: "Timeline: build it" }, { "If-Match": `"${String(current.version)}"` });
  await dialog.getByRole("button", { name: "Apply 2 changes" }).click();
  await expect(dialog.getByRole("alert")).toContainText("changed after the preview, so nothing was applied");
  expect((await get<Issue>(page, `/orgs/${org}/issues/${a.id}`)).dueDate).toBe(d(2));
  await dialog.getByRole("button", { name: "Preview again" }).click();
  await dialog.getByRole("button", { name: "Apply 2 changes" }).click();
  await expect(dialog).toHaveCount(0);

  const [na, nb, nc] = await Promise.all([a, b, c].map((i) => get<Issue>(page, `/orgs/${org}/issues/${i.id}`)));
  expect([na?.startDate, na?.dueDate]).toEqual([d(0), d(3)]);
  expect([nb?.startDate, nb?.dueDate]).toEqual([d(4), d(6)]);
  expect([nc?.startDate, nc?.dueDate]).toEqual([d(1), d(1)]);

  // Keyboard path on the timeline: the Dates dialog.
  await page.getByRole("button", { name: `Dates for ${b.key}` }).click();
  const dates = page.getByRole("dialog", { name: `Dates for ${b.key}` });
  await dates.getByLabel("Due date").fill(d(7));
  await dates.getByRole("button", { name: "Preview changes" }).click();
  await expect.poll(async () => (await get<Issue>(page, `/orgs/${org}/issues/${b.id}`)).dueDate).toBe(d(7));
});

test("dashboard built with the keyboard; a hidden view's widget is forbidden for others (V5-4, D03)", async ({ browser }) => {
  const hidden = await createView(page, org, project, "Owner private plans", "personal");
  const shared = await createView(page, org, project, "Everyone’s work", "organization");

  await page.goto(`/?org=${org}&page=dashboards`);
  await page.getByLabel("Dashboard name").focus();
  await page.keyboard.type("Team overview");
  await page.getByRole("combobox", { name: "Visible to" }).selectOption("organization");
  await page.getByRole("button", { name: "Create dashboard" }).focus();
  await page.keyboard.press("Enter");
  await expect(page.getByRole("heading", { name: "Team overview" })).toBeVisible();
  const dashboardId = new URL(page.url()).searchParams.get("item") ?? "";

  const press = async (name: string) => { await page.getByRole("button", { name, exact: true }).focus(); await page.keyboard.press("Enter"); };
  await press("Edit dashboard");
  await page.getByRole("combobox", { name: "New widget" }).selectOption("view_list");
  await press("Add widget");
  const first = page.getByRole("group", { name: "Widget 1: Issue list" });
  await first.getByRole("combobox", { name: "Saved view" }).selectOption({ label: "Owner private plans" });
  await page.getByRole("combobox", { name: "New widget" }).selectOption("view_count");
  await press("Add widget");
  await expect(page.getByRole("status").filter({ hasText: "Added widget 2" })).toContainText("column 7, row 1");
  const second = page.getByRole("group", { name: "Widget 2: Issue count" });
  await second.getByRole("combobox", { name: "Saved view" }).selectOption({ label: "Everyone’s work" });
  await second.getByRole("combobox", { name: "Group by" }).selectOption("priority");
  await press("Move widget 2 right");
  await press("Make widget 2 wider");
  await expect(second).toContainText("column 8, row 1, 4 wide, 2 tall");
  await expect(page.getByRole("button", { name: "Move widget 1 up", exact: true })).toBeDisabled();
  await press("Move widget 1 down");
  await noViolations(page);
  await press("Save dashboard");
  await expect(page.getByRole("button", { name: "Edit dashboard" })).toBeVisible();

  const saved = await get<{ widgets: { kind: string; viewId?: string; x: number; y: number; w: number; h: number }[] }>(page, `/orgs/${org}/dashboards/${dashboardId}`);
  expect(saved.widgets).toEqual([
    expect.objectContaining({ kind: "view_list", viewId: hidden.id, x: 0, y: 1, w: 6, h: 4 }),
    expect.objectContaining({ kind: "view_count", viewId: shared.id, x: 7, y: 0, w: 4, h: 2 }),
  ]);
  await expect(page.getByRole("region", { name: "Issue list · Owner private plans" })).toContainText("issues");
  await expect(page.getByRole("region", { name: "Issue count · Everyone’s work" })).toContainText("issues");
  await noViolations(page);

  const invite = await api<{ token: string }>(page, "POST", `/orgs/${org}/invites`, { email: "dashboards@example.test", role: "member" }, {}, 201);
  const context = await browser.newContext({ baseURL: base });
  const member = await context.newPage();
  try {
    expect((await member.request.post(`/api/v1/orgs/${org}/invites/redeem`, {
      headers: { Origin: base }, data: { token: invite.token, displayName: "Dashboard Reader", password: "dashboard fixture password only" },
    })).status()).toBe(201);
    await member.goto(`/?org=${org}&page=dashboards&item=${dashboardId}`);
    await expect(member.getByRole("heading", { name: "Team overview" })).toBeVisible();
    await expect(member.getByRole("region", { name: "Issue list" })).toContainText("You don’t have access to this widget’s view.");
    await expect(member.getByRole("region", { name: "Issue count · Everyone’s work" })).toContainText("issues");
    await expect(member.getByRole("button", { name: "Edit dashboard" })).toHaveCount(0);
    await noViolations(member);
  } finally {
    await context.close();
  }
});

test("board background applied from view settings; push column only when configured (V5-4, D03, D04)", async () => {
  const view = await createView(page, org, project, "Colorful board", "personal");
  await page.goto(`/?org=${org}&view=${view.id}`);
  await page.getByRole("button", { name: "Add status columns" }).click();
  await expect(page.locator(".board")).toBeVisible();
  await page.getByRole("button", { name: "View settings" }).click();
  const dialog = page.getByRole("dialog", { name: "View settings" });
  await dialog.getByRole("combobox", { name: "Board background" }).selectOption("lagoon");
  await dialog.getByRole("button", { name: "Save view" }).click();
  await expect(dialog).toHaveCount(0);
  await expect(page.locator(".board")).toHaveAttribute("data-background", "lagoon");
  expect(await page.locator(".board").evaluate((element) => getComputedStyle(element).backgroundImage)).toContain("linear-gradient");
  expect((await get<{ display: { background?: string } }>(page, `/orgs/${org}/views/${view.id}`)).display.background).toBe("lagoon");

  await page.goto(`/?org=${org}&settings=notifications`);
  const table = page.getByRole("table");
  await expect(table.getByRole("checkbox", { name: "Assigned by email" })).toBeVisible();
  await expect(table.getByRole("columnheader", { name: "Push" })).toHaveCount(0);
  await page.route("**/notification-preferences", async (route) => {
    const response = await route.fetch();
    await route.fulfill({ response, json: { ...await response.json() as object, pushAvailable: true } });
  });
  await page.reload();
  await expect(table.getByRole("columnheader", { name: "Push" })).toBeVisible();
  await expect(table.getByRole("checkbox", { name: "Assigned by push" })).toBeVisible();
  await expect(page.getByText("A kind is pushed only while “In Schoty” is also on")).toBeVisible();
  await noViolations(page, ".settings");
});
