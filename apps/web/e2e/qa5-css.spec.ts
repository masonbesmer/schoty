import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Browser, type Page } from "@playwright/test";
import { base, login } from "./helpers.ts";

// Pre-release QA of f275947, fix agent css (ADR 0170): no page is wider than the device, contrast, links in text and target
// size pass axe in both themes, tables keep their buttons in view, and cut or hover-only text can be read.
test.describe.configure({ mode: "serial", timeout: 240_000 });

const run = Date.now().toString(36).slice(-6);
const rules = ["color-contrast", "link-in-text-block", "target-size"];

type Issue = { id: string; key: string; version: number };

async function call<T>(page: Page, method: "GET" | "POST" | "PATCH", path: string, body?: object, status = 200, headers: Record<string, string> = {}): Promise<T> {
  const response = await page.request.fetch(`/api/v2${path}`, {
    method, headers: { Origin: base, ...(method === "POST" && { "Idempotency-Key": crypto.randomUUID() }), ...headers }, ...(body && { data: body }),
  });
  expect(response.status(), `${method} ${path}: ${await response.text()}`).toBe(status);
  return await response.json() as T;
}

let page: Page;
let workspace = "";
let project = "";
let parent: Issue;
let child: Issue;
let painted: Issue;
const longWord = `unbreakable${"x".repeat(70)}${run}`;
const longTitle = `A title that runs on well past the end of its row so that the list has to cut it short somewhere, whatever the width of the window ${run}`;

const colored = (hex: string, text: string) => ({ type: "text", marks: [{ type: "textStyle", attrs: { color: hex } }], text });

test.beforeAll(async ({ browser }) => {
  page = await (await browser.newContext({ baseURL: base, viewport: { width: 1280, height: 900 } })).newPage();
  await page.goto("/login");
  await login(page);
  await expect(page.getByRole("button", { name: /^Account: / }).first()).toBeAttached();
  const workspaces = (await call<{ items: { id: string; slug: string }[] }>(page, "GET", "/workspaces")).items;
  workspace = workspaces.find((item) => item.slug === "workspace")?.id ?? workspaces[0]?.id ?? "";
  project = (await call<{ id: string }>(page, "POST", `/workspaces/${workspace}/projects`,
    { slug: `css-${run}`, key: `C${run.toUpperCase()}`.slice(0, 10), name: `Layout ${run}`, visibility: "workspace" }, 201)).id;
  const label = await call<{ id: string }>(page, "POST", `/workspaces/${workspace}/labels`, { name: longWord, projectId: project }, 201);
  const milestone = await call<{ id: string }>(page, "POST", `/workspaces/${workspace}/projects/${project}/milestones`, { name: `A milestone with a rather long name ${run}`, targetDate: "2027-03-01" }, 201);
  const issue = (title: string, extra: object = {}) => call<Issue>(page, "POST", `/workspaces/${workspace}/issues`, { projectId: project, title, ...extra }, 201);
  parent = await issue(`Parent whose title is long enough to push its card past the edge of a phone ${run}`, { milestoneId: milestone.id });
  child = await issue(longTitle, { parentId: parent.id, labelIds: [label.id] });
  painted = await issue(`Coloured text ${run}`, { description: { schemaVersion: 1, type: "doc", content: [
    { type: "paragraph", content: [colored("#ffc53d", "yellow text"), { type: "text", text: " and " }, colored("#010203", "pasted text")] }] } });
  await issue(`Second child ${run}`, { parentId: parent.id });
});
test.afterAll(async () => { await page.context().close(); });

const routes = () => [
  "/", `/?workspace=${workspace}`, ...["home", "inbox", "approvals", "agents", "dashboards", "my-issues", "issues", "labels"].map((name) => `/?workspace=${workspace}&page=${name}`),
  ...["board", "issues", "epics", "milestones"].map((tab) => `/?workspace=${workspace}&project=${project}&tab=${tab}`),
  `/?workspace=${workspace}&issue=${child.key}`, `/?workspace=${workspace}&issue=${parent.key}`, `/?workspace=${workspace}&project=${project}&csv=1`, `/?workspace=${workspace}&q=title`,
  ...["projects", "workspace", "members", "audit", "fields", "workflows", "github", "plugins", "service-identities", "ai-providers", "budgets", "agent-profiles", "data", "notifications"]
    .map((name) => `/?workspace=${workspace}&settings=${name}`), `/?workspace=${workspace}&settings=projects&item=${project}`, "/account", "/admin", "/reset",
];

/** One route of each kind of page, for the slower axe pass; the width check visits them all. */
const kinds = () => routes().filter((path) => /page=(?:home|inbox|agents|dashboards|issues|labels)$|tab=(?:board|issues|milestones)$|issue=|settings=(?:members|notifications|projects&item=.*)$|^\/(?:account|admin|reset)$/u.test(path));

/** The page once what it loads has arrived. */
async function visit(at: Page, path: string) {
  await at.goto(path);
  await at.locator("#main-content, .auth-card").first().waitFor();
  await at.waitForFunction(() => !document.querySelector(".loading:not(.visually-hidden), .skeleton-line, [data-settling]"));
}

/** A second page of the same session with a phone's or a desktop's size and pointer. */
async function device(browser: Browser, width: number, touch: boolean, theme: "light" | "dark" = "light") {
  const context = await browser.newContext({ baseURL: base, storageState: await page.context().storageState(), viewport: { width, height: touch ? 780 : 900 }, hasTouch: touch, isMobile: touch, colorScheme: theme });
  return context.newPage();
}

