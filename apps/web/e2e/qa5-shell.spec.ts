import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Page } from "@playwright/test";
import { accountMenu, base, login } from "./helpers.ts";

// QA run f275947 (2026-12-22), fix agent shell: the window does not scroll on short pages (P15-001), links to what is gone,
// archived or in another workspace (P02-001, P19-002, P02-002, P20-013), Create workspace… (P20-001), the drawer and phone menu
// (P02-003, P02-004), aria-controls and landmarks (P16-016, P16-007), and sessions that end (P01-003, P01-004, P01-019).
test.describe.configure({ mode: "serial", timeout: 120_000 });

const run = Date.now().toString(36).slice(-6);
const nowhere = "00000000-0000-0000-0000-000000000000";

type Item = { id: string; key: string; version: number };
let page: Page;
let workspace = "";
let other = "";
let project = "";
let archived = "";
let issue: Item;

async function call<T>(method: "GET" | "POST", path: string, body?: object, status = 200, headers: Record<string, string> = {}): Promise<T> {
  const response = await page.request.fetch(`/api/v4${path}`, {
    method, headers: { Origin: base, ...(method === "POST" && { "Idempotency-Key": crypto.randomUUID() }), ...headers }, ...(body && { data: body }),
  });
  const text = await response.text();
  expect(response.status(), `${method} ${path}: ${text}`).toBe(status);
  return (text ? JSON.parse(text) : undefined) as T;
}

const newProject = (at: string, suffix: string) => call<Item>("POST", `/workspaces/${at}/projects`,
  { slug: `s5${suffix}-${run}`, key: `S${suffix.toUpperCase()}${run.toUpperCase()}`.slice(0, 10), name: `Shell ${suffix} ${run}`, visibility: "workspace" }, 201);

test.beforeAll(async ({ browser }) => {
  page = await (await browser.newContext({ baseURL: base, viewport: { width: 1280, height: 640 } })).newPage();
  await page.goto("/login");
  await login(page);
  await expect(page.getByRole("button", { name: /^Account: /u })).toBeVisible();
  const list = (await call<{ items: { id: string; slug: string }[] }>("GET", "/workspaces")).items;
  workspace = list.find((item) => item.slug === "workspace")?.id ?? list[0]?.id ?? "";
  other = (await call<Item>("POST", "/workspaces", { name: `Shell other ${run}`, slug: `shell-other-${run}` }, 201)).id;
  project = (await newProject(workspace, "a")).id;
  issue = await call<Item>("POST", `/workspaces/${workspace}/issues`, { projectId: project, title: `Shell issue ${run}` }, 201);
  // Enough projects that the navigator's list runs past a short window.
  const extra = await Promise.all(["b", "c", "d", "e"].map((suffix) => newProject(workspace, suffix)));
  archived = extra[0]?.id ?? "";
  await call("POST", `/workspaces/${workspace}/issues`, { projectId: archived, title: `Kept issue ${run}` }, 201);
  await call("POST", `/workspaces/${workspace}/projects/${archived}/archive`, undefined, 200, { "If-Match": `"${String(extra[0]?.version)}"` });
});
test.afterAll(async () => { await page.context().close(); });

const open = async (query: string) => { await page.goto(`/?workspace=${workspace}${query}`); };

test("P15-001, P02-006, P16-007: a short page fits the window, names its tab and has one main landmark", async () => {
  // An empty page: how long the others are depends on the journeys before this one.
  await open(`&project=${project}&tab=milestones`);
  await expect(page.getByText("No milestones yet.")).toBeVisible();
  await expect(page.getByRole("navigation", { name: "Your projects" }).getByRole("button", { name: `Pages of Shell e ${run}` })).toBeAttached();
  expect(await page.evaluate(() => document.documentElement.scrollHeight - innerHeight)).toBeLessThanOrEqual(1);
  await expect(page.getByRole("main")).toHaveCount(1);
  await open("&page=labels");
  await expect(page.getByRole("heading", { level: 1, name: "Labels" })).toBeVisible();
  await expect(page).toHaveTitle("Labels · Schoty");
  await open(`&project=${project}&tab=issues`);
  await expect(page).toHaveTitle(`Issues · Shell a ${run} · Schoty`);
  await open(`&issue=${issue.key}`);
  await expect(page).toHaveTitle(`${issue.key} Shell issue ${run} · Schoty`);
});

