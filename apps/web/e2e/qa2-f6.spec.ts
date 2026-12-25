import { expect, test, type Browser, type Page } from "@playwright/test";
import { base, login, quickAdd, viewAction, viewOptions } from "./helpers.ts";

// QA fix run 2 (2026-12-15), batch F6: board, issue lists and issue view layout. Drop anywhere in an empty column (A06-1),
// no empty footer band on cards (A17-5), the board region's focus ring (A15-15), focus after deleting a board (A06-3),
// staged bulk changes ask before leaving (A06-4), the bulk bar on narrow screens (A15-12), a quick-added issue in a long
// list (A14-1), coalesced refetches (A08-2), the changed-fields sentence (A04-1), whole sub-issue keys (A17-6), the viewer
// hint (A17-3) and hiding the closed issues of released milestones (A17-7, ADR 0119).
test.describe.configure({ mode: "serial", timeout: 180_000 });

const run = Date.now().toString(36).slice(-6);
const memberPassword = "qa2 f6 member fixture password only";

type Issue = { id: string; key: string; version: number };

async function call<T>(page: Page, method: "GET" | "POST" | "PATCH", path: string, body?: object, status = 200, headers: Record<string, string> = {}): Promise<T> {
  const response = await page.request.fetch(`/api/v4${path}`, {
    method, headers: { Origin: base, ...(method === "POST" && { "Idempotency-Key": crypto.randomUUID() }), ...headers }, ...(body && { data: body }),
  });
  expect(response.status(), `${method} ${path}: ${await response.text()}`).toBe(status);
  return await response.json() as T;
}

let workspace = "";
let project = "";

async function signIn(page: Page) {
  await page.goto("/login");
  await login(page);
  await expect(page.getByRole("button", { name: /^Account: / }).first()).toBeAttached();
  if (workspace) return;
  const workspaces = (await call<{ items: { id: string; slug: string }[] }>(page, "GET", "/workspaces")).items;
  workspace = workspaces.find((item) => item.slug === "workspace")?.id ?? workspaces[0]?.id ?? "";
  project = (await call<{ id: string }>(page, "POST", `/workspaces/${workspace}/projects`,
    { slug: `f6-${run}`, key: `F${run.toUpperCase()}`, name: `Lanes ${run}`, visibility: "workspace" }, 201)).id;
}

const issue = (page: Page, title: string, extra: object = {}) =>
  call<Issue>(page, "POST", `/workspaces/${workspace}/issues`, { projectId: project, title, ...extra }, 201);
const transition = (page: Page, item: Issue, status: string) =>
  call<Issue>(page, "POST", `/workspaces/${workspace}/issues/${item.id}/transition`, { toStatus: status }, 200, { "If-Match": `"${String(item.version)}"` });

test("A06-1, A17-5, A15-15: a card dropped low in an empty column lands; cards have no empty footer band; the region's ring is whole", async ({ page }) => {
  await signIn(page);
  await page.setViewportSize({ width: 1280, height: 800 });
  const card = await transition(page, await issue(page, `Drag me ${run}`), "todo");
  await page.goto(`/?workspace=${workspace}&project=${project}`);
  const done = page.locator("section.column").filter({ has: page.getByRole("heading", { name: /^Done/u }) });
  await expect(page.locator(`[data-issue="${card.id}"]`)).toBeVisible();
  const lane = await done.boundingBox();
  const region = await page.getByRole("region", { name: "Board columns" }).boundingBox();
  // The empty column fills the area's height.
  expect(lane && region && lane.height).toBeGreaterThan((region?.height ?? 0) - 40);
  // A17-5: a card without a checklist has no grey footer band.
  expect(await page.locator(`[data-issue="${card.id}"] .card-foot`).evaluate((foot) => getComputedStyle(foot).backgroundColor)).toBe("rgba(0, 0, 0, 0)");
  await page.locator(`[data-issue="${card.id}"]`).dragTo(done, { targetPosition: { x: 100, y: 300 } });
  await expect(done.locator(`[data-issue="${card.id}"]`)).toBeVisible();
  // A15-15: the focus ring is drawn outside the area, where the sticky heads cannot cover it.
  const board = page.getByRole("region", { name: "Board columns" });
  await board.focus();
  expect(await board.evaluate((element) => getComputedStyle(element).outlineOffset)).toBe("0px");
});

