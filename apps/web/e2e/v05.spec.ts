import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Page } from "@playwright/test";
import { addDays, addMonths, weekStart } from "../src/dates.ts";
import { base, login, viewAction } from "./helpers.ts";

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

/** A calendar date as the app writes it: "Dec 7", with the year when it is not this one. */
const shown = (date: string) => new Date(`${date}T00:00:00Z`).toLocaleDateString(undefined, { month: "short", day: "numeric", timeZone: "UTC",
  ...(date.slice(0, 4) !== day(0).slice(0, 4) && { year: "numeric" }) });

async function signIn(page: Page) {
  await page.goto("/login");
  await login(page);
  await expect(page.getByRole("button", { name: "Account: Workspace Owner" })).toBeVisible();
  const workspaces = await (await page.request.get("/api/v4/workspaces")).json() as { items: { id: string }[] };
  for (const workspace of workspaces.items) {
    const projects = await (await page.request.get(`/api/v4/workspaces/${workspace.id}/projects`)).json() as { items: { id: string; key: string }[] };
    const project = projects.items.find((item) => item.key === "START");
    if (project) return { workspace: workspace.id, project: project.id };
  }
  throw new Error("starter workspace not found");
}

async function api<T>(page: Page, method: "POST" | "PUT" | "PATCH", path: string, body: object, headers: Record<string, string> = {}, status = 200): Promise<T> {
  const response = await page.request.fetch(`/api/v4${path}`, { method, headers: { Origin: base, ...headers }, data: body });
  expect(response.status(), `${method} ${path}`).toBe(status);
  return await response.json() as T;
}
const get = async <T>(page: Page, path: string) => await (await page.request.get(`/api/v4${path}`)).json() as T;

async function createIssue(page: Page, workspace: string, project: string, title: string, dates: { startDate?: string; dueDate?: string }) {
  return api<Issue>(page, "POST", `/workspaces/${workspace}/issues`, { projectId: project, title, ...dates }, { "Idempotency-Key": crypto.randomUUID() }, 201);
}

async function createView(page: Page, workspace: string, project: string, name: string, scope: "personal" | "workspace") {
  return api<{ id: string }>(page, "POST", `/workspaces/${workspace}/views`, { name, scope, query: { filter: { kind: "project", id: project } } },
    { "Idempotency-Key": crypto.randomUUID() }, 201);
}

async function blocks(page: Page, workspace: string, from: Issue, to: Issue) {
  const current = await get<Issue>(page, `/workspaces/${workspace}/issues/${from.id}`);
  await api(page, "POST", `/workspaces/${workspace}/issues/${from.id}/relations`, { kind: "blocks", issueId: to.id },
    { "If-Match": `"${String(current.version)}"`, "Idempotency-Key": crypto.randomUUID() }, 201);
}

/** Walks the issue's workflow until it reaches a done or canceled status. */
async function close(page: Page, workspace: string, issue: Issue) {
  for (let attempt = 0; attempt < 6; attempt++) {
    const current = await get<Issue>(page, `/workspaces/${workspace}/issues/${issue.id}`);
    const page_ = await get<{ items: { id: string; to: string }[]; statuses: { id: string; category: string }[] }>(page, `/workspaces/${workspace}/issues/${issue.id}/transitions`);
    const closedStatus = (status: string) => ["done", "canceled"].includes(page_.statuses.find((s) => s.id === status)?.category ?? "");
    if (closedStatus(current.status)) return;
    const next = page_.items.find((t) => closedStatus(t.to)) ?? page_.items[0];
    if (!next) break;
    await api(page, "POST", `/workspaces/${workspace}/issues/${issue.id}/transition`, { transitionId: next.id },
      { "If-Match": `"${String(current.version)}"`, "Idempotency-Key": crypto.randomUUID() });
  }
  const final = await get<Issue>(page, `/workspaces/${workspace}/issues/${issue.id}`);
  throw new Error(`could not close ${issue.key} (status ${final.status})`);
}

// One sign-in for the file: the login rate limit is shared with later specs.
let page: Page;
let workspace = "";
let project = "";
test.beforeAll(async ({ browser }) => {
  page = await (await browser.newContext({ baseURL: base })).newPage();
  ({ workspace, project } = await signIn(page));
});
test.afterAll(async () => { await page.context().close(); });

async function noViolations(page: Page, include = "#main-content") {
  const result = await new AxeBuilder({ page }).include(include).withTags(wcag).analyze();
  expect(result.violations, JSON.stringify(result.violations, null, 1)).toEqual([]);
}

