import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Browser, type Locator, type Page } from "@playwright/test";
import { base, login, ownerPassword } from "./helpers.ts";

// v0.6 journeys (docs/18-v0.6.md, V6-5): public boards, plugins, audit log, accessibility.
// Runs after the v0.5 journeys; the stack enables SCHOTY_PUBLIC_BOARDS for the browser run.
test.describe.configure({ mode: "serial" });

const wcag = ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"];

async function noViolations(page: Page, name: string, include?: string) {
  const builder = new AxeBuilder({ page }).withTags(wcag);
  const result = await (include ? builder.include(include) : builder).analyze();
  const summary = result.violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(" ")).slice(0, 3).join(" | ")}`);
  expect(summary, `${name} accessibility violations`).toEqual([]);
}

/** Waits until the page has a heading and nothing reports that it is loading. */
async function settled(page: Page) {
  await expect(page.locator("h1").first()).toBeVisible();
  await expect(page.getByRole("status").filter({ hasText: /Loading|Connecting/u })).toHaveCount(0);
}

async function api<T>(page: Page, method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE", path: string, body?: object, headers: Record<string, string> = {}, status = 200): Promise<T> {
  const response = await page.request.fetch(`/api/v1${path}`, { method, headers: { Origin: base, ...headers }, ...(body && { data: body }) });
  expect(response.status(), `${method} ${path}`).toBe(status);
  return (status === 204 ? undefined : await response.json()) as T;
}

/** Presses Tab until the element has focus: the keyboard-only way to reach a control. */
async function tabTo(page: Page, target: Locator, limit = 400) {
  for (let i = 0; i < limit; i++) {
    if (await target.evaluate((element) => element === document.activeElement)) return;
    await page.keyboard.press("Tab");
  }
  throw new Error("element not reachable with Tab");
}
async function pressOn(page: Page, target: Locator, key = "Enter") {
  await tabTo(page, target);
  await page.keyboard.press(key);
}

/** Answers the recent-authentication prompt if the server asks for it. */
async function reauthIfAsked(page: Page, done: Locator) {
  const prompt = page.getByRole("dialog", { name: "Confirm your password" });
  await expect(done.or(prompt)).toBeVisible();
  if (await prompt.isVisible()) {
    await page.keyboard.type(ownerPassword);
    await page.keyboard.press("Enter");
  }
  await expect(done).toBeVisible();
}

type Issue = { id: string; key: string; version: number };

let page: Page;
let org = "";
let project = "";
let issues: Record<"roadmap" | "release" | "hidden" | "trashed", Issue>;
let publicURL = "";

test.beforeAll(async ({ browser }) => {
  page = await (await browser.newContext({ baseURL: base, viewport: { width: 1280, height: 900 } })).newPage();
  await page.goto("/login");
  await login(page);
  await expect(page.getByRole("link", { name: "Workspace Owner" })).toBeVisible();
  const orgs = await api<{ items: { id: string; slug: string }[] }>(page, "GET", "/orgs");
  org = orgs.items.find((item) => item.slug === "workspace")?.id ?? orgs.items[0]?.id ?? "";
  const team = (await api<{ items: { id: string }[] }>(page, "GET", `/orgs/${org}/teams`)).items[0]?.id;
  project = (await api<{ id: string }>(page, "POST", `/orgs/${org}/projects`, { owningTeamId: team, slug: "public-demo", key: "PUB", name: "Public demo" }, {}, 201)).id;
  const create = (title: string, extra: object = {}) => api<Issue>(page, "POST", `/orgs/${org}/issues`,
    { projectId: project, title, ...extra }, { "Idempotency-Key": crypto.randomUUID() }, 201);
  issues = {
    roadmap: await create("Public roadmap item", { priority: "high", description: { type: "doc", schemaVersion: 1,
      content: [{ type: "paragraph", content: [{ type: "text", text: "Confidential description text" }] }] } }),
    release: await create("Public release date", { priority: "low" }),
    hidden: await create("Private unpublished plan"),
    trashed: await create("Soon trashed item"),
  };
});
test.afterAll(async () => { await page.context().close(); });

/** Opens a public URL in a fresh context (no cookies) and records every request it sends. */
async function openPublic(browser: Browser, url: string) {
  const context = await browser.newContext();
  const visitor = await context.newPage();
  const requests: { url: string; cookie: string | undefined; authorization: string | undefined }[] = [];
  visitor.on("request", (request) => {
    void request.allHeaders().then((headers) => { requests.push({ url: request.url(), cookie: headers.cookie, authorization: headers.authorization }); });
  });
  await visitor.goto(url);
  await settled(visitor);
  return { visitor, requests, close: () => context.close() };
}

/**
 * No request of a public page reaches an authenticated API or sends credentials. In a
 * signed-in browser the navigation and assets carry the cookie; the API call must not.
 */
function expectAnonymous(requests: { url: string; cookie: string | undefined; authorization: string | undefined }[], apiOnly = false) {
  expect(requests.length).toBeGreaterThan(0);
  for (const request of requests) {
    const path = new URL(request.url).pathname;
    expect(path, "only the public API").not.toMatch(/^\/api\/v1\/(?!public\/)/u);
    expect(path).not.toMatch(/^\/(events|mcp)/u);
    if (!apiOnly || path.startsWith("/api/")) expect(request.cookie, `cookie on ${path}`).toBeUndefined();
    expect(request.authorization).toBeUndefined();
  }
  expect(requests.some((request) => new URL(request.url).pathname.startsWith("/api/v1/public/boards/"))).toBe(true);
}

test("keyboard-only publishing: two issues, two fields; public page shows exactly those; revoke → not found (V6-5, E01)", async ({ browser }) => {
  // Settings › Organization: allow owners and admins to publish.
  await page.goto(`/?org=${org}&settings=organization`);
  await settled(page);
  const setting = page.getByLabel("Who may publish public boards");
  await tabTo(page, setting);
  await page.keyboard.type("Organization owners");
  await expect(setting).toHaveValue("admins");
  await pressOn(page, page.getByRole("button", { name: "Save organization settings" }));
  await expect(page.getByRole("status").filter({ hasText: "Saved." })).toBeVisible();
  await noViolations(page, "organization settings", ".settings");
  expect((await api<{ publicBoards: string }>(page, "GET", `/orgs/${org}`)).publicBoards).toBe("admins");

  // Settings › Projects › Public demo › Public boards.
  await page.goto(`/?org=${org}&settings=projects`);
  await settled(page);
  await pressOn(page, page.getByRole("button", { name: "PUB Public demo" }));
  const section = page.getByRole("region", { name: "Public boards" });
  await expect(section.getByText("No public boards yet.")).toBeVisible();
  const form = section.getByRole("group", { name: "New public board" });
  await expect(form.getByRole("checkbox", { name: /Soon trashed item/u })).toBeVisible();
  await tabTo(page, form.getByLabel("Public board name"));
  await page.keyboard.type("Roadmap");
  await page.keyboard.press("Tab");
  await page.keyboard.type("List");
  await expect(form.getByLabel("Layout")).toHaveValue("list");
  await pressOn(page, form.getByRole("checkbox", { name: "Key" }), "Space");
  await pressOn(page, form.getByRole("checkbox", { name: "Status" }), "Space");
  await pressOn(page, form.getByRole("checkbox", { name: "Priority" }), "Space");
  for (const issue of [issues.roadmap, issues.release, issues.trashed]) {
    await pressOn(page, form.getByRole("checkbox", { name: new RegExp(`^${issue.key} `, "u") }), "Space");
  }
  // An issue trashed after the form loaded is refused and named next to the issue list.
  await api(page, "DELETE", `/orgs/${org}/issues/${issues.trashed.id}`, undefined,
    { "If-Match": `"${String(issues.trashed.version)}"`, "Idempotency-Key": crypto.randomUUID() }, 204);
  await pressOn(page, form.getByRole("button", { name: "Publish" }));
  const fieldError = form.getByRole("alert").filter({ hasText: issues.trashed.key });
  await expect(fieldError).toContainText(`${issues.trashed.key} Soon trashed item can’t be published`);
  await noViolations(page, "public board field error", ".settings");
  await pressOn(page, form.getByRole("checkbox", { name: new RegExp(`^${issues.trashed.key} `, "u") }), "Space");
  await pressOn(page, form.getByRole("button", { name: "Publish" }));
  const once = section.getByRole("status").filter({ hasText: "won’t be shown again" });
  await expect(once).toBeVisible();
  publicURL = (await once.locator("code").textContent()) ?? "";
  expect(publicURL).toMatch(new RegExp(`^${base}/p/[A-Za-z0-9_-]{43}$`, "u"));
  await expect(section.getByRole("row", { name: /Roadmap/u })).toContainText("2 issues as a list; key, priority");
  await noViolations(page, "public boards settings", ".settings");
  await pressOn(page, once.getByRole("button", { name: "Done" }));
  await expect(page.getByText(publicURL)).toHaveCount(0);

  // A fresh browser context sees exactly the two issues, their key and priority, and nothing else.
  const visit = await openPublic(browser, publicURL);
  const { visitor } = visit;
  await expect(visitor.getByRole("heading", { level: 1 })).toHaveText("Roadmap");
  const table = visitor.getByRole("table", { name: "Roadmap" });
  await expect(table.getByRole("columnheader")).toHaveText(["Title", "Key", "Priority"]);
  await expect(table.locator("tbody tr")).toHaveCount(2);
  await expect(table.locator("tbody tr").nth(0)).toHaveText(`Public roadmap item${issues.roadmap.key}High`);
  await expect(table.locator("tbody tr").nth(1)).toHaveText(`Public release date${issues.release.key}Low`);
  const text = await visitor.locator("body").innerText();
  for (const absent of ["Private unpublished plan", "Soon trashed item", "Confidential description text", "Public demo", "Workspace Owner"]) expect(text).not.toContain(absent);
  await expect(visitor.getByRole("navigation")).toHaveCount(0);
  expectAnonymous(visit.requests);
  await noViolations(visitor, "public board");
  await visit.close();

  // Even in the signed-in owner's browser the public page sends no cookie and no session request.
  const own = await page.context().newPage();
  const ownRequests: { url: string; cookie: string | undefined; authorization: string | undefined }[] = [];
  own.on("request", (request) => { void request.allHeaders().then((headers) => { ownRequests.push({ url: request.url(), cookie: headers.cookie, authorization: headers.authorization }); }); });
  await own.goto(publicURL);
  await expect(own.getByRole("heading", { level: 1 })).toHaveText("Roadmap");
  await own.close();
  expectAnonymous(ownRequests, true);

  // Revoke with the keyboard → the URL answers not found on the next request.
  await pressOn(page, section.getByRole("button", { name: "Revoke Roadmap" }));
  await expect(section.getByRole("row", { name: /Roadmap/u })).toContainText("Revoked");
  const revoked = await openPublic(browser, publicURL);
  await expect(revoked.visitor.getByRole("heading", { level: 1 })).toHaveText("Board not found");
  await noViolations(revoked.visitor, "public board not found");
  expectAnonymous(revoked.requests);
  await revoked.close();
});

test("public boards: reactivate, rotate shows a new URL once, slug, slow down, delete (V6-5, E01)", async ({ browser }) => {
  await page.goto(`/?org=${org}&settings=projects&item=${project}`);
  const section = page.getByRole("region", { name: "Public boards" });
  await section.getByRole("button", { name: "Reactivate Roadmap" }).click();
  await expect(section.getByRole("row", { name: /Roadmap/u })).toContainText("Shared");
  page.once("dialog", (dialog) => { void dialog.accept(); });
  await section.getByRole("button", { name: "Rotate link of Roadmap" }).click();
  const once = section.getByRole("status").filter({ hasText: "won’t be shown again" });
  const rotated = (await once.locator("code").textContent()) ?? "";
  expect(rotated).toMatch(/\/p\/[A-Za-z0-9_-]{43}$/u);
  expect(rotated).not.toBe(publicURL);
  await once.getByRole("button", { name: "Done" }).click();
  const old = await openPublic(browser, publicURL);
  await expect(old.visitor.getByRole("heading", { level: 1 })).toHaveText("Board not found");
  await old.close();
  const fresh = await openPublic(browser, rotated);
  await expect(fresh.visitor.getByRole("heading", { level: 1 })).toHaveText("Roadmap");
  // The rate limit answer is shown as its own state.
  await fresh.visitor.route("**/api/v1/public/boards/**", (route) => route.fulfill({ status: 429, contentType: "application/problem+json", body: "{}" }));
  await fresh.visitor.reload();
  await expect(fresh.visitor.getByRole("heading", { level: 1 })).toHaveText("Slow down");
  await noViolations(fresh.visitor, "public board slow down");
  await fresh.close();

  // A board layout served under a slug.
  const form = section.getByRole("group", { name: "New public board" });
  await form.getByLabel("Public board name").fill("Status board");
  await form.getByRole("checkbox", { name: "Labels" }).check();
  await form.getByRole("checkbox", { name: /Public roadmap item/u }).check();
  await form.getByLabel("Slug (optional)").fill("pub-status");
  await form.getByRole("button", { name: "Publish" }).click();
  await expect(section.getByRole("status").filter({ hasText: "won’t be shown again" })).toBeVisible();
  const slug = await openPublic(browser, `${base}/p/s/pub-status`);
  await expect(slug.visitor.getByRole("heading", { level: 1 })).toHaveText("Status board");
  await expect(slug.visitor.getByRole("region", { name: / 1 issues$/u })).toContainText("Public roadmap item");
  await noViolations(slug.visitor, "public board columns");
  await slug.close();
  // The same slug again is refused next to the slug field.
  await form.getByLabel("Public board name").fill("Duplicate");
  await form.getByRole("checkbox", { name: /Public release date/u }).check();
  await form.getByLabel("Slug (optional)").fill("pub-status");
  await form.getByRole("button", { name: "Publish" }).click();
  await expect(form.getByRole("alert").filter({ hasText: "That slug is already in use." })).toBeVisible();

  page.once("dialog", (dialog) => { void dialog.accept(); });
  await section.getByRole("button", { name: "Delete Status board" }).click();
  await expect(section.getByRole("row", { name: /Status board/u })).toHaveCount(0);
  const gone = await openPublic(browser, `${base}/p/s/pub-status`);
  await expect(gone.visitor.getByRole("heading", { level: 1 })).toHaveText("Board not found");
  await gone.close();
});

test("public boards hidden while the instance turns them off (V6-5, ADR 0052)", async () => {
  const other = await page.context().newPage();
  await other.route("**/api/v1/instance", async (route) => {
    const response = await route.fetch();
    await route.fulfill({ response, json: { ...await response.json() as object, publicBoardsEnabled: false } });
  });
  await other.goto(`/?org=${org}&settings=organization`);
  await expect(other.getByText("Public boards are turned off on this server")).toBeVisible();
  await expect(other.getByLabel("Who may publish public boards")).toHaveCount(0);
  await other.goto(`/?org=${org}&settings=projects&item=${project}`);
  const section = other.getByRole("region", { name: "Public boards" });
  await expect(section.getByText("You can still revoke and delete existing public boards.")).toBeVisible();
  await expect(section.getByRole("group", { name: "New public board" })).toHaveCount(0);
  await expect(section.getByRole("button", { name: "Delete Roadmap" })).toBeVisible();
  await expect(section.getByRole("button", { name: /Rotate link/u })).toHaveCount(0);
  await other.close();
});

const manifest = {
  manifestVersion: 1, id: "com.example.hello", name: "Hello plugin", publisher: "Example Publisher", version: "1.0.0",
  description: "Greets new issues.", apiVersion: 1, endpoint: "https://hello.example.com/webhooks",
  scopes: ["issues:read", "issues:write"], events: ["issue.created", "plugin.ping"],
  configSchema: { type: "object", properties: {
    greeting: { type: "string", title: "Greeting", description: "Text of the comment.", maxLength: 50 },
    tone: { type: "string", title: "Tone", enum: ["short", "long"] },
    retries: { type: "number", title: "Retries", minimum: 0, maximum: 5 },
    loud: { type: "boolean", title: "Loud" },
  }, required: ["greeting"] },
  links: [{ label: "Open in Hello", url: "https://hello.example.com/issues/{issue}?org={org}" }],
};
let installId = "";

test("keyboard-only plugin install through the review screen; token and secret shown once (V6-5, E03)", async () => {
  await page.goto(`/?org=${org}&settings=plugins`);
  await settled(page);
  await expect(page.getByText("No plugins installed.")).toBeVisible();
  const textarea = page.getByLabel("Plugin manifest (JSON)");
  const review = page.getByRole("button", { name: "Review plugin" });
  // Not JSON, then a manifest the server refuses with a field error.
  await tabTo(page, textarea);
  await page.keyboard.insertText("{ not json");
  await pressOn(page, review);
  await expect(page.getByRole("alert")).toHaveText("The manifest is not valid JSON.");
  await textarea.focus();
  await page.keyboard.press("ControlOrMeta+a");
  await page.keyboard.insertText(JSON.stringify({ ...manifest, endpoint: "http://hello.example.com/webhooks" }));
  await pressOn(page, review);
  await expect(page.getByRole("alert")).toContainText("endpoint");
  await textarea.focus();
  await page.keyboard.press("ControlOrMeta+a");
  await page.keyboard.insertText(JSON.stringify(manifest));
  await pressOn(page, review);

  const reviewed = page.getByRole("region", { name: "Review Hello plugin" });
  await expect(reviewed.getByRole("heading", { name: "Review Hello plugin" })).toBeFocused();
  for (const fact of ["Example Publisher", "com.example.hello", "hello.example.com", "issues:read", "issues:write", "issue.created", "plugin.ping",
    "Open in Hello: https://hello.example.com/issues/{issue}?org={org}"]) await expect(reviewed).toContainText(fact);
  await noViolations(page, "plugin review", ".settings");
  await pressOn(page, reviewed.getByRole("checkbox", { name: "PUB Public demo" }), "Space");
  // A radio group is one Tab stop; the arrow keys choose within it.
  await pressOn(page, reviewed.getByRole("radio", { name: /Viewer/u }), "ArrowDown");
  await expect(reviewed.getByRole("radio", { name: /Contributor/u })).toBeChecked();
  await tabTo(page, reviewed.getByLabel("Greeting"));
  await page.keyboard.type("Hello from the plugin");
  await pressOn(page, reviewed.getByRole("button", { name: "Install Hello plugin" }));
  const secrets = page.getByRole("status").filter({ hasText: "won’t be shown again" });
  await reauthIfAsked(page, secrets);
  await expect(secrets).toBeFocused();
  const [token, secret] = await secrets.locator("code").allTextContents();
  expect(token).toMatch(/^schoty_pat_/u);
  expect(secret).toMatch(/^schoty_whs_/u);
  await noViolations(page, "plugin secrets", ".settings");
  await pressOn(page, secrets.getByRole("button", { name: /^Done/u }));
  await expect(page.getByText(token ?? "")).toHaveCount(0);
  await expect(page.getByText(secret ?? "")).toHaveCount(0);

  const installs = await api<{ items: { id: string; projects: { id: string }[]; grant: string; config: object }[] }>(page, "GET", `/orgs/${org}/plugins`);
  expect(installs.items).toHaveLength(1);
  installId = installs.items[0]?.id ?? "";
  expect(installs.items[0]?.projects.map((p) => p.id)).toEqual([project]);
  expect(installs.items[0]?.grant).toBe("contributor");
  expect(installs.items[0]?.config).toEqual({ greeting: "Hello from the plugin", loud: false });
  // The token works only through its scopes and project.
  expect((await page.request.get(`/api/v1/orgs/${org}/projects/${project}`, { headers: { Authorization: `Bearer ${token ?? ""}` } })).status()).toBe(200);
  await page.reload();
  await expect(page.getByRole("row", { name: /Hello plugin/u })).toContainText("Enabled");
  await expect(page.getByText(token ?? "")).toHaveCount(0);
});

test("plugin detail: settings with server errors inline, grants, ping, deliveries, disable, links on issues (V6-5, E03)", async () => {
  await page.goto(`/?org=${org}&settings=plugins&item=${installId}`);
  const detail = page.getByRole("region", { name: "Hello plugin" });
  await expect(detail.getByText("Token schoty_pat_", { exact: false })).toBeVisible();
  // A value the browser would block is sent anyway: the server's field error appears next to the field.
  await detail.getByLabel("Retries (optional)").evaluate((input) => { input.removeAttribute("max"); });
  await detail.getByLabel("Retries (optional)").fill("9");
  await detail.getByRole("button", { name: "Save settings" }).click();
  await reauthIfAsked(page, detail.getByText("Not a valid value for this field."));
  await expect(detail.getByLabel("Retries (optional)")).toHaveAttribute("aria-invalid", "true");
  await detail.getByLabel("Retries (optional)").fill("3");
  await detail.getByLabel("Tone (optional)").selectOption("long");
  await detail.getByRole("button", { name: "Save settings" }).click();
  await expect(detail.getByRole("status").filter({ hasText: "Settings saved." })).toBeVisible();
  const saved = await api<{ config: object; version: number }>(page, "GET", `/orgs/${org}/plugins/${installId}`);
  expect(saved.config).toEqual({ greeting: "Hello from the plugin", tone: "long", retries: 3, loud: false });

  await detail.getByRole("radio", { name: /Viewer/u }).check();
  await detail.getByRole("button", { name: "Save project access" }).click();
  await expect(detail.getByRole("status").filter({ hasText: "Project access saved." })).toBeVisible();
  expect((await api<{ grant: string }>(page, "GET", `/orgs/${org}/plugins/${installId}`)).grant).toBe("viewer");

  await detail.getByRole("button", { name: "Send ping" }).click();
  await expect(detail.getByRole("table", { name: "Recent deliveries of Hello plugin" })).toContainText("Ping");
  await noViolations(page, "plugin detail", ".settings");

  // Plugin links on the issue panel: new tab, no opener or referrer, label as text, ids only.
  await page.goto(`/?org=${org}&project=${project}&issue=${issues.roadmap.key}`);
  const link = page.getByRole("link", { name: /Open in Hello/u });
  await expect(link).toHaveAttribute("target", "_blank");
  await expect(link).toHaveAttribute("rel", "noopener noreferrer");
  await expect(link).toHaveAttribute("href", `https://hello.example.com/issues/${issues.roadmap.id}?org=${org}`);
  await noViolations(page, "issue panel with plugin links", "aside.detail");

  await page.goto(`/?org=${org}&settings=plugins&item=${installId}`);
  await detail.getByRole("button", { name: "Disable Hello plugin" }).click();
  await expect(detail.getByText("Disabled: no webhooks are sent")).toBeVisible();
  await detail.getByRole("button", { name: "Enable Hello plugin" }).click();
  await expect(detail.getByRole("status").filter({ hasText: "Hello plugin is enabled." })).toBeVisible();
  page.once("dialog", (dialog) => { void dialog.accept(); });
  await detail.getByRole("button", { name: "Rotate webhook secret" }).click();
  const rotated = page.getByRole("status").filter({ hasText: "won’t be shown again" });
  await expect(rotated.locator("code")).toHaveText(/^schoty_whs_/u);
  await rotated.getByRole("button", { name: /^Done/u }).click();
});

