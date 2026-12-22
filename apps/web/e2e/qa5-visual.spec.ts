import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Browser, type Page } from "@playwright/test";
import { base, login } from "./helpers.ts";

// Pre-release QA of f275947, fix agent visual: both release gates on the combined build. No page is wider than the device,
// and axe finds nothing on the main pages, menus, popovers and dialogs, in both themes.
test.describe.configure({ mode: "serial", timeout: 300_000 });
test.use({ actionTimeout: 15_000 });

const run = Date.now().toString(36).slice(-6);
const themes = ["light", "dark"] as const;
type Theme = (typeof themes)[number];
type Issue = { id: string; key: string; version: number };

let page: Page;
let workspace = "";
let project = "";
let dated = "";
let across = "";
let child: Issue;

async function call<T>(method: "GET" | "POST", path: string, body?: object, version?: number): Promise<T> {
  const response = await page.request.fetch(`/api/v2/workspaces/${workspace}${path}`, {
    method, ...(body && { data: body }),
    headers: { Origin: base, ...(method === "POST" && { "Idempotency-Key": crypto.randomUUID() }), ...(version !== undefined && { "If-Match": `"${String(version)}"` }) },
  });
  expect(response.ok(), `${method} ${path}: ${await response.text()}`).toBe(true);
  return await response.json() as T;
}

test.beforeAll(async ({ browser }) => {
  page = await (await browser.newContext({ baseURL: base, viewport: { width: 1280, height: 900 } })).newPage();
  await page.goto("/login");
  await login(page);
  await expect(page.getByRole("button", { name: /^Account: / }).first()).toBeAttached();
  const { items } = await (await page.request.get("/api/v2/workspaces")).json() as { items: { id: string; slug: string }[] };
  workspace = items.find((item) => item.slug === "workspace")?.id ?? items[0]?.id ?? "";
  const { id: user } = await (await page.request.get("/api/v2/me")).json() as { id: string };
  project = (await call<{ id: string }>("POST", "/projects", { slug: `visual-${run}`, key: `V${run.toUpperCase()}`.slice(0, 10), name: `Customer platform ${run}`, visibility: "workspace" })).id;
  const milestone = await call<{ id: string }>("POST", `/projects/${project}/milestones`, { name: `Release candidate ${run}`, targetDate: "2027-03-01" });
  const label = await call<{ id: string }>("POST", "/labels", { name: `customer-reported ${run}`, projectId: project });
  const issue = (title: string, extra: object = {}) => call<Issue>("POST", "/issues", { projectId: project, title, ...extra });
  const parent = await issue(`Sign-in and account recovery for customers of every region ${run}`, { type: "epic", milestoneId: milestone.id });
  child = await issue(`Recovery codes are refused after the second attempt ${run}`, {
    type: "bug", priority: "urgent", parentId: parent.id, labelIds: [label.id], assigneeIds: [user], startDate: "2026-11-02", dueDate: "2026-12-01", milestoneId: milestone.id });
  const blocker = await issue(`Rate limits count attempts twice ${run}`);
  await call("POST", `/issues/${blocker.id}/transition`, { toStatus: "todo" }, blocker.version);
  await call("POST", `/issues/${child.id}/relations`, { kind: "blocked-by", issueId: blocker.id }, child.version);
  dated = (await call<{ id: string }>("POST", "/views", { name: `Dates ${run}`, scope: "personal", query: { filter: { kind: "project", id: project } },
    display: { layout: "list", grouping: "none", columns: ["key", "title", "type", "status", "priority", "assignees", "labels", "start-date", "due-date", "updated-at"] } })).id;
  across = (await call<{ id: string }>("POST", "/views", { name: `Everything ${run}`, scope: "personal", query: {}, display: { layout: "board", grouping: "none", columns: [] } })).id;
});
test.afterAll(async () => { await page.context().close(); });

const at = (query: string) => `/?workspace=${workspace}&${query}`;
const pages = () => [
  "/", ...["home", "inbox", "approvals", "agents", "dashboards", "issues", "labels"].map((name) => at(`page=${name}`)),
  ...["board", "issues", "issues&mode=backlog", "epics", "milestones"].map((tab) => at(`project=${project}&tab=${tab}`)),
  ...[`view=${dated}`, `view=${dated}&display=table`, `view=${dated}&as=calendar`, `view=${dated}&as=timeline`, `view=${across}`, `issue=${child.key}`, "q=recovery"].map(at),
  ...["workspace", "members", "audit", "fields", "service-identities", "ai-providers", "agent-profiles", `projects&item=${project}`].map((name) => at(`settings=${name}`)), "/account", "/admin",
];

/** The page once what it loads has arrived. */
async function visit(on: Page, path: string) {
  await on.goto(path);
  await on.locator("#main-content, .auth-card").first().waitFor();
  await on.waitForFunction(() => !document.querySelector(".loading:not(.visually-hidden), .skeleton-line, [data-settling]"));
}

/** A second page of the same session with a phone's or a desktop's size and pointer. */
async function device(browser: Browser, width: number, touch: boolean, theme: Theme = "light") {
  const context = await browser.newContext({ baseURL: base, storageState: await page.context().storageState(), viewport: { width, height: touch ? 844 : 900 }, hasTouch: touch, isMobile: touch, colorScheme: theme, reducedMotion: "reduce" });
  return context.newPage();
}

