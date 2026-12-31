import { readFile } from "node:fs/promises";
import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Browser, type Page } from "@playwright/test";
import { allPages, base, login } from "./helpers.ts";

// QA run f275947 (2026-12-22), fix agent data: CSV export and import (P08-002, P08-004 to P08-009, P08-011, P08-012,
// P08-014), workspace export, import and the backup schedule (P24-003, P24-004, P24-005, P24-009, P24-012, P24-013), public
// boards (P27-001 to P27-007) and the /seed page (P27-008, P27-009, P27-013 to P27-026).
test.describe.configure({ mode: "serial", timeout: 180_000 });

const run = Date.now().toString(36).slice(-5);
type Item = { id: string; key: string; name: string };
let page: Page;
let workspace = "";
let slug = "";
let project: Item;
let view = "";
const issues: Item[] = [];

async function call<T>(method: "GET" | "POST" | "PATCH" | "DELETE", path: string, body?: object, status = 200, headers: Record<string, string> = {}): Promise<T> {
  const response = await page.request.fetch(`/api/v4${path}`, {
    method, headers: { Origin: base, ...(method === "POST" && { "Idempotency-Key": crypto.randomUUID() }), ...headers }, ...(body && { data: body }),
  });
  const text = await response.text();
  expect(response.status(), `${method} ${path}: ${text}`).toBe(status);
  return (text ? JSON.parse(text) : undefined) as T;
}
const newProject = (letter: string, name: string) => call<Item>("POST", `/workspaces/${workspace}/projects`,
  { slug: `d5${letter}-${run}`, key: `D${letter}${run}`.toUpperCase(), name: `${name} ${run}`, visibility: "private" }, 201);
const label = `Alpha, beta ${run}`;

test.beforeAll(async ({ browser }) => {
  page = await (await browser.newContext({ baseURL: base, viewport: { width: 1280, height: 800 } })).newPage();
  await page.goto("/login");
  await login(page);
  await expect(page.getByRole("button", { name: /^Account: /u })).toBeVisible();
  const list = (await call<{ items: { id: string; slug: string }[] }>("GET", "/workspaces")).items;
  const target = list.find((item) => item.slug === "workspace") ?? list[0];
  workspace = target?.id ?? "";
  slug = target?.slug ?? "";
  project = await newProject("a", "Data");
  const row = await call<Item>("POST", `/workspaces/${workspace}/labels`, { projectId: project.id, name: label }, 201);
  const make = async (title: string, more: object) => { issues.push(await call<Item>("POST", `/workspaces/${workspace}/issues`, { projectId: project.id, title, ...more }, 201)); };
  await make(`Überschrift ${run}`, { labelIds: [row.id], priority: "high", startDate: "2026-12-01", dueDate: "2027-01-15" });
  await make(`A second issue whose title is long enough that a card with two lines of text has to cut it off somewhere before its end ${run}`, {});
  view = (await call<Item>("POST", `/workspaces/${workspace}/views`, {
    name: `Data ${run}`, scope: "personal", query: { filter: { kind: "project", id: project.id } }, display: { layout: "list", grouping: "none", columns: [] },
  }, 201)).id;
});
test.afterAll(async () => { await page.context().close(); });

const file = (name: string, content: string | Buffer) => ({ name, mimeType: "text/csv", buffer: Buffer.isBuffer(content) ? content : Buffer.from(content) });
let exported = "";

test("Export CSV: its option and its outcome are in its own popover, and the file reads right in a spreadsheet", async () => {
  await page.goto(`/?workspace=${workspace}&view=${view}`);
  await page.getByRole("button", { name: "Export CSV" }).click();
  const popover = page.getByRole("dialog", { name: "Export CSV" });
  await popover.getByRole("checkbox", { name: "Assignees as emails" }).check();
  const [download] = await Promise.all([page.waitForEvent("download"), popover.getByRole("button", { name: "Download CSV" }).click()]);
  await expect(popover.getByRole("status")).toHaveText("Downloaded 2 issues.");
  const bytes = await readFile(await download.path());
  expect([...bytes.subarray(0, 3)]).toEqual([0xef, 0xbb, 0xbf]);
  exported = bytes.toString("utf8");
  expect(exported).toContain(`"""${label}"""`);
  // On a phone the button is its icon; the header has no option left to wrap.
  await page.keyboard.press("Escape");
  await page.setViewportSize({ width: 390, height: 844 });
  const box = await page.getByRole("button", { name: "Export CSV" }).boundingBox();
  expect(box?.width).toBeLessThan(50);
  await page.setViewportSize({ width: 1280, height: 800 });
});