test("keyboard-only audit log: filters, details as text, load more (V6-5, E05)", async () => {
  await page.goto(`/?org=${org}&settings=audit`);
  await settled(page);
  const section = page.getByRole("region", { name: "Audit log" });
  const rows = section.locator("tbody tr");
  await expect(rows.first()).toBeVisible();
  // More than one page of organization events exists after the earlier journeys.
  await expect(rows).toHaveCount(50);
  await pressOn(page, section.getByRole("button", { name: "Load more" }));
  await expect.poll(() => rows.count()).toBeGreaterThan(50);

  await tabTo(page, section.getByLabel("Action starts with"));
  await page.keyboard.type("plugin.");
  await page.keyboard.press("Enter");
  await expect(rows.filter({ hasText: "plugin.installed" })).toHaveCount(1);
  for (const action of await rows.locator("td:nth-child(3)").allTextContents()) expect(action).toMatch(/^plugin\./u);
  const installed = rows.filter({ hasText: "plugin.installed" });
  await expect(installed).toContainText("Workspace Owner");
  await expect(installed).toContainText("hello.example.com");
  // Details are text: the cell holds a single text block, no markup from the stored values.
  expect(await installed.locator("pre.details").evaluate((element) => element.children.length)).toBe(0);
  // Shown in the browser's time zone and locale.
  const time = installed.locator("time");
  await expect(time).toHaveText(await time.evaluate((element) => new Date(element.getAttribute("datetime") ?? "").toLocaleString()));
  await noViolations(page, "audit log", ".settings");

  // A time range in the future finds nothing.
  await section.getByLabel("From").fill("2099-01-01T12:00");
  await pressOn(page, section.getByRole("button", { name: "Apply filters" }));
  await expect(section.getByText("No events match.")).toBeVisible();
});

