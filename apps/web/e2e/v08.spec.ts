import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Browser, type Page } from "@playwright/test";
import { base, login, viewAction, openBacklogGroups, issueSettled } from "./helpers.ts";

// v0.8 journeys (docs/21-v0.8.md, V8-4): checklist progress, reference chips and "Referenced by",
// board background images. Names carry a per-run suffix so the file can run again on one stack.
test.describe.configure({ mode: "serial", timeout: 120_000 });

const wcag = ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"];
const run = Date.now().toString(36).slice(-6);

/** axe in light and dark; the page is left in light. */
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

async function api<T>(page: Page, method: "GET" | "POST" | "PUT", path: string, body?: object, headers: Record<string, string> = {}, status = 200): Promise<T> {
  const response = await page.request.fetch(`/api/v4${path}`, { method, headers: { Origin: base, ...headers }, ...(body && { data: body }) });
  expect(response.status(), `${method} ${path}: ${await response.text()}`).toBe(status);
  return await response.json() as T;
}
const etag = async (page: Page, path: string) => (await page.request.get(`/api/v4${path}`)).headers().etag ?? "";
const paragraph = (...content: object[]) => ({ type: "paragraph", content });
const text = (value: string) => ({ type: "text", text: value });
const task = (label: string, checked: boolean) => ({ type: "taskItem", attrs: { checked }, content: [paragraph(text(label))] });

type Issue = { id: string; key: string };
let owner: Page;
let viewer: Page;
let workspace = "";
let core = "";
let ops = "";

async function project(name: string, key: string) {
  return (await api<{ id: string }>(owner, "POST", `/workspaces/${workspace}/projects`,
    { slug: `${key.toLowerCase()}-${run}`, key, name, visibility: "private" }, {}, 201)).id;
}
const createIssue = (projectId: string, title: string, content: object[] = []) => api<Issue>(owner, "POST", `/workspaces/${workspace}/issues`,
  { projectId, title, ...(content.length > 0 && { description: { type: "doc", schemaVersion: 1, content } }) }, { "Idempotency-Key": crypto.randomUUID() }, 201);

/** A member who can read CORE only: invited, signed in in their own context. */
async function invite(browser: Browser) {
  const { token } = await api<{ token: string }>(owner, "POST", `/workspaces/${workspace}/invites`, { email: `dana-${run}@example.test`, role: "member" }, {}, 201);
  const page = await (await browser.newContext({ baseURL: base, viewport: { width: 1280, height: 900 } })).newPage();
  expect((await page.request.post(`/api/v4/workspaces/${workspace}/invites/redeem`, {
    headers: { Origin: base }, data: { token, displayName: `Dana ${run}`, password: "v08 member fixture password only" },
  })).status()).toBe(201);
  const me = await api<{ id: string }>(page, "GET", "/me");
  await api(owner, "POST", `/workspaces/${workspace}/projects/${core}/grants`, { userId: me.id, role: "viewer" },
    { "If-Match": await etag(owner, `/workspaces/${workspace}/projects/${core}`) }, 201);
  return page;
}

test.beforeAll(async ({ browser }) => {
  owner = await (await browser.newContext({ baseURL: base, viewport: { width: 1280, height: 900 } })).newPage();
  await owner.goto("/login");
  await login(owner);
  await expect(owner.getByRole("button", { name: "Account: Workspace Owner" })).toBeVisible();
  const workspaces = await api<{ items: { id: string; slug: string }[] }>(owner, "GET", "/workspaces");
  workspace = workspaces.items.find((item) => item.slug === "workspace")?.id ?? workspaces.items[0]?.id ?? "";
  core = await project(`Core ${run}`, `C${run.toUpperCase()}`);
  await openBacklogGroups(owner, [core]);
  ops = await project(`Ops ${run}`, `O${run.toUpperCase()}`);
  viewer = await invite(browser);
});