test("P02-001, P02-002, P20-013: a link to what is gone says so once; one into another workspace leads there", async () => {
  let asked = 0;
  const count = (request: { url: () => string }) => { if (request.url().includes(`/views/${nowhere}`)) asked++; };
  page.on("request", count);
  await open(`&view=${nowhere}`);
  await expect(page.getByRole("heading", { level: 1, name: "View not available" })).toBeVisible();
  await expect(page.getByRole("navigation", { name: "Areas" })).toBeVisible();
  await page.waitForTimeout(2_000);
  page.off("request", count);
  expect(asked).toBeLessThanOrEqual(2);

  await open(`&project=${nowhere}&tab=issues`);
  await expect(page.getByRole("heading", { level: 1, name: "Project not available" })).toBeVisible();
  await page.goto(`/?workspace=${other}&project=${project}`);
  await page.getByRole("status").getByRole("link", { name: /^open it in /u }).click();
  await expect(page.getByRole("heading", { level: 1, name: `Shell a ${run}` })).toBeVisible();

  // P16-016: the issue view without an issue controls nothing that is not there.
  await page.goto(`/?workspace=${other}&issue=${issue.key}`);
  await expect(page.getByRole("status").filter({ hasText: "This issue is not available." })).toBeVisible();
  await expect(page.getByRole("link", { name: /^open it in /u })).toBeVisible();
  expect((await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"]).analyze()).violations).toEqual([]);
});

test("P19-002: an archived project's pages open, say that it is archived and offer no changes", async () => {
  for (const tab of ["board", "issues", "epics", "milestones"]) {
    await open(`&project=${archived}&tab=${tab}`);
    await expect(page.getByRole("heading", { level: 1, name: `Shell b ${run}` })).toBeVisible();
    await expect(page.getByText(`Shell b ${run} is archived: its issues can be read but not changed or commented on.`)).toBeVisible();
    await expect(page.locator(".view-head").getByRole("button", { name: /^New /u })).toHaveCount(0);
  }
  await open(`&project=${archived}&tab=issues`);
  await page.getByRole("button", { name: /^Backlog/u }).click();
  await page.getByRole("link", { name: new RegExp(`Kept issue ${run}`, "u") }).click();
  await expect(page.getByRole("complementary", { name: "Properties" })).toContainText(`Shell b ${run} (archived)`);
  // The landing page lists it, apart from the active ones; the navigator does not.
  await open("");
  await page.getByText("Archived projects").click();
  await expect(page.getByRole("main").getByRole("link", { name: new RegExp(`Shell b ${run}`, "u") })).toBeVisible();
  await expect(page.getByRole("button", { name: `Pages of Shell b ${run}` })).toHaveCount(0);
});

test("P20-001, P20-002: Create workspace… shows its field; the current workspace changes nothing", async () => {
  await open(`&project=${project}&tab=milestones`);
  const badge = page.getByRole("button", { name: /^Workspace: /u });
  await badge.click();
  await page.getByRole("menu", { name: "Workspaces" }).getByRole("menuitemradio", { checked: true }).click();
  await expect(page).toHaveURL(new RegExp(`project=${project}&tab=milestones`, "u"));
  await badge.click();
  await page.getByRole("menuitem", { name: "Create workspace…" }).click();
  await expect(page.getByRole("heading", { name: "Sessions" })).toBeAttached();
  await expect(page.getByLabel("Workspace name")).toBeFocused();
  await expect(page.getByLabel("Workspace name")).toBeInViewport();
});

test("P02-003, P02-004: closing the drawer does only that; the phone menu closes on the page already shown", async () => {
  await page.setViewportSize({ width: 1000, height: 800 });
  await open(`&project=${project}&tab=issues`);
  const nav = page.locator("#nav-panel");
  // The table's sticky column names are in the page, under the drawer: they covered its New issue button.
  await expect(page.locator(".issue-list .row-table-head")).toBeVisible();
  await page.getByRole("button", { name: "Sidebar", exact: true }).click();
  await expect(nav).toBeVisible();
  expect(await nav.evaluate((panel) => {
    const head = document.querySelector(".issue-list .row-table-head")?.getBoundingClientRect();
    const { left, right } = panel.getBoundingClientRect();
    if (!head) return ["no table head"];
    return [.1, .5, .9].map((part) => document.elementFromPoint(left + (right - left) * part, head.y + head.height / 2))
      .filter((hit) => !panel.contains(hit)).map((hit) => hit?.className);
  })).toEqual([]);
  const primary = await page.locator(".view-head .head-primary").boundingBox();
  await page.mouse.click((primary?.x ?? 0) + 10, (primary?.y ?? 0) + 10);
  await expect(nav).toBeHidden();
  await expect(page.getByRole("dialog")).toHaveCount(0);

  await page.setViewportSize({ width: 390, height: 844 });
  await open("&page=inbox");
  await page.getByRole("button", { name: "Menu" }).click();
  await nav.getByRole("link", { name: /^Inbox/u }).click();
  await expect(nav).toBeHidden();
  await page.setViewportSize({ width: 1280, height: 640 });
});

test("changed access keeps what the person is doing, and takes away what they may no longer see (ADR 0023)", async ({ browser }) => {
  const mate = await (await browser.newContext({ baseURL: base, viewport: { width: 1280, height: 800 } })).newPage();
  // Leaving a page with a draft asks first.
  mate.on("dialog", (question) => { void question.accept(); });
  const address = `access-${run}@example.test`;
  const { token } = await call<{ token: string }>("POST", `/workspaces/${workspace}/invites`, { email: address, role: "member" }, 201);
  const joined = await mate.request.post(`/api/v4/workspaces/${workspace}/invites/redeem`, { headers: { Origin: base }, data: { token, displayName: `Access ${run}`, password: "a second person, for access" } });
  expect(joined.ok(), await joined.text()).toBe(true);
  const id = (await (await mate.request.get("/api/v4/me")).json() as { id: string }).id;
  const hidden = async (suffix: string) => (await call<Item>("POST", `/workspaces/${workspace}/projects`,
    { slug: `acc-${suffix}-${run}`, key: `A${suffix.toUpperCase()}${run.toUpperCase()}`.slice(0, 10), name: `Access ${suffix} ${run}`, visibility: "private" }, 201)).id;
  const at = async (on: string) => ({ "If-Match": `"${String((await call<Item>("GET", `/workspaces/${workspace}/projects/${on}`)).version)}"` });
  const grant = async (on: string, role = "contributor") => (await call<{ id: string }>("POST", `/workspaces/${workspace}/projects/${on}/grants`, { userId: id, role }, 201, await at(on))).id;
  const revoke = async (on: string, grantId: string) => {
    const response = await page.request.delete(`/api/v4/workspaces/${workspace}/projects/${on}/grants/${grantId}`, { headers: { Origin: base, ...await at(on) } });
    expect(response.status()).toBe(204);
  };
  const [secret, unrelated] = [await hidden("x"), await hidden("y")];
  const access = await grant(secret);
  const item = await call<Item>("POST", `/workspaces/${workspace}/issues`, { projectId: secret, title: `Secret issue ${run}` }, 201);
  const nav = (on: Page) => on.locator("#nav-panel");
  const live = (on: Page) => expect(on.getByText("Live", { exact: true })).toBeAttached();
  const listed = (on: Page, name: string) => expect(nav(on).getByRole("button", { name: `Pages of ${name} ${run}` }));
  /** The owner creates a project in another tab; done when the navigator of this one has it. */
  const create = async (suffix: string) => {
    await listed(page, `Access ${suffix}`).toHaveCount(0);
    await hidden(suffix);
    await listed(page, `Access ${suffix}`).toBeAttached();
  };

  // A New issue with its chips.
  await mate.goto(`/?workspace=${workspace}&project=${secret}&tab=issues`);
  await live(mate);
  await mate.locator(".view-head").getByRole("button", { name: "New issue" }).click();
  const dialog = mate.locator("dialog.new-issue");
  await dialog.getByLabel("Title").fill("Half written");
  await dialog.getByRole("button", { name: /No priority/u }).click();
  await mate.getByRole("option", { name: "High" }).click();
  await dialog.getByLabel("Title").focus();
  await listed(mate, "Access y").toHaveCount(0);
  await grant(unrelated, "viewer");
  await listed(mate, "Access y").toBeAttached();
  await mate.keyboard.type(" issue");
  await expect(dialog.getByLabel("Title")).toHaveValue("Half written issue");
  await expect(dialog.getByRole("button", { name: /High/u })).toBeVisible();

  // A comment being typed, and a dashboard's edits, while the same person creates projects in another tab.
  await open(`&issue=${issue.key}`);
  await live(page);
  const draft = page.getByRole("textbox", { name: "Add a comment" });
  await draft.click();
  await page.keyboard.type("Typed before");
  await create("a");
  await page.keyboard.type(" and after");
  await expect(draft).toBeFocused();
  await expect(draft).toHaveText("Typed before and after");
  await draft.fill("");

  const board = (await call<Item>("POST", `/workspaces/${workspace}/dashboards`, { name: `Access ${run}`, scope: "personal", widgets: [] }, 201)).id;
  await open(`&page=dashboards&item=${board}`);
  await live(page);
  await page.locator("#edit-dashboard").click(); // The empty state has a button of the same name.
  await page.locator("#dashboard-name").fill("Renamed, not saved");
  await create("b");
  await expect(page.locator("#dashboard-name")).toHaveValue("Renamed, not saved");
  await page.locator("#dashboard-name").fill(`Access ${run}`);

  // Access that ends: the open issue, the navigator, All issues and the project's own page.
  await mate.goto(`/?workspace=${workspace}&issue=${item.key}`);
  await live(mate);
  await expect(mate.locator(".issue-view .title-input")).toHaveValue(`Secret issue ${run}`);
  await mate.getByRole("textbox", { name: "Add a comment" }).click();
  await mate.keyboard.type("Never sent");
  await revoke(secret, access);
  await expect(mate.getByRole("status").filter({ hasText: "This issue is not available." })).toBeVisible();
  await expect(mate.getByRole("textbox", { name: `Comment on ${item.key}` })).toHaveValue("Never sent");
  await expect(mate.locator(".issue-view .title-input")).toHaveCount(0);
  await expect(mate.getByText(`Secret issue ${run}`)).toHaveCount(0);
  await listed(mate, "Access x").toHaveCount(0);

  for (const [query, there] of [["&page=issues", mate.getByRole("link", { name: `Secret issue ${run}` })], [`&project=${secret}&tab=issues`, mate.getByRole("heading", { level: 1, name: `Access x ${run}` })]] as const) {
    const again = await grant(secret);
    await mate.goto(`/?workspace=${workspace}${query}`);
    await live(mate);
    await expect(there).toBeVisible();
    await listed(mate, "Access x").toBeAttached();
    await revoke(secret, again);
    await expect(there).toHaveCount(0);
    await listed(mate, "Access x").toHaveCount(0);
  }
  await expect(mate.getByRole("heading", { level: 1, name: "Project not available" })).toBeVisible();
  await mate.context().close();
});

test("P01-003, P01-004, P01-019: signing out asks about a draft first; an ended session shows on every page, at once", async ({ browser }) => {
  // Another device, signed in on its own.
  const device = await browser.newPage({ baseURL: base });
  await device.goto("/login");
  await login(device);
  await expect(device.getByRole("button", { name: /^Account: /u })).toBeVisible();
  await device.goto(`/?workspace=${workspace}&issue=${issue.key}`);
  await device.getByRole("textbox", { name: "Add a comment" }).fill(`Draft ${run}`);
  await (await accountMenu(device)).getByRole("menuitem", { name: "Sign out" }).click();
  const question = device.getByRole("dialog", { name: "Sign out without saving?" });
  await expect(question).toContainText(`Comment on ${issue.key}`);
  await question.getByRole("button", { name: "Cancel" }).click();
  expect((await device.request.get("/api/v4/me")).status()).toBe(200);

  // Its session is revoked from here: the tab says so without being touched, and keeps the draft to copy.
  await expect(device.getByText("Live", { exact: true })).toBeAttached();
  await call("POST", "/me/sessions/revoke-others");
  await expect(device.getByRole("heading", { name: "Your session ended" })).toBeVisible({ timeout: 5_000 });
  await expect(device.getByRole("textbox", { name: `Comment on ${issue.key}` })).toHaveValue(`Draft ${run}`);
  await device.close();

  // The Account page says so too, at its next request.
  await page.goto("/account");
  await expect(page.getByRole("heading", { name: "Appearance" })).toBeVisible();
  await expect(page.getByRole("radio", { name: "Teal" })).toBeVisible();
  // Every section has loaded, so the click below is the page's next request.
  await page.waitForLoadState("networkidle");
  await call("POST", "/auth/logout", undefined, 204);
  await page.getByRole("radio", { name: "Teal" }).click();
  await expect(page.getByRole("link", { name: "Sign in again" })).toHaveAttribute("href", "/login?next=%2Faccount");
});