test("calendar shows dated issues, moves one by drag and by date fields (V5-4, D01)", async () => {
  const view = await createView(page, workspace, project, "Calendar view", "personal");
  const issue = await createIssue(page, workspace, project, "Calendar: plan launch", { startDate: day(0), dueDate: day(1) });
  const url = `/?workspace=${workspace}&view=${view.id}&as=calendar`;

  await page.goto(`/?workspace=${workspace}&view=${view.id}`);
  await page.getByRole("navigation", { name: "Show view as" }).getByRole("link", { name: "Calendar" }).click();
  const calendar = page.getByRole("table", { name: "Calendar view · Calendar" });
  const cell = (date: string) => calendar.locator(`td:has([data-day="${date}"])`);
  const dayButton = (date: string) => calendar.locator(`[data-day="${date}"]`);
  const chip = cell(day(0)).getByRole("link", { name: `${issue.key} Calendar: plan launch` });
  await expect(chip).toBeVisible();
  await noViolations(page);

  // Keyboard: arrows, Home/End and Page Up/Down move between days and focus follows.
  await dayButton(day(0)).focus();
  await page.keyboard.press("ArrowRight");
  await expect(dayButton(day(1))).toBeFocused();
  await page.keyboard.press("ArrowLeft");
  await page.keyboard.press("ArrowDown");
  await expect(dayButton(day(7))).toBeFocused();
  await page.keyboard.press("ArrowUp");
  await expect(dayButton(day(0))).toBeFocused();
  await expect(dayButton(day(0))).toHaveAttribute("aria-pressed", "true");
  const monday = weekStart(day(0));
  await page.keyboard.press("Home");
  await expect(dayButton(monday)).toBeFocused();
  await page.keyboard.press("End");
  await expect(dayButton(addDays(monday, 6))).toBeFocused();
  await page.keyboard.press("PageDown");
  await expect(dayButton(addMonths(addDays(monday, 6), 1))).toBeFocused();
  await page.keyboard.press("PageUp");
  await expect(dayButton(addMonths(addMonths(addDays(monday, 6), 1), -1))).toBeFocused();

  // Chips open the issue by click and by Enter.
  await page.goto(url);
  await chip.click();
  await expect(page.getByRole("region", { name: new RegExp(issue.key, "u") })).toBeVisible();
  await page.goto(url);
  await chip.focus();
  await page.keyboard.press("Enter");
  await expect(page.getByRole("region", { name: new RegExp(issue.key, "u") })).toBeVisible();

  // Drag the chip to a neighbouring day in the visible grid; the issue keeps its two-day length.
  await page.goto(url);
  const offset = await dayButton(day(-1)).count() > 0 ? -1 : 1;
  await cell(day(0)).locator("li.day-chip", { hasText: issue.key }).dragTo(cell(day(offset)));
  await expect.poll(async () => {
    const moved = await get<Issue>(page, `/workspaces/${workspace}/issues/${issue.id}`);
    return [moved.startDate, moved.dueDate];
  }).toEqual([day(offset), day(offset + 1)]);
  await expect(cell(day(offset)).getByRole("link", { name: new RegExp(issue.key, "u") })).toBeVisible();

  // Keyboard only: arrow to the day, Tab to "Change dates", Enter, fields, Enter; focus returns to the day.
  await page.goto(url);
  await dayButton(day(0)).focus();
  await page.keyboard.press(offset < 0 ? "ArrowLeft" : "ArrowRight");
  await expect(dayButton(day(offset))).toBeFocused();
  const change = page.getByRole("button", { name: `Change dates for ${issue.key}` });
  for (let tab = 0; tab < 10 && !await change.evaluate((element) => element === document.activeElement); tab++) await page.keyboard.press("Tab");
  await expect(change).toBeFocused();
  await page.keyboard.press("Enter");
  const dialog = page.getByRole("dialog", { name: `Dates for ${issue.key}` });
  await expect(dialog.getByLabel("Start date")).toBeFocused();
  await dialog.getByLabel("Start date").fill(day(offset));
  await dialog.getByLabel("Due date").fill(day(offset + 2));
  await page.keyboard.press("Enter");
  // Preview changes always shows the plan first, even when only this issue moves (A08-8).
  const single = page.getByRole("dialog", { name: `Reschedule ${issue.key}` });
  await expect(single.getByRole("button", { name: "Cancel" })).toBeVisible();
  expect((await get<Issue>(page, `/workspaces/${workspace}/issues/${issue.id}`)).dueDate).toBe(day(offset + 1));
  await single.getByRole("button", { name: "Apply 1 change" }).click();
  await expect.poll(async () => (await get<Issue>(page, `/workspaces/${workspace}/issues/${issue.id}`)).dueDate).toBe(day(offset + 2));
  await expect(dayButton(day(offset))).toBeFocused();

  // A move whose successor has to follow opens the preview; a plan used elsewhere is refused with its own text.
  const p = await createIssue(page, workspace, project, "Calendar: write spec", { startDate: day(0), dueDate: day(0) });
  const q = await createIssue(page, workspace, project, "Calendar: review spec", { startDate: day(1), dueDate: day(1) });
  await blocks(page, workspace, p, q);
  await page.goto(url);
  await dayButton(day(0)).click();
  await page.getByRole("button", { name: `Change dates for ${p.key}` }).click();
  const fields = page.getByRole("dialog", { name: `Dates for ${p.key}` });
  await fields.getByLabel("Due date").fill(day(1));
  const preview = page.waitForResponse((response) => response.url().includes(`/issues/${p.id}/reschedule-preview`));
  await fields.getByRole("button", { name: "Preview changes" }).click();
  const token = (await (await preview).json() as { token: string }).token;
  const plan = page.getByRole("dialog", { name: `Reschedule ${p.key}` });
  await expect(plan.getByRole("table", { name: "Changes" }).getByRole("row", { name: new RegExp(q.key, "u") })).toContainText(`${shown(day(1))}${shown(day(2))}`);
  await api(page, "POST", `/workspaces/${workspace}/issues/${p.id}/reschedule`, { token });
  await plan.getByRole("button", { name: "Apply 2 changes" }).click();
  await expect(plan.getByRole("alert")).toContainText("This preview expired or was already used");
  await plan.getByRole("button", { name: "Preview again" }).click();
  await expect(plan.getByText("No issue changes.")).toBeVisible();
  await plan.getByRole("button", { name: "Cancel" }).click();
  const after = await get<Issue>(page, `/workspaces/${workspace}/issues/${q.id}`);
  expect([after.startDate, after.dueDate]).toEqual([day(2), day(2)]);
});