test("no page is wider than the device from 320 to 626px (P12-001, P15-006, P21-010, P05-003, P10-002)", async ({ browser }) => {
  const phone = await device(browser, 390, true);
  for (const path of routes()) {
    await visit(phone, path);
    for (const width of [320, 390, 466, 626]) {
      await phone.setViewportSize({ width, height: 780 });
      await expect.poll(() => phone.evaluate(() => Math.max(document.documentElement.scrollWidth, innerWidth)), { message: `${path} at ${String(width)}px` }).toBeLessThanOrEqual(width);
    }
  }
  await phone.context().close();
});

for (const theme of ["light", "dark"] as const) {
  test(`contrast, links in text and target size pass on every main page, ${theme} (P14-007, P16-004 to P16-006, P16-012)`, async ({ browser }) => {
    for (const [width, touch] of [[1280, false], [390, true]] as const) {
      const at = await device(browser, width, touch, theme);
      for (const path of kinds()) {
        await visit(at, path);
        const { violations } = await new AxeBuilder({ page: at }).withRules(rules).analyze();
        expect(violations.flatMap((item) => item.nodes.map((node) => `${path} ${item.id} ${node.target.join(" ")}`)), `${path} at ${String(width)}px`).toEqual([]);
      }
      await at.context().close();
    }
  });
}

test("a plan approval fits a phone, with Approve in reach (P23-003)", async ({ browser }) => {
  const phone = await device(browser, 390, true);
  await phone.route("**/api/v2/workspaces/*/approvals*", (route) => route.fulfill({ json: { items: [{
    id: "0199a000-0000-7000-8000-000000000001", agentRunId: "0199a000-0000-7000-8000-000000000002", projectId: project, issueId: child.id, issueKey: child.key, issueTitle: longTitle, agentName: "Layout agent",
    kind: "plan", state: "pending", summary: "Plan", payloadHash: "0".repeat(64), mergePolicy: "auto", createdAt: new Date().toISOString(), expiresAt: new Date(Date.now() + 864e5).toISOString(),
    payload: { summary: "Change the outbox.", steps: ["Edit", "Test"], grants: [{ tool: "Edit", pattern: "apps/server/internal/outbox/**", why: "The delivery code lives there" }, { tool: "Bash", why: "Runs the tests" }] },
  }] } }));
  await visit(phone, `/?workspace=${workspace}&page=approvals`);
  const approve = phone.getByRole("button", { name: /^Approve / }).first();
  await approve.scrollIntoViewIfNeeded();
  expect(await approve.evaluate((button) => { const box = button.getBoundingClientRect(); return button.contains(document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2)); })).toBe(true);
  expect(await phone.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  await expect(phone.getByRole("table", { name: /^Tools granted/ }).getByText("The delivery code lives there")).toBeInViewport({ ratio: 0 });
  await phone.context().close();
});

test("a settings table keeps its row's buttons in view at any width (P23-007, P15-005)", async ({ browser }) => {
  for (const [width, touch] of [[1280, false], [820, true], [390, true]] as const) {
    const at = await device(browser, width, touch);
    await visit(at, `/?workspace=${workspace}&settings=fields`);
    const edit = at.getByRole("table").getByRole("button", { name: /^Edit / }).first();
    await edit.scrollIntoViewIfNeeded();
    const box = await edit.boundingBox();
    expect(box?.x ?? -1).toBeGreaterThanOrEqual(0);
    expect((box?.x ?? 0) + (box?.width ?? 0)).toBeLessThanOrEqual(width);
    if (touch) expect(box?.height ?? 0).toBeGreaterThanOrEqual(44);
    await at.context().close();
  }
});

test("a row opens from anywhere on it, its checkbox still selects, and a cut title shows whole on hover (P04-008, P07-017)", async ({ browser }) => {
  const phone = await device(browser, 390, true);
  await visit(phone, `/?workspace=${workspace}&project=${project}&tab=issues&mode=backlog`);
  const row = phone.locator(`[data-issue="${child.id}"]`);
  const box = await row.boundingBox();
  await row.tap({ position: { x: (box?.width ?? 0) - 60, y: (box?.height ?? 0) - 6 } });
  await expect(phone).toHaveURL(new RegExp(`issue=${child.key}`, "u"));
  await phone.context().close();

  await page.setViewportSize({ width: 900, height: 800 });
  await visit(page, `/?workspace=${workspace}&project=${project}&tab=issues&mode=backlog`);
  const wide = page.locator(`[data-issue="${child.id}"]`);
  await wide.getByRole("link", { name: longTitle }).hover();
  await expect(page.locator(".tooltip")).toHaveText(longTitle);
  await wide.getByRole("checkbox", { name: `Select ${child.key}` }).check();
  await expect(page).not.toHaveURL(/issue=/u);
  await page.setViewportSize({ width: 1280, height: 900 });
});

test("the menu's text colours keep their hex and draw in a shade that reads; others are drawn as stored (P13-003)", async ({ browser }) => {
  for (const [theme, shade] of [["light", "rgb(125, 87, 0)"], ["dark", "rgb(255, 214, 102)"]] as const) {
    const at = await device(browser, 1280, false, theme);
    await visit(at, `/?workspace=${workspace}&issue=${painted.key}`);
    await expect(at.getByText("yellow text")).toHaveCSS("color", shade);
    await expect(at.getByText("pasted text")).toHaveCSS("color", "rgb(1, 2, 3)");
    await at.context().close();
  }
  const saved = await call<{ description: unknown }>(page, "GET", `/workspaces/${workspace}/issues/${painted.id}`);
  expect(JSON.stringify(saved.description)).toContain("#ffc53d");
});