/** A board of CORE with one column per status, built in the browser. */
async function board(name: string) {
  const view = await api<{ id: string }>(owner, "POST", `/workspaces/${workspace}/views`, {
    name, scope: "project", scopeId: core, query: { filter: { kind: "project", id: core } }, display: { layout: "board", grouping: "none", columns: [] },
  }, { "Idempotency-Key": crypto.randomUUID() }, 201);
  await owner.goto(`/?workspace=${workspace}&view=${view.id}`);
  await owner.getByRole("button", { name: "Add status columns" }).click();
  await expect(owner.locator(".board .column").first()).toBeVisible();
  return view.id;
}

test("checklist: ticking a task item changes the progress on the board card and the list row", async () => {
  const issue = await createIssue(core, `Prepare launch ${run}`, [{ type: "taskList", content: [task("Draft", true), task("Review", false), task("Publish", false)] }]);
  await board(`Launch board ${run}`);
  const card = owner.locator(".card", { hasText: issue.key });
  await expect(card.getByRole("progressbar", { name: "Checklist: 1 of 3 done" })).toBeVisible();
  await expect(card).toContainText("1/3");
  await noViolations(owner, "board with checklist progress");

  await card.getByRole("link").click();
  const detail = owner.getByRole("region", { name: new RegExp(issue.key, "u") });
  // The description is always the editor and saves itself (ADR 0085).
  await detail.getByRole("checkbox", { name: "Task item checkbox for Review" }).check();
  await expect(detail.getByRole("status").filter({ hasText: /^Saved$/u })).toBeVisible();
  // The issue view covers the board; closing it shows the card's new progress.
  await detail.getByRole("button", { name: "Close issue" }).click();
  await expect(card.getByRole("progressbar", { name: "Checklist: 2 of 3 done" })).toBeVisible();
  await expect(card).toContainText("2/3");

  await owner.goto(`/?workspace=${workspace}&project=${core}&tab=issues`);
  const row = owner.getByRole("listitem", { name: new RegExp(issue.key, "u") });
  await expect(row.getByRole("progressbar", { name: "Checklist: 2 of 3 done" })).toBeVisible();
  await noViolations(owner, "issue list with checklist progress");
});

test("references: a readable chip shows title and status, a reader without access sees a neutral chip, Referenced by lists the source", async () => {
  const target = await createIssue(ops, `Rotate keys ${run}`);
  const source = await createIssue(core, `Plan migration ${run}`, [paragraph(text("Blocked on "), { type: "issueRef", attrs: { id: target.id, key: target.key } }, text(" first."))]);

  await owner.goto(`/?workspace=${workspace}&project=${core}&tab=issues&issue=${source.key}`);
  const status = (await api<{ status: string }>(owner, "GET", `/workspaces/${workspace}/issues/${target.id}`)).status;
  const types = await api<{ items: { type: { key: string }; statuses?: { id: string; name: string }[] }[] }>(owner, "GET", `/workspaces/${workspace}/projects/${ops}/issue-types`);
  const statusName = types.items.flatMap((item) => item.statuses ?? []).find((item) => item.id === status)?.name ?? "";
  expect(statusName).not.toBe("");
  const chip = owner.locator(".description-field .issue-ref");
  await expect(chip).toHaveText(`${target.key} Rotate keys ${run} ${statusName}`);
  await noViolations(owner, "issue with a reference chip");

  // The same document for a reader of CORE without access to OPS.
  await viewer.goto(`/?workspace=${workspace}&project=${core}&tab=issues&issue=${source.key}`);
  const neutral = viewer.locator(".description-field .issue-ref");
  await expect(neutral).toHaveText("Unavailable reference");
  await expect(neutral).toHaveClass(/unavailable/u);
  await expect(viewer.locator(".description-field")).toContainText("Blocked on Unavailable reference first.");
  await expect(viewer.getByText(`Rotate keys ${run}`)).toHaveCount(0);
  await expect(viewer.getByText(target.key)).toHaveCount(0);
  await noViolations(viewer, "issue with an unavailable reference");

  await owner.goto(`/?workspace=${workspace}&project=${ops}&tab=issues&issue=${target.key}`);
  const backlinks = owner.getByRole("region", { name: "Referenced by" });
  await expect(backlinks.getByRole("listitem")).toHaveCount(1);
  await expect(backlinks).toContainText(`${source.key} Plan migration ${run}`);
  await expect(backlinks).toContainText("in the description");
  await noViolations(owner, "issue with Referenced by");
  await backlinks.getByRole("button", { name: new RegExp(source.key, "u") }).click();
  await expect(owner.getByRole("region", { name: new RegExp(source.key, "u") })).toBeVisible();
});