test("timeline drag previews a successor change and a locked conflict, survives a stale plan, applies (V5-4, D02)", async () => {
  const view = await createView(page, workspace, project, "Timeline view", "personal");
  // Offsets from this week's Monday keep every date inside the week the timeline opens on.
  const monday = -((new Date().getDay() + 6) % 7);
  const d = (offset: number) => day(monday + offset);
  const a = await createIssue(page, workspace, project, "Timeline: design", { startDate: d(0), dueDate: d(2) });
  const b = await createIssue(page, workspace, project, "Timeline: build", { startDate: d(3), dueDate: d(5) });
  const c = await createIssue(page, workspace, project, "Timeline: shipped already", { startDate: d(1), dueDate: d(1) });
  await close(page, workspace, c);
  await blocks(page, workspace, a, b);
  await blocks(page, workspace, a, c);

  await page.goto(`/?workspace=${workspace}&view=${view.id}&as=timeline`);
  await page.getByRole("combobox", { name: "Zoom" }).selectOption("week");
  const bar = page.locator(`.bar[data-issue="${a.key}"]`);
  await expect(bar).toBeVisible();
  await expect(page.locator(".timeline-links path")).not.toHaveCount(0);
  await noViolations(page);
  // A closed issue is named as one, not only drawn in another colour (R05-5); with forced colours the bars keep an edge (R09b-1).
  await expect(page.locator(".timeline-row.closed").filter({ hasText: c.key })).toContainText("Done");
  await page.emulateMedia({ forcedColors: "active" });
  await expect(bar).toHaveCSS("border-top-width", "2px");
  await page.emulateMedia({ forcedColors: "none" });

  // Drag A's due edge one day later (a day fills the timeline's width share, read off the axis): B must start after it, C is done.
  const ticks = await page.locator(".timeline-head .tick").evaluateAll((all) => all.slice(0, 2).map((tick) => tick.getBoundingClientRect().left));
  const dayPx = (ticks[1] ?? 0) - (ticks[0] ?? 0);
  expect(dayPx).toBeGreaterThan(0);
  const box = await bar.locator('[data-edge="due"]').boundingBox();
  if (!box) throw new Error("no bar");
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width / 2 + dayPx, box.y + box.height / 2, { steps: 6 });
  // The bar says what a drop would set while it is held (R05-32).
  await expect(bar.locator(".bar-dates")).toHaveText(`${shown(d(0))} → ${shown(d(3))}`);
  await page.mouse.up();
  const dialog = page.getByRole("dialog", { name: `Reschedule ${a.key}` });
  const changes = dialog.getByRole("table", { name: "Changes" });
  await expect(changes.getByRole("row", { name: new RegExp(a.key, "u") })).toContainText(`${shown(d(0))} → ${shown(d(3))}`);
  await expect(changes.getByRole("row", { name: new RegExp(b.key, "u") })).toContainText(`${shown(d(3))} → ${shown(d(5))}${shown(d(4))} → ${shown(d(6))}`);
  await expect(dialog.getByRole("table", { name: "Not moved" }).getByRole("row", { name: new RegExp(c.key, "u") })).toContainText("Done or canceled");
  await noViolations(page, "dialog");

  // Someone edits B after the preview: applying is refused and a fresh preview is offered.
  const current = await get<Issue>(page, `/workspaces/${workspace}/issues/${b.id}`);
  await api(page, "PATCH", `/workspaces/${workspace}/issues/${b.id}`, { title: "Timeline: build it" }, { "If-Match": `"${String(current.version)}"` });
  await dialog.getByRole("button", { name: "Apply 2 changes" }).click();
  await expect(dialog.getByRole("alert")).toContainText("changed after the preview, so nothing was applied");
  expect((await get<Issue>(page, `/workspaces/${workspace}/issues/${a.id}`)).dueDate).toBe(d(2));
  await dialog.getByRole("button", { name: "Preview again" }).click();
  await dialog.getByRole("button", { name: "Apply 2 changes" }).click();
  await expect(dialog).toHaveCount(0);

  const [na, nb, nc] = await Promise.all([a, b, c].map((i) => get<Issue>(page, `/workspaces/${workspace}/issues/${i.id}`)));
  expect([na?.startDate, na?.dueDate]).toEqual([d(0), d(3)]);
  expect([nb?.startDate, nb?.dueDate]).toEqual([d(4), d(6)]);
  expect([nc?.startDate, nc?.dueDate]).toEqual([d(1), d(1)]);

  await expect(page.getByRole("button", { name: `Dates for ${a.key}` })).toBeFocused();

  // Keyboard only on the timeline: the Dates dialog, then focus returns to the row's button.
  const datesB = page.getByRole("button", { name: `Dates for ${b.key}` });
  await datesB.focus();
  await page.keyboard.press("Enter");
  const dates = page.getByRole("dialog", { name: `Dates for ${b.key}` });
  await dates.getByLabel("Due date").fill(d(7));
  await page.keyboard.press("Enter");
  await page.getByRole("dialog", { name: `Reschedule ${b.key}` }).getByRole("button", { name: "Apply 1 change" }).click();
  await expect.poll(async () => (await get<Issue>(page, `/workspaces/${workspace}/issues/${b.id}`)).dueDate).toBe(d(7));
  await expect(datesB).toBeFocused();

  // Submitting unchanged dates says so instead of doing nothing.
  await page.keyboard.press("Enter");
  await page.keyboard.press("Enter");
  await expect(page.getByRole("status").filter({ hasText: "No dates changed." })).toBeVisible();
});