test("Import CSV: a file that cannot work is refused before the preview, in words", async () => {
  await page.goto(`/?workspace=${workspace}&project=${project.id}&csv=1`);
  const input = page.getByLabel("CSV file");
  const preview = page.getByRole("button", { name: "Preview" });
  const refused = async (content: string | Buffer, text: RegExp) => {
    await input.setInputFiles(file("x.csv", content));
    await expect(page.getByRole("alert")).toHaveText(text);
    await expect(preview).toBeDisabled();
  };
  await refused("", /This file is empty/u);
  await refused(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d]), /not CSV text/u);
  await expect(page.getByRole("region", { name: "Column mapping" })).toHaveCount(0);
  // Postel's law: a semicolon-separated file (Excel's "CSV" in many locales) is read, and says how.
  await input.setInputFiles(file("x.csv", "Title;Priority\nOne;high\n"));
  await expect(page.getByText(/Read as semicolon-separated/u)).toBeVisible();
  await expect(page.getByRole("combobox", { name: "Import column Priority as" })).toHaveAttribute("data-value", "priority");
  await expect(preview).toBeEnabled();
  await refused("Title,Title\nOne,Two\n", /2 columns named “Title”/u);
  // What only the server sees is in words too.
  await input.setInputFiles(file("x.csv", "Title,Priority\nOne\n"));
  await preview.click();
  await expect(page.getByRole("alert")).toHaveText(/^Row 1 \(line 2 of the file\) has 1 column, but the header row has 2\./u);
});

test("Import CSV: an exported label with a comma stays one label, and a repeated file is one warning", async () => {
  const other = await newProject("b", "Copy");
  await page.goto(`/?workspace=${workspace}&project=${other.id}&csv=1`);
  const choose = async () => {
    // The form is disabled until an import's refresh has finished; a file set before that is not read.
    await expect(page.getByLabel("CSV file")).toBeEnabled();
    await page.getByLabel("CSV file").setInputFiles(file("export.csv", exported));
    // The workspace has a budget of 6 CSV previews and imports a minute, shared with the other spec files' imports into it: a
    // refused preview ("Too many CSV previews…") is tried again once the minute has moved on.
    await expect(async () => {
      await page.getByRole("button", { name: "Preview" }).click();
      await expect(page.getByRole("table", { name: "Preview" }).getByRole("row")).toHaveCount(3, { timeout: 5_000 });
    }).toPass({ intervals: [15_000], timeout: 80_000 });
  };
  await choose();
  await expect(page.getByRole("table", { name: "Preview" })).toContainText(`Creates labels ${label}`);
  await page.getByRole("button", { name: "Import 2 issues", exact: true }).click();
  await expect(page.getByRole("list", { name: "Imported issues" }).getByRole("listitem")).toHaveCount(2);
  const labels = (await call<{ items: Item[] }>("GET", `/workspaces/${workspace}/labels?projectId=${other.id}&limit=100`)).items.map((item) => item.name);
  expect(labels).toContain(label);
  expect(labels).not.toContain(`beta ${run}`);
  await choose();
  await expect(page.getByRole("alert")).toHaveText(/^Importing creates duplicates\. This file was already imported.*2 rows are already here/u);
  await expect(page.getByRole("button", { name: "Import 2 issues again" })).toBeEnabled();
});