// A 2×2 PNG: two dark and two light pixels.
const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAIAAAD91JpzAAAAE0lEQVR4nGMQERH58OEDAxADWQAqtgYZEL0oNAAAAABJRU5ErkJggg==", "base64");

test("board background: upload an image, see it behind a scrim, refuse an SVG, remove it", async () => {
  const issue = await createIssue(core, `Paint the board ${run}`);
  const view = await board(`Image board ${run}`);
  const settings = owner.getByRole("dialog", { name: "View settings" });
  await viewAction(owner, "View settings");

  // An SVG named .png is refused by content; the server's message is shown.
  await settings.getByLabel(/background image \(/iu).setInputFiles({ name: "board.png", mimeType: "image/png", buffer: Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"/>') });
  await expect(settings.getByRole("alert")).toHaveText("Use a PNG, JPEG or WebP image of at most 4096×4096 pixels.");
  await expect(settings.getByRole("img", { name: "Current background image" })).toHaveCount(0);

  await settings.getByLabel(/background image \(/iu).setInputFiles({ name: "board.png", mimeType: "image/png", buffer: png });
  const preview = settings.getByRole("img", { name: "Current background image" });
  await expect(preview).toBeVisible();
  await expect.poll(() => preview.evaluate((img: HTMLImageElement) => img.naturalWidth)).toBe(2);
  await noViolations(owner, "view settings with a background image");
  await owner.keyboard.press("Escape");

  const boardArea = owner.locator(".board");
  await expect(boardArea).toHaveAttribute("data-image", "");
  expect(await boardArea.evaluate((node) => getComputedStyle(node).backgroundImage)).toContain("/background-image?v=");
  const header = boardArea.locator(".column h3").first();
  expect(await header.evaluate((node) => getComputedStyle(node).backgroundColor)).toBe("rgba(255, 255, 255, 0.85)");
  await owner.emulateMedia({ colorScheme: "dark" });
  expect(await header.evaluate((node) => getComputedStyle(node).backgroundColor)).toBe("rgba(13, 17, 23, 0.85)");
  await owner.emulateMedia({ colorScheme: "light" });
  await expect(owner.locator(".card", { hasText: issue.key })).toBeVisible();
  await noViolations(owner, "board with a background image");

  await viewAction(owner, "View settings");
  await settings.getByRole("button", { name: "Remove background image" }).click();
  await expect(settings.getByRole("img", { name: "Current background image" })).toHaveCount(0);
  await owner.keyboard.press("Escape");
  await expect(boardArea).not.toHaveAttribute("data-image");
  const saved = await api<{ display: { backgroundImage?: string } }>(owner, "GET", `/workspaces/${workspace}/views/${view}`);
  expect(saved.display.backgroundImage).toBeUndefined();

  // Choosing a preset while an image is stored removes the image, then saves the preset.
  await viewAction(owner, "View settings");
  await settings.getByLabel(/background image \(/iu).setInputFiles({ name: "board.png", mimeType: "image/png", buffer: png });
  await expect(settings.getByRole("img", { name: "Current background image" })).toBeVisible();
  await settings.getByRole("combobox", { name: "Board background" }).click();
  await owner.getByRole("listbox", { name: "Board background" }).getByRole("option", { name: "Slate", exact: true }).click();
  await settings.getByRole("button", { name: "Save view" }).click();
  await expect(settings).toHaveCount(0);
  await expect(boardArea).toHaveAttribute("data-background", "slate");
  await expect(boardArea).not.toHaveAttribute("data-image");
  const preset = await api<{ display: { background?: string; backgroundImage?: string } }>(owner, "GET", `/workspaces/${workspace}/views/${view}`);
  expect(preset.display).toMatchObject({ background: "slate" });
  expect(preset.display.backgroundImage).toBeUndefined();
});