async function clean(on: Page, where: string) {
  const { violations } = await new AxeBuilder({ page: on }).withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"]).analyze();
  expect.soft(violations.flatMap((item) => item.nodes.map((node) => `${item.id} ${node.target.join(" ")}`)), where).toEqual([]);
}

test("no main page is wider than the device at 320, 390, 466 and 626px", async ({ browser }) => {
  const phone = await device(browser, 390, true);
  for (const path of pages()) {
    await visit(phone, path);
    for (const width of [320, 390, 466, 626]) {
      await phone.setViewportSize({ width, height: 780 });
      await expect.poll(() => phone.evaluate(() => Math.max(document.documentElement.scrollWidth, innerWidth)), { message: `${path} at ${String(width)}px` }).toBeLessThanOrEqual(width);
    }
  }
  await phone.context().close();
});

for (const theme of themes) {
  for (const [width, touch] of [[1280, false], [390, true]] as const) {
    test(`the main pages pass axe at ${String(width)}px, ${theme}`, async ({ browser }) => {
      const on = await device(browser, width, touch, theme);
      for (const path of pages()) {
        await visit(on, path);
        await clean(on, path);
      }
      await on.context().close();
    });

    test(`open menus, popovers and dialogs pass axe at ${String(width)}px and stay inside the window, ${theme}`, async ({ browser }) => {
      const on = await device(browser, width, touch, theme);
      const list = at(`project=${project}&tab=issues`);
      const board = at(`project=${project}&tab=board`);
      const button = (name: string | RegExp) => on.getByRole("button", { name }).filter({ visible: true }).first();
      const open: [string, string, () => Promise<void>][] = [
        ["New issue", list, () => button("New issue").click()],
        ["Filter", list, () => button(/^(?:Add )?Filter/u).click()],
        ["View options", list, () => button("View options").click()],
        ["Card properties", board, () => button("Card properties").click()],
        ["project menu", board, () => on.locator(".project-menu").filter({ visible: true }).first().click()],
        ["card menu", board, async () => { await on.locator(".board .card").first().hover(); await on.locator(".card-actions .menu-button").first().click(); }],
        ["command palette", list, () => on.keyboard.press("ControlOrMeta+k")],
        ["issue menu", at(`issue=${child.key}`), () => on.locator(".issue-tools .menu-button").click()],
        ["status", at(`issue=${child.key}`), async () => { await on.locator("#issue-aside .prop").filter({ hasText: /^Status/u }).getByRole("button").first().click(); }],
        ["field dialog", at("settings=fields"), () => button(/^Edit /u).click()],
      ];
      for (const [name, path, show] of open) {
        await visit(on, path);
        await show();
        const layer = on.locator("dialog[open], [popover]:popover-open, [role=menu]").filter({ visible: true }).last();
        await layer.waitFor();
        await clean(on, name);
        const box = await layer.boundingBox();
        expect.soft(box?.x ?? -1, name).toBeGreaterThanOrEqual(0);
        expect.soft((box?.x ?? 0) + (box?.width ?? 0), name).toBeLessThanOrEqual(width);
      }
      await on.context().close();
    });
  }
}

test("on a phone rows keep their titles readable and the header shows the current mode", async ({ browser }) => {
  const phone = await device(browser, 390, true);
  const width = async (selector: string) => (await phone.locator(selector).first().boundingBox())?.width ?? 0;
  await visit(phone, at(`project=${project}&tab=issues&mode=backlog`));
  expect(await width(`[data-issue="${child.id}"] .row-title > a`)).toBeGreaterThan(150);
  await expect(phone.locator(".mode-switch label").filter({ hasText: "Backlog" })).toBeInViewport({ ratio: 1 });
  // Beside a parent the project's name goes; its icon stays the link, by name.
  await visit(phone, at(`issue=${child.key}`));
  await expect(phone.getByRole("navigation", { name: "Issue path" }).getByRole("link", { name: `Customer platform ${run}` })).toBeVisible();
  expect(await width(".crumb-project")).toBeLessThanOrEqual(1);
  await phone.context().close();
});

test("names and dates in tables stay whole: columns scroll, or the row becomes a card", async ({ browser }) => {
  const lines = (on: Page, selector: string) => on.locator(selector).evaluateAll((cells) => Math.max(0, ...cells.map((cell) => {
    const range = document.createRange();
    range.selectNodeContents(cell);
    return new Set([...range.getClientRects()].filter((box) => box.width > 1).map((box) => Math.round(box.bottom / 6))).size;
  })));
  for (const [size, touch] of [[1280, false], [626, true], [390, true]] as const) {
    const on = await device(browser, size, touch);
    await visit(on, at(`view=${dated}&display=table`));
    expect(await lines(on, ".people-cell .avatars > span:last-child"), `assignees at ${String(size)}px`).toBeLessThanOrEqual(2);
    await visit(on, at("settings=audit"));
    expect(await lines(on, ".audit time"), `dates at ${String(size)}px`).toBeLessThanOrEqual(2);
    await on.context().close();
  }
});