test("Workspace export and import: named files, an address for any name, and who got access", async () => {
  await page.goto(`/?workspace=${workspace}&settings=data`);
  await expect(page.getByText(/^Attachments: .* of 2 GiB \(/u)).toBeVisible();
  const panel = page.getByRole("region", { name: "Export" });
  const [download] = await Promise.all([page.waitForEvent("download"), panel.getByRole("button", { name: "Download archive" }).click()]);
  expect(download.suggestedFilename()).toMatch(new RegExp(`^schoty-${slug}-\\d{8}T\\d{6}Z\\.zip$`, "u"));
  await expect(panel.getByRole("status")).toContainText("Your browser is downloading the archive");
  const archive = await download.path();

  await page.goto(`/?workspace=${workspace}&settings=backups`);
  const form = page.getByRole("region", { name: "Import a workspace" });
  await form.getByLabel("Archive").setInputFiles(archive);
  await form.getByLabel("New workspace name").fill("Проект 🎉");
  // A name without Latin letters suggests no address; the form asks for one.
  await expect(form.getByLabel("Address (slug)")).toHaveValue("");
  await form.getByLabel("Address (slug)").fill(`copy-${run}`);
  await form.getByRole("button", { name: "Import" }).click();
  const result = form.getByRole("status");
  await expect(result).toContainText("Imported Проект 🎉", { timeout: 60_000 });
  const me = await call<{ email: string }>("GET", "/me");
  await expect(result.getByRole("listitem").filter({ hasText: me.email })).toContainText(": Owner");

  // A refused archive says what is wrong in a sentence.
  await form.getByLabel("Archive").setInputFiles({ name: "x.zip", mimeType: "application/zip", buffer: Buffer.from("not a zip") });
  await form.getByLabel("New workspace name").fill(`Broken ${run}`);
  await form.getByRole("button", { name: "Import" }).click();
  await expect(form.getByRole("alert")).toContainText("The file is not a Schoty workspace archive.");

  // The copy goes again, so that the instance keeps no second workspace.
  const copy = (await call<{ items: (Item & { slug: string })[] }>("GET", "/workspaces")).items.find((item) => item.slug === `copy-${run}`);
  await call("DELETE", `/workspaces/${copy?.id ?? ""}`, undefined, 204);
  await call("POST", `/admin/workspaces/${copy?.id ?? ""}/purge`, undefined, 204);
});

test("Workspace export: the password is asked before the download starts, not in place of the page", async () => {
  await page.goto(`/?workspace=${workspace}&settings=data`);
  // As after ten minutes: the server says the sign-in is no longer recent, until the password is confirmed.
  let confirmed = false;
  await page.route("**/api/v4/me", async (route) => {
    const response = await route.fetch();
    await route.fulfill({ response, json: { ...await response.json() as object, ...(!confirmed && { recentAuthSeconds: 0 }) } });
  });
  page.on("response", (response) => { if (response.url().endsWith("/auth/reauthenticate") && response.ok()) confirmed = true; });
  await page.getByRole("button", { name: "Download data only" }).click();
  const dialog = page.getByRole("dialog", { name: "Confirm your password" });
  await dialog.getByLabel("Password").fill("owner keyboard fixture only");
  const [download] = await Promise.all([page.waitForEvent("download"), dialog.getByRole("button", { name: "Confirm and continue" }).click()]);
  expect(download.suggestedFilename()).toMatch(/\.ndjson$/u);
  const lines = (await readFile(await download.path(), "utf8")).trim().split("\n");
  expect(lines.at(-1)).toContain('"kind":"footer"');
  await page.unroute("**/api/v4/me");
});

test("Backups: saving the schedule says so", async () => {
  await page.goto(`/?workspace=${workspace}&settings=backups`);
  const schedule = page.getByRole("region", { name: "Schedule and retention" });
  await schedule.getByRole("button", { name: "Save schedule" }).click();
  await expect(page.locator("#announcer")).toHaveText(/^Schedule saved\./u);
});

/** Opens a public address as a visitor on a phone. */
async function visitor(browser: Browser) {
  const context = await browser.newContext({ baseURL: base, viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
  return { guest: await context.newPage(), close: () => context.close() };
}

test("Public board: dates are named, unset values draw nothing, titles read in full and lists stay in the page", async ({ browser }) => {
  const instance = await call<{ publicBoardsEnabled?: boolean }>("GET", "/instance");
  test.skip(!instance.publicBoardsEnabled, "public boards are off on this server");
  const current = await call<{ publicBoards: string; name: string; version: number }>("GET", `/workspaces/${workspace}`);
  if (current.publicBoards === "off") await call("PATCH", `/workspaces/${workspace}`, { name: current.name, publicBoards: "admins" }, 200, { "If-Match": `"${String(current.version)}"` });
  const publish = async (layout: string) => (await call<{ url: string }>("POST", `/workspaces/${workspace}/projects/${project.id}/publications`,
    { name: `${layout} ${run}`, layout, fields: ["key", "status", "priority", "labels", "startDate", "dueDate", "assignees"], issueIds: issues.map((issue) => issue.id) }, 201)).url.replace(/^.*(?=\/p\/)/u, "");
  const board = await publish("board");
  const list = await publish("list");
  const { guest, close } = await visitor(browser);
  await guest.goto(board);
  const cards = guest.locator(".public-card");
  await expect(cards).toHaveCount(2);
  const dated = cards.filter({ hasText: "Überschrift" });
  await expect(dated).toContainText(/Start\s*Dec 1/u);
  await expect(dated).toContainText(/Due\s*Jan 15, 2027/u);
  await expect(guest.getByText("No priority")).toHaveCount(0);
  const edges = await dated.evaluate((card) => [".card-title", ".card-meta"].map((part) => card.querySelector(part)?.getBoundingClientRect().left ?? 0));
  expect(Math.abs((edges[0] ?? 0) - (edges[1] ?? 0))).toBeLessThan(1);
  // A visitor has no other place to read a title: it is not cut (P27-004).
  const cut = await cards.locator(".card-title").evaluateAll((titles) => titles.some((title) => title.scrollHeight > title.clientHeight + 1));
  expect(cut).toBe(false);
  const wide = () => guest.evaluate(() => document.documentElement.scrollWidth - innerWidth);
  expect(await wide()).toBeLessThanOrEqual(0);
  expect((await new AxeBuilder({ page: guest }).analyze()).violations.map((violation) => violation.id)).toEqual([]);
  await guest.goto(list);
  await expect(guest.getByRole("table")).toContainText("Überschrift");
  expect(await wide()).toBeLessThanOrEqual(0);

  // Try again keeps the keyboard's place (P27-005).
  let broken = true;
  await guest.route("**/api/v4/public/**", (route) => broken ? route.fulfill({ status: 500, body: "" }) : route.fallback());
  await guest.goto(board);
  const retry = guest.getByRole("button", { name: "Try again" });
  await retry.focus();
  broken = false;
  await retry.press("Enter");
  await expect(cards).toHaveCount(2);
  expect(await guest.evaluate(() => document.activeElement?.tagName)).not.toBe("BODY");
  await close();
});

/** The /seed page on an instance that does not serve it: the same web app, told that it does. It writes through the normal API only (ADR 0090). */
async function openSeed(target: Page) {
  await target.route((url) => url.pathname === "/seed", async (route) => { await route.fulfill({ response: await route.fetch({ url: `${base}/login` }) }); });
  await target.route("**/api/v4/instance", async (route) => {
    const response = await route.fetch();
    await route.fulfill({ response, json: { ...await response.json() as object, seedUiEnabled: true } });
  });
}

test("Demo data: signing in leads back to /seed, and the workspace is the person's choice", async ({ browser }) => {
  const context = await browser.newContext({ baseURL: base });
  const fresh = await context.newPage();
  await openSeed(fresh);
  await fresh.goto("/seed");
  await login(fresh);
  await expect(fresh.getByRole("heading", { name: "Seed demo data" })).toBeVisible();
  await context.close();
});

test("Demo data: refused and lost steps are told, and the project is always linked", async () => {
  await openSeed(page);
  const mine = (await call<{ items: { id: string; name: string; role: string }[] }>("GET", "/workspaces")).items.filter((item) => item.role === "owner" || item.role === "admin");
  await page.goto("/seed");
  // A searchable choice (choice overload) that starts on nothing when there is a choice.
  const picker = page.getByRole("combobox", { name: "Workspace" });
  if (mine.length > 1) await expect(picker).toHaveText("Choose a workspace…");
  await picker.click();
  await page.getByRole("option", { name: mine.find((item) => item.id === workspace)?.name ?? "", exact: true }).click();
  const key = `S${run}`.toUpperCase();
  await page.getByLabel("Project key").fill(key);
  // The name follows the key, so that demo projects can be told apart.
  await expect(page.getByLabel("Project name")).toHaveValue(`Demo ${key}`);
  await page.getByLabel("Small (12 issues)").check();
  await page.route("**/labels", (route) => route.request().method() === "POST"
    ? route.fulfill({ status: 500, contentType: "application/problem+json", body: JSON.stringify({ title: "Out of labels.", status: 500, code: "internal" }) }) : route.fallback());
  let made = 0;
  await page.route("**/workspaces/*/issues", (route) => { made += 1; return made > 4 ? route.abort() : route.fallback(); });
  await page.getByRole("button", { name: "Create demo data" }).click();
  const log = page.getByRole("log", { name: "Progress" });
  await expect(log).toContainText("Skipped the label “bug”: Out of labels.");
  await expect(log.getByRole("listitem").last()).toHaveText(/^Stopped after creating 4 of 12 issues/u);
  await expect(page.getByRole("alert")).toHaveText(/^The run was cut off with 4 issues created\. .*connection/u);
  await expect(page.getByRole("link", { name: `Open the demo project (${key})` })).toBeVisible();
  // The log follows its newest line.
  expect(await log.evaluate((box) => box.scrollHeight - box.scrollTop - box.clientHeight)).toBeLessThan(2);
  await page.unroute("**/labels");
  await page.unroute("**/workspaces/*/issues");

  // The whole thing, with two submits at once, makes one project; leaving during it asks first.
  await page.getByLabel("Project key").fill(`T${run}`.toUpperCase());
  let asked = false;
  page.once("dialog", (dialog) => { asked = dialog.type() === "beforeunload"; void dialog.dismiss(); });
  await page.locator(".seed-form").evaluate((form: HTMLFormElement) => { form.requestSubmit(); form.requestSubmit(); });
  await expect(log).toContainText("Created project");
  await page.mouse.click(5, 5);
  await page.goto("/account", { timeout: 3_000 }).catch(() => undefined);
  await expect(log.getByRole("listitem").last()).toHaveText("Done.", { timeout: 120_000 });
  expect(asked).toBe(true);
  await expect(log.getByText(/^Created project /u)).toHaveCount(1);
  await expect(page.getByRole("alert")).toHaveCount(0);
  await page.getByRole("link", { name: /^Open the demo project/u }).click();
  await expect(page.getByRole("heading", { level: 1, name: `Demo T${run.toUpperCase()}` })).toBeVisible();
  const demo = (await allPages<Item>(page, `/workspaces/${workspace}/projects`)).find((item) => item.key === `T${run}`.toUpperCase());
  const me = await call<Item>("GET", "/me");
  const seeded = (await call<{ items: { title: string; assigneeIds: string[] }[] }>("GET", `/workspaces/${workspace}/issues?projectId=${demo?.id ?? ""}&limit=100`)).items;
  expect(new Set(seeded.map((issue) => issue.title)).size).toBe(12);
  expect(seeded.filter((issue) => issue.assigneeIds.includes(me.id)).length).toBeGreaterThan(2);
  const dashboards = (await call<{ items: Item[] }>("GET", `/workspaces/${workspace}/dashboards`)).items;
  expect(dashboards.map((item) => item.name)).toContain(`Demo T${run.toUpperCase()} overview`);
});