test("A17-7: View options hides the Done and Canceled cards of a released milestone at once", async ({ page }) => {
  await signIn(page);
  const milestone = await call<{ id: string }>(page, "POST", `/workspaces/${workspace}/projects/${project}/milestones`, { name: `Rel ${run}` }, 201);
  const shipped = await transition(page, await issue(page, `Shipped ${run}`, { milestoneId: milestone.id }), "done");
  await call(page, "POST", `/workspaces/${workspace}/projects/${project}/milestones/${milestone.id}/release`, { releaseName: `v${run}` }, 200, { "If-Match": "\"1\"" });
  await page.goto(`/?workspace=${workspace}&project=${project}`);
  await expect(page.locator(`[data-issue="${shipped.id}"]`)).toBeVisible();
  const options = await viewOptions(page);
  await expect(options.getByLabel("Hide Done and Canceled")).toContainText("Closed more than 1 day ago");
  // The checkbox shows the saved view, so it turns on once the view is saved.
  await options.getByRole("checkbox", { name: "Also hide those of released milestones" }).click();
  await expect(options.getByRole("checkbox", { name: "Also hide those of released milestones" })).toBeChecked();
  await expect(page.getByText("Done and Canceled issues in a released milestone are hidden.")).toBeVisible();
  await expect(page.locator(`[data-issue="${shipped.id}"]`)).toHaveCount(0);
  await (await viewOptions(page)).getByRole("checkbox", { name: "Also hide those of released milestones" }).click();
  await expect(page.locator(`[data-issue="${shipped.id}"]`)).toBeVisible();
});

test("A06-3: deleting a board puts focus on the heading of the page shown next", async ({ page }) => {
  await signIn(page);
  await page.goto(`/?workspace=${workspace}&project=${project}`);
  await viewAction(page, "Duplicate");
  await expect(page).toHaveURL(/[?&]view=/u);
  // The address changes first; the page that is left stays, with its own menu, until the copy is ready (ADR 0188 §6).
  await expect(page.locator("#board-title")).toBeVisible();
  await viewAction(page, "Delete board");
  await page.getByRole("dialog", { name: /^Delete / }).getByRole("button", { name: "Delete", exact: true }).click();
  await expect(page).not.toHaveURL(/[?&]view=/u);
  await expect(page.locator("#main-content h1")).toBeFocused();
});

test("A06-4, A15-12: staged bulk changes ask before leaving; the bar docks to the bottom on a phone", async ({ page }) => {
  await signIn(page);
  const first = await transition(page, await issue(page, `Bulk one ${run}`), "todo");
  const second = await transition(page, await issue(page, `Bulk two ${run}`), "todo");
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto(`/?workspace=${workspace}&project=${project}`);
  const pages = page.getByRole("navigation", { name: "Project pages" });
  await pages.getByRole("link", { name: "Issues" }).click();
  await page.getByRole("checkbox", { name: `Select ${first.key}` }).check();
  await page.getByRole("checkbox", { name: `Select ${second.key}` }).check();
  const bar = page.getByRole("region", { name: "Bulk edit" });
  await bar.getByLabel("Set priority").selectOption("high");
  await expect(bar.getByText("Not applied yet: Priority: High.")).toBeVisible();
  // Wide and tall: the bar stays at the top and the page keeps focus clear of it.
  expect(await page.evaluate(() => getComputedStyle(document.documentElement).scrollPaddingTop)).not.toBe("auto");
  // Another mode can take the selected issues off the page: it asks too, and Cancel stays with the changes (ADR 0176).
  await page.getByText("Active", { exact: true }).click();
  const change = page.getByRole("dialog", { name: "Change the list without applying?" });
  await expect(change).toContainText("Not applied yet: Priority: High.");
  await change.getByRole("button", { name: "Cancel" }).click();
  await expect(page).not.toHaveURL(/mode=active/u);
  await expect(bar.getByText("Not applied yet: Priority: High.")).toBeVisible();
  // Another page asks; Cancel stays with the changes.
  await pages.getByRole("link", { name: "Board" }).click();
  const leave = page.getByRole("dialog", { name: "Leave without applying?" });
  await expect(leave).toContainText("Not applied yet: Priority: High.");
  await leave.getByRole("button", { name: "Cancel" }).click();
  await expect(page).toHaveURL(/tab=issues/u);
  await expect(bar.getByText("Not applied yet: Priority: High.")).toBeVisible();
  // On a phone the bar is a slim row at the bottom of the window (R4): the staged changes stay with it, the rest of the
  // controls open in a sheet, and the page keeps room and scrolls focus clear of it, so it covers no row.
  await page.setViewportSize({ width: 375, height: 812 });
  expect(await bar.evaluate((element) => getComputedStyle(element).position)).toBe("fixed");
  await expect(bar.getByText("Not applied yet: Priority: High.")).toBeVisible();
  expect(await page.evaluate(() => getComputedStyle(document.documentElement).scrollPaddingBottom)).not.toBe("auto");
  await bar.getByRole("button", { name: "More…" }).click();
  const sheet = page.getByRole("dialog", { name: "Edit 2 issues" });
  await expect(sheet.getByLabel("Set priority")).toHaveValue("high");
  await page.keyboard.press("Escape");
  await expect(sheet).toHaveCount(0);
  await expect(bar.getByRole("button", { name: "More…" })).toBeFocused();
  await page.setViewportSize({ width: 1280, height: 800 });
  // Back to the board asks, and agreeing leaves.
  await page.goBack();
  await expect(leave).toBeVisible();
  await expect(page).toHaveURL(/tab=issues/u);
  await leave.getByRole("button", { name: "Discard and leave" }).click();
  await expect(page).not.toHaveURL(/tab=issues/u);
  await expect(bar).toHaveCount(0);
});