test("dashboard built with the keyboard; a hidden view's widget is forbidden for others (V5-4, D03)", async ({ browser }) => {
  const hidden = await createView(page, workspace, project, "Owner private plans", "personal");
  const shared = await createView(page, workspace, project, "Everyone’s work", "workspace");

  await page.goto(`/?workspace=${workspace}&page=dashboards`);
  await page.getByLabel("Dashboard name").focus();
  await page.keyboard.type("Team overview");
  await page.getByRole("combobox", { name: "Visible to" }).selectOption("workspace");
  await page.getByRole("button", { name: "Create dashboard" }).focus();
  await page.keyboard.press("Enter");
  await expect(page.getByRole("heading", { name: "Team overview" })).toBeVisible();
  const dashboardId = new URL(page.url()).searchParams.get("item") ?? "";

  const press = async (name: string) => { await page.getByRole("button", { name, exact: true }).focus(); await page.keyboard.press("Enter"); };
  await expect(page.getByText("This dashboard has no widgets yet.")).toBeVisible();
  await page.locator("#edit-dashboard").focus(); // The empty state has a button of the same name.
  await page.keyboard.press("Enter");
  await page.getByRole("combobox", { name: "New widget" }).selectOption("view_list");
  await press("Add widget");
  const first = page.getByRole("group", { name: "Widget 1: Issue list" });
  // The saved view is a searchable choice (choice overload), by keyboard too: Enter opens it, typing finds the view, Enter picks it.
  const view = first.getByRole("combobox", { name: "Saved view" });
  await view.focus();
  await page.keyboard.press("Enter");
  await expect(page.getByRole("listbox", { name: "Saved view" })).toBeVisible();
  await page.keyboard.type("Owner private plans");
  await page.keyboard.press("Enter");
  await expect(view).toHaveText("Owner private plans");
  await expect(view).toBeFocused();
  await page.getByRole("combobox", { name: "New widget" }).selectOption("view_count");
  await press("Add widget");
  await expect(page.getByRole("status").filter({ hasText: "Added widget 2" })).toContainText("column 7, row 1");
  const second = page.getByRole("group", { name: "Widget 2: Issue count" });
  await second.getByRole("combobox", { name: "Saved view" }).focus();
  await page.keyboard.press("Enter");
  await expect(page.getByRole("listbox", { name: "Saved view" })).toBeVisible();
  await page.keyboard.type("Everyone’s work");
  await page.keyboard.press("Enter");
  await expect(second.getByRole("combobox", { name: "Saved view" })).toHaveText("Everyone’s work");
  await second.getByRole("combobox", { name: "Group by" }).selectOption("priority");
  await press("Move widget 2 right");
  await press("Make widget 2 wider");
  await expect(second).toContainText("column 8, row 1, 4 wide, 2 tall");
  const up = page.getByRole("button", { name: "Move widget 1 up", exact: true });
  await expect(up).toHaveAttribute("aria-disabled", "true");
  await press("Move widget 1 up");
  await expect(up).toBeFocused();
  await expect(page.getByRole("status").filter({ hasText: "can’t go there" })).toBeVisible();
  await press("Move widget 1 down");
  await noViolations(page);
  await press("Save dashboard");
  await expect(page.getByRole("button", { name: "Edit dashboard" })).toBeVisible();

  const saved = await get<{ widgets: { kind: string; viewId?: string; x: number; y: number; w: number; h: number }[] }>(page, `/workspaces/${workspace}/dashboards/${dashboardId}`);
  expect(saved.widgets).toEqual([
    expect.objectContaining({ kind: "view_list", viewId: hidden.id, x: 0, y: 1, w: 6, h: 4 }),
    expect.objectContaining({ kind: "view_count", viewId: shared.id, x: 7, y: 0, w: 4, h: 2 }),
  ]);
  await expect(page.getByRole("region", { name: "Issue list · Owner private plans" })).toContainText("issues");
  await expect(page.getByRole("region", { name: "Issue count · Everyone’s work" })).toContainText("issues");
  await noViolations(page);

  const invite = await api<{ token: string }>(page, "POST", `/workspaces/${workspace}/invites`, { email: "dashboards@example.test", role: "member" }, {}, 201);
  const context = await browser.newContext({ baseURL: base });
  const member = await context.newPage();
  try {
    expect((await member.request.post(`/api/v4/workspaces/${workspace}/invites/redeem`, {
      headers: { Origin: base }, data: { token: invite.token, displayName: "Dashboard Reader", password: "dashboard fixture password only" },
    })).status()).toBe(201);
    await member.goto(`/?workspace=${workspace}&page=dashboards&item=${dashboardId}`);
    await expect(member.getByRole("heading", { name: "Team overview" })).toBeVisible();
    await expect(member.getByRole("region", { name: "Issue list" })).toContainText("You don’t have access to this widget’s view.");
    await expect(member.getByRole("region", { name: "Issue count · Everyone’s work" })).toContainText("issues");
    await expect(member.getByRole("button", { name: "Edit dashboard" })).toHaveCount(0);
    await noViolations(member);
  } finally {
    await context.close();
  }

  // A widget that cannot be evaluated shows its error while the other one still shows data.
  // Every /data fetch is rewritten (not only the first), so a realtime refetch cannot show
  // unmodified data. Such a refetch can still be in this handler when the assertions pass;
  // a plain unroute continues its route and the later fulfill throws "Route is already
  // handled!", so unrouting waits for handlers in flight.
  await page.route((url) => url.pathname.endsWith(`/dashboards/${dashboardId}/data`), async (route) => {
    const response = await route.fetch();
    const body = await response.json() as { widgets: object[] };
    body.widgets[0] = { kind: "view_list", status: "error", reason: "invalid_filter" };
    await route.fulfill({ response, json: body });
  });
  await page.reload();
  await expect(page.getByRole("region", { name: "Issue list · Owner private plans" })).toContainText("its view’s filter or sort is no longer valid");
  await expect(page.getByRole("region", { name: "Issue count · Everyone’s work" })).toContainText("issues");
  await page.unrouteAll({ behavior: "wait" });

  // Someone else saves while the editor is open: the realtime refetch keeps the draft, Save gets 412.
  type Stored = { version: number; name: string; scope: string; widgets: object[] };
  await page.reload();
  await press("Edit dashboard");
  const before = await get<Stored>(page, `/workspaces/${workspace}/dashboards/${dashboardId}`);
  await api(page, "PUT", `/workspaces/${workspace}/dashboards/${dashboardId}`, { name: "Team overview (renamed)", scope: before.scope, widgets: before.widgets },
    { "If-Match": `"${String(before.version)}"` });
  await expect(page.getByRole("heading", { name: "Team overview (renamed)" })).toBeVisible();
  await expect(page.getByLabel("Dashboard name")).toHaveValue("Team overview");
  await press("Move widget 1 left");
  await press("Remove widget 1");
  await press("Save dashboard");
  await expect(page.getByRole("alert")).toContainText("This dashboard changed since you started editing");
  const kept = await get<Stored>(page, `/workspaces/${workspace}/dashboards/${dashboardId}`);
  expect([kept.version, kept.name, kept.widgets.length]).toEqual([before.version + 1, "Team overview (renamed)", 2]);
  await press("Discard my edits and load it");
  await expect(page.getByLabel("Dashboard name")).toHaveValue("Team overview (renamed)");
  await press("Cancel");

  // Remove a widget and save: the server keeps only the other one, unmoved.
  await press("Edit dashboard");
  await press("Remove widget 1");
  await press("Save dashboard");
  await expect(page.getByRole("button", { name: "Edit dashboard" })).toBeVisible();
  const removed = await get<{ widgets: { kind: string; x: number; y: number; w: number; h: number }[] }>(page, `/workspaces/${workspace}/dashboards/${dashboardId}`);
  expect(removed.widgets).toEqual([expect.objectContaining({ kind: "view_count", x: 7, y: 0, w: 4, h: 2 })]);
});