test("plugin uninstall needs the typed name; the audit log records it (V6-5, E03)", async () => {
  await page.goto(`/?org=${org}&settings=plugins&item=${installId}`);
  const detail = page.getByRole("region", { name: "Hello plugin" });
  const uninstall = detail.getByRole("button", { name: "Uninstall Hello plugin" });
  await expect(uninstall).toBeDisabled();
  await detail.getByLabel("Type Hello plugin to confirm").fill("Hello");
  await expect(uninstall).toBeDisabled();
  await detail.getByLabel("Type Hello plugin to confirm").fill("Hello plugin");
  await uninstall.click();
  await reauthIfAsked(page, page.getByText("No plugins installed."));
  await page.goto(`/?org=${org}&project=${project}&issue=${issues.roadmap.key}`);
  await expect(page.getByRole("textbox", { name: "Description" })).toBeVisible();
  await expect(page.getByRole("link", { name: /Open in Hello/u })).toHaveCount(0);
  const events = await api<{ items: { action: string }[] }>(page, "GET", `/orgs/${org}/audit-events?action=plugin.`);
  expect(events.items.map((e) => e.action)).toEqual(expect.arrayContaining(["plugin.installed", "plugin.uninstalled", "plugin.secret_rotated"]));
});

test("axe: every page of the app and the public page (V6-5, E05)", async ({ browser }) => {
  // Signed out: sign-in, password reset, invitation, unknown page, public not found.
  const anonymous = await browser.newContext({ baseURL: base });
  const visitor = await anonymous.newPage();
  for (const [path, name] of [["/login", "sign in"], ["/reset", "password reset"], ["/invite", "invitation"], ["/p/unknown-token", "public not found"], ["/p/s/no-such-slug", "public slug not found"]] as const) {
    await visitor.goto(path);
    await settled(visitor);
    await noViolations(visitor, name);
  }
  await anonymous.close();

  const view = (await api<{ items: { id: string; name: string; display: { layout: string } }[] }>(page, "GET", `/orgs/${org}/views`)).items;
  const board = view.find((v) => v.display.layout !== "list");
  const list = view.find((v) => v.display.layout === "list");
  const pages: [string, string][] = [
    ["/account", "account"], ["/nowhere", "page not found"],
    [`/?org=${org}`, "projects"], [`/?org=${org}&page=home`, "my work"], [`/?org=${org}&page=inbox`, "inbox"],
    [`/?org=${org}&page=approvals`, "approvals"], [`/?org=${org}&page=agents`, "agents"], [`/?org=${org}&page=dashboards`, "dashboards"],
    [`/?org=${org}&project=${project}`, "project issues"], [`/?org=${org}&project=${project}&trash=1`, "trash"],
    [`/?org=${org}&q=Public`, "search results"], [`/?org=${org}&project=${project}&issue=${issues.roadmap.key}`, "issue panel"],
    ...(board ? [[`/?org=${org}&view=${board.id}`, "board"], [`/?org=${org}&view=${board.id}&as=calendar`, "calendar"],
      [`/?org=${org}&view=${board.id}&as=timeline`, "timeline"]] as [string, string][] : []),
    ...(list ? [[`/?org=${org}&view=${list.id}`, "list view"]] as [string, string][] : []),
    [`/?org=${org}&settings=projects&item=${project}`, "project settings"],
  ];
  for (const [path, name] of pages) {
    await page.goto(path);
    await settled(page);
    await noViolations(page, name);
  }
  // Every settings section the owner (an instance administrator) sees.
  await page.goto(`/?org=${org}&settings=projects`);
  await expect(page.getByRole("navigation", { name: "Settings sections" }).getByRole("link", { name: "Audit log" })).toBeVisible();
  const sections = await page.getByRole("navigation", { name: "Settings sections" }).getByRole("link").evaluateAll((links) => links.map((l) => l.getAttribute("href") ?? ""));
  expect(sections.length).toBeGreaterThanOrEqual(16);
  for (const href of sections) {
    await page.goto(href);
    await settled(page);
    await noViolations(page, `settings ${href}`);
  }
});