test("A14-1, A08-2: a quick-added issue shows in a long list; an import burst costs a few list queries", async ({ page }) => {
  await signIn(page);
  // More than one page of 50 issues, created oldest first, so a new one sorts past the loaded page.
  for (let at = 0; at < 55; at++) await issue(page, `Filler ${String(at)} ${run}`);
  await page.goto(`/?workspace=${workspace}&project=${project}&tab=issues`);
  await expect(page.getByText(/^\d+ issues$/u)).toBeVisible();
  await quickAdd(page, `Quick ${run}`);
  await expect(page.locator(".issue-row[data-issue]").filter({ hasText: `Quick ${run}` })).toBeVisible();

  // A08-2: 40 issues created while the list is open refetch it a bounded number of times.
  let queries = 0;
  page.on("request", (request) => { if (request.url().includes("/issues/query")) queries++; });
  await Promise.all(Array.from({ length: 40 }, (_, at) => issue(page, `Burst ${String(at)} ${run}`)));
  await page.waitForTimeout(3_000);
  // The list and its group counts (about eight queries a refetch) refetch a few times, not once per event.
  expect(queries).toBeLessThan(120);
});

test("A04-1, A17-6: an edit's changes read as one sentence; sub-issue keys are never cut", async ({ page }) => {
  await signIn(page);
  const epic = await issue(page, `Epic ${run}`, { type: "epic" });
  for (let at = 0; at < 3; at++) await issue(page, `Child ${String(at)} with a rather long title for the list ${run}`, { parentId: epic.id });
  const edited = await call<Issue>(page, "PATCH", `/workspaces/${workspace}/issues/${epic.id}`,
    { title: `Epic renamed ${run}`, priority: "urgent", startDate: { value: "2027-01-02" }, dueDate: { value: "2027-01-20" } }, 200,
    { "If-Match": `"${String(epic.version)}"` });
  expect(edited.version).toBeGreaterThan(epic.version);
  await page.setViewportSize({ width: 375, height: 812 });
  await page.goto(`/?workspace=${workspace}&project=${project}&issue=${epic.key}`);
  const sentence = page.locator(".activity-list .changes .change-text").filter({ hasText: "Title changed, Priority set to Urgent, Start date set to" });
  await expect(sentence).toBeVisible();
  const box = await sentence.boundingBox();
  expect((box?.x ?? 0) + (box?.width ?? 0)).toBeLessThanOrEqual(375);
  await page.setViewportSize({ width: 1024, height: 768 });
  const keys = page.locator(".subissue-key");
  await expect(keys).toHaveCount(3);
  for (const key of await keys.all()) expect(await key.evaluate((element) => element.scrollWidth <= element.clientWidth)).toBe(true);
});

/** A new workspace member, signed in on its own page. */
async function member(browser: Browser, owner: Page) {
  const email = `viewer-${run}@example.test`;
  const invited = await call<{ token: string }>(owner, "POST", `/workspaces/${workspace}/invites`, { email, role: "member" }, 201);
  const page = await browser.newPage({ baseURL: base });
  await call(page, "POST", `/workspaces/${workspace}/invites/redeem`, { token: invited.token, displayName: `Viewer ${run}`, password: memberPassword }, 201);
  return page;
}

test("A17-3: a project viewer is told why issues are read-only and what to ask for", async ({ page, browser }) => {
  await signIn(page);
  const item = await issue(page, `Read only ${run}`);
  const viewer = await member(browser, page);
  const hint = "You can view this project. Ask a project manager for access to change issues.";
  await viewer.goto(`/?workspace=${workspace}&project=${project}`);
  await expect(viewer.getByText(hint)).toBeVisible();
  await viewer.goto(`/?workspace=${workspace}&project=${project}&issue=${item.key}`);
  await expect(viewer.locator(".issue-view").getByText(hint)).toBeVisible();
  await viewer.close();
  // The owner, who may change issues, is not told.
  await page.goto(`/?workspace=${workspace}&project=${project}`);
  await expect(page.getByRole("region", { name: "Board columns" })).toBeVisible();
  await expect(page.getByText(hint)).toHaveCount(0);
});