test("board background applied from view settings; push column only when configured (V5-4, D03, D04)", async () => {
  const view = await createView(page, workspace, project, "Colorful board", "personal");
  await page.goto(`/?workspace=${workspace}&view=${view.id}`);
  await page.getByRole("button", { name: "Add status columns" }).click();
  await expect(page.locator(".board")).toBeVisible();
  await viewAction(page, "View settings");
  const dialog = page.getByRole("dialog", { name: "View settings" });
  await dialog.getByRole("combobox", { name: "Board background" }).click();
  await page.getByRole("listbox", { name: "Board background" }).getByRole("option", { name: "Lagoon", exact: true }).click();
  await dialog.getByRole("button", { name: "Save view" }).click();
  await expect(dialog).toHaveCount(0);
  await expect(page.locator(".board")).toHaveAttribute("data-background", "lagoon");
  expect(await page.locator(".board").evaluate((element) => getComputedStyle(element).backgroundImage)).toContain("linear-gradient");
  expect((await get<{ display: { background?: string } }>(page, `/workspaces/${workspace}/views/${view.id}`)).display.background).toBe("lagoon");
  await viewAction(page, "View settings");
  await dialog.getByRole("combobox", { name: "Board background" }).click();
  await page.getByRole("listbox", { name: "Board background" }).getByRole("option", { name: "Default", exact: true }).click();
  await dialog.getByRole("button", { name: "Save view" }).click();
  await expect(dialog).toHaveCount(0);
  await expect(page.locator(".board")).not.toHaveAttribute("data-background");
  expect((await get<{ display: { background?: string } }>(page, `/workspaces/${workspace}/views/${view.id}`)).display.background).toBeUndefined();

  await page.goto(`/?workspace=${workspace}&settings=notifications`);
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
