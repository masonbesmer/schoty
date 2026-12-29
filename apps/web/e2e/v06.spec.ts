import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Browser, type Locator, type Page } from "@playwright/test";
import { base, login, ownerPassword } from "./helpers.ts";

// v0.6 journeys (docs/18-v0.6.md, V6-5): public boards, plugins, audit log, accessibility.
// Runs after the v0.5 journeys; the stack enables SCHOTY_PUBLIC_BOARDS for the browser run.
// Keyboard-only journeys Tab through whole settings pages, so they get more time.
test.describe.configure({ mode: "serial", timeout: 120_000 });

const wcag = ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"];

async function noViolations(page: Page, name: string, include?: string) {
  const builder = new AxeBuilder({ page }).withTags(wcag);
  const result = await (include ? builder.include(include) : builder).analyze();
  const summary = result.violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(" ")).slice(0, 3).join(" | ")}`);
  expect(summary, `${name} accessibility violations`).toEqual([]);
}

/** Waits until the page has a heading and nothing reports that it is loading. */
async function settled(page: Page) {
  await expect(page.locator("h1:visible").first()).toBeVisible();
  await expect(page.getByRole("status").filter({ hasText: /Loading|Connecting/u })).toHaveCount(0);
}

async function api<T>(page: Page, method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE", path: string, body?: object, headers: Record<string, string> = {}, status = 200): Promise<T> {
  const response = await page.request.fetch(`/api/v4${path}`, { method, headers: { Origin: base, ...headers }, ...(body && { data: body }) });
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
let workspace = "";
let project = "";
let issues: Record<"roadmap" | "release" | "hidden" | "trashed", Issue>;
let publicURL = "";
let workspaceName = "";

test.beforeAll(async ({ browser }) => {
  page = await (await browser.newContext({ baseURL: base, viewport: { width: 1280, height: 900 } })).newPage();
  await page.goto("/login");
  await login(page);
  await expect(page.getByRole("button", { name: "Account: Workspace Owner" })).toBeVisible();
  const workspaces = await api<{ items: { id: string; slug: string }[] }>(page, "GET", "/workspaces");
  workspace = workspaces.items.find((item) => item.slug === "workspace")?.id ?? workspaces.items[0]?.id ?? "";
  workspaceName = (await api<{ name: string }>(page, "GET", `/workspaces/${workspace}`)).name;
  project = (await api<{ id: string }>(page, "POST", `/workspaces/${workspace}/projects`, { slug: "public-demo", key: "PUB", name: "Public demo" }, {}, 201)).id;
  const create = (title: string, extra: object = {}) => api<Issue>(page, "POST", `/workspaces/${workspace}/issues`,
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

/** Everything a page sends: request URLs (recorded synchronously), header promises, sockets, public API bodies. */
function record(target: Page) {
  const requests: { url: string; headers: Promise<Record<string, string>> }[] = [];
  const sockets: string[] = [];
  const boards: Promise<unknown>[] = [];
  target.on("request", (request) => { requests.push({ url: request.url(), headers: request.allHeaders() }); });
  target.on("websocket", (socket) => { sockets.push(socket.url()); });
  target.on("response", (response) => {
    if (new URL(response.url()).pathname.startsWith("/api/v4/public/boards/") && response.ok()) boards.push(response.json());
  });
  return { requests, sockets, boards };
}
type Recording = ReturnType<typeof record>;

/** Opens a public URL in a fresh context (no cookies) and records what it sends. */
async function openPublic(browser: Browser, url: string) {
  const context = await browser.newContext();
  const visitor = await context.newPage();
  const recording = record(visitor);
  await visitor.goto(url);
  await settled(visitor);
  await visitor.waitForLoadState("networkidle");
  return { visitor, recording, close: () => context.close() };
}

/**
 * No request of a public page reaches an authenticated API, the event stream or a socket,
 * or sends credentials. In a signed-in browser the navigation and assets carry the cookie;
 * the API call must not.
 */
async function expectAnonymous({ requests, sockets }: Recording, apiOnly = false) {
  expect(requests.length).toBeGreaterThan(0);
  expect(sockets, "no realtime socket").toEqual([]);
  for (const request of requests) {
    const path = new URL(request.url).pathname;
    expect(path, "no event stream").not.toBe("/api/v4/events");
    expect(path, "only the public API").not.toMatch(/^\/api\/v1\/(?!public\/)/u);
    expect(path).not.toMatch(/^\/mcp/u);
    const headers = await request.headers;
    if (!apiOnly || path.startsWith("/api/")) expect(headers.cookie, `cookie on ${path}`).toBeUndefined();
    expect(headers.authorization).toBeUndefined();
  }
  expect(requests.some((request) => new URL(request.url).pathname.startsWith("/api/v4/public/boards/"))).toBe(true);
}

/** The public API answer has exactly the board keys, and each issue the title plus the chosen fields. */
async function expectProjection(recording: Recording, fields: string[]) {
  expect(recording.boards.length).toBeGreaterThan(0);
  const body = await recording.boards[0] as { name: string; workspaceName: string; layout: string; fields: string[]; issues: object[] };
  expect(Object.keys(body).sort()).toEqual(["fields", "issues", "layout", "name", "workspaceName"]);
  expect(body.issues.length).toBeGreaterThan(0);
  for (const issue of body.issues) expect(Object.keys(issue).sort()).toEqual(["title", ...fields].sort());
  return body;
}

test("keyboard-only publishing: two issues, two fields; public page shows exactly those; revoke → not found (V6-5, E01)", async ({ browser }) => {
  // Settings › Workspace: allow owners and admins to publish.
  await page.goto(`/?workspace=${workspace}&settings=workspace`);
  await settled(page);
  const setting = page.getByLabel("Who may publish public boards");
  await tabTo(page, setting);
  await page.keyboard.type("Workspace owners");
  await expect(setting).toHaveValue("admins");
  await pressOn(page, page.getByRole("button", { name: "Save workspace settings" }));
  await reauthIfAsked(page, page.getByRole("status").filter({ hasText: "Saved." }));
  await noViolations(page, "workspace settings", ".settings");
  expect((await api<{ publicBoards: string }>(page, "GET", `/workspaces/${workspace}`)).publicBoards).toBe("admins");

  // Settings › Projects › Public demo › Public boards.
  await page.goto(`/?workspace=${workspace}&settings=projects`);
  await settled(page);
  // Projects to open are links; a project's settings show one group at a time (Laws of UX: Jakob's law, Hick's law).
  await pressOn(page, page.getByRole("navigation", { name: "Managed projects" }).getByRole("link", { name: "PUB Public demo" }));
  await page.getByRole("navigation", { name: "Project settings" }).getByRole("link", { name: "Public boards", exact: true }).click();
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
  await api(page, "DELETE", `/workspaces/${workspace}/issues/${issues.trashed.id}`, undefined,
    { "If-Match": `"${String(issues.trashed.version)}"`, "Idempotency-Key": crypto.randomUUID() }, 204);
  await pressOn(page, form.getByRole("button", { name: "Publish" }));
  const fieldError = form.getByRole("alert").filter({ hasText: issues.trashed.key });
  await expect(fieldError).toContainText(`${issues.trashed.key} Soon trashed item can’t be published`);
  await noViolations(page, "public board field error", ".settings");
  await pressOn(page, form.getByRole("checkbox", { name: new RegExp(`^${issues.trashed.key} `, "u") }), "Space");
  await pressOn(page, form.getByRole("button", { name: "Publish" }));
  const once = section.getByRole("status").filter({ hasText: "won’t be shown again" });
  await reauthIfAsked(page, once);
  await expect(once).toBeFocused();
  publicURL = (await once.locator("code").textContent()) ?? "";
  expect(publicURL).toMatch(new RegExp(`^${base}/p/schoty_pub_[A-Za-z0-9_-]{43}$`, "u"));
  await expect(section.getByRole("row", { name: /Roadmap/u })).toContainText("2 issues as a list; Key, Priority");
  await noViolations(page, "public boards settings", ".settings");
  await pressOn(page, once.getByRole("button", { name: "Done" }));
  await expect(page.getByText(publicURL)).toHaveCount(0);
  await expect(section.getByRole("heading", { name: "Public boards" })).toBeFocused();

  // A fresh browser context sees exactly the two issues, their key and priority, and nothing else.
  const visit = await openPublic(browser, publicURL);
  const { visitor } = visit;
  await expect(visitor.getByRole("heading", { level: 1 })).toHaveText("Roadmap");
  await expect(visitor.getByText(`Published by ${workspaceName}`)).toBeVisible();
  const table = visitor.getByRole("table", { name: "Roadmap" });
  await expect(table.getByRole("columnheader")).toHaveText(["Title", "Key", "Priority"]);
  await expect(table.locator("tbody tr")).toHaveCount(2);
  await expect(table.locator("tbody tr").nth(0)).toHaveText(`Public roadmap item${issues.roadmap.key}High`);
  await expect(table.locator("tbody tr").nth(1)).toHaveText(`Public release date${issues.release.key}Low`);
  const text = await visitor.locator("body").innerText();
  for (const absent of ["Private unpublished plan", "Soon trashed item", "Confidential description text", "Public demo", "Workspace Owner"]) expect(text).not.toContain(absent);
  await expect(visitor.getByRole("navigation")).toHaveCount(0);
  await expectAnonymous(visit.recording);
  const listBody = await expectProjection(visit.recording, ["key", "priority"]);
  expect(listBody).toEqual({ name: "Roadmap", workspaceName: workspaceName, layout: "list", fields: ["key", "priority"], issues: [
    { title: "Public roadmap item", key: issues.roadmap.key, priority: "high" }, { title: "Public release date", key: issues.release.key, priority: "low" }] });
  await noViolations(visitor, "public board");
  await visit.close();

  // Even in the signed-in owner's browser the public page sends no cookie and no session request.
  const own = await page.context().newPage();
  const ownRecording = record(own);
  await own.goto(publicURL);
  await expect(own.getByRole("heading", { level: 1 })).toHaveText("Roadmap");
  await own.waitForLoadState("networkidle");
  await expectAnonymous(ownRecording, true);
  await own.close();

  // Revoke with the keyboard (it waits in the row's "…" menu) → the URL answers not found on the next request.
  await pressOn(page, section.getByRole("button", { name: "More actions for Roadmap" }));
  await page.getByRole("menu", { name: "More actions for Roadmap" }).getByRole("menuitem", { name: "Revoke" }).focus();
  await page.keyboard.press("Enter");
  await expect(section.getByRole("row", { name: /Roadmap/u })).toContainText("Revoked");
  const revoked = await openPublic(browser, publicURL);
  await expect(revoked.visitor.getByRole("heading", { level: 1 })).toHaveText("Board not found");
  await noViolations(revoked.visitor, "public board not found");
  await expectAnonymous(revoked.recording);
  await revoked.close();
});

test("public boards: reactivate, rotate shows a new URL once, slug, slow down, delete (V6-5, E01)", async ({ browser }) => {
  await page.goto(`/?workspace=${workspace}&settings=projects&item=${project}`);
  await page.getByRole("navigation", { name: "Project settings" }).getByRole("link", { name: "Public boards", exact: true }).click();
  const section = page.getByRole("region", { name: "Public boards" });
  const more = section.getByRole("button", { name: "More actions for Roadmap" });
  const menu = page.getByRole("menu", { name: "More actions for Roadmap" });
  await more.click();
  await menu.getByRole("menuitem", { name: "Reactivate" }).click();
  await reauthIfAsked(page, section.getByRole("row", { name: /Roadmap/u }).getByRole("cell", { name: "Shared", exact: true }));
  await more.click();
  await menu.getByRole("menuitem", { name: "Rotate link" }).click();
  await page.getByRole("dialog").getByRole("button", { name: "Rotate link", exact: true }).click();
  const once = section.getByRole("status").filter({ hasText: "won’t be shown again" });
  await reauthIfAsked(page, once);
  const rotated = (await once.locator("code").textContent()) ?? "";
  expect(rotated).toMatch(/\/p\/schoty_pub_[A-Za-z0-9_-]{43}$/u);
  expect(rotated).not.toBe(publicURL);
  await once.getByRole("button", { name: "Done" }).click();
  const old = await openPublic(browser, publicURL);
  await expect(old.visitor.getByRole("heading", { level: 1 })).toHaveText("Board not found");
  await old.close();
  const fresh = await openPublic(browser, rotated);
  await expect(fresh.visitor.getByRole("heading", { level: 1 })).toHaveText("Roadmap");
  // The rate limit answer is shown as its own state.
  await fresh.visitor.route("**/api/v4/public/boards/**", (route) => route.fulfill({ status: 429, contentType: "application/problem+json", body: "{}" }));
  await fresh.visitor.reload();
  await expect(fresh.visitor.getByRole("heading", { level: 1 })).toHaveText("Slow down");
  await noViolations(fresh.visitor, "public board slow down");
  await fresh.close();

  // A board layout served under a slug.
  const form = section.getByRole("group", { name: "New public board" });
  await form.getByLabel("Public board name").fill("Status board");
  await form.getByRole("checkbox", { name: "Priority" }).check();
  await form.getByRole("checkbox", { name: /Public roadmap item/u }).check();
  await form.getByLabel("Slug (optional)").fill("pub-status");
  await form.getByRole("button", { name: "Publish" }).click();
  await reauthIfAsked(page, section.getByRole("status").filter({ hasText: "won’t be shown again" }));
  const slug = await openPublic(browser, `${base}/p/s/pub-status`);
  await expect(slug.visitor.getByRole("heading", { level: 1 })).toHaveText("Status board");
  await expect(slug.visitor.getByRole("region", { name: / 1 issue$/u })).toContainText("Public roadmap item");
  await expectAnonymous(slug.recording);
  const boardBody = await expectProjection(slug.recording, ["status", "priority"]);
  expect([boardBody.layout, boardBody.fields]).toEqual(["board", ["status", "priority"]]);
  await noViolations(slug.visitor, "public board columns");
  await slug.close();
  // The same slug again is refused next to the slug field.
  await form.getByLabel("Public board name").fill("Duplicate");
  await form.getByRole("checkbox", { name: /Public release date/u }).check();
  await form.getByLabel("Slug (optional)").fill("pub-status");
  await form.getByRole("button", { name: "Publish" }).click();
  await expect(form.getByRole("alert").filter({ hasText: "That slug is already in use." })).toBeVisible();

  await section.getByRole("button", { name: "More actions for Status board" }).click();
  await page.getByRole("menu", { name: "More actions for Status board" }).getByRole("menuitem", { name: "Delete…" }).click();
  await page.getByRole("dialog").getByRole("button", { name: "Delete", exact: true }).click();
  await expect(section.getByRole("row", { name: /Status board/u })).toHaveCount(0);
  const gone = await openPublic(browser, `${base}/p/s/pub-status`);
  await expect(gone.visitor.getByRole("heading", { level: 1 })).toHaveText("Board not found");
  await gone.close();
});

test("public boards hidden while the instance turns them off (V6-5, ADR 0052)", async () => {
  const other = await page.context().newPage();
  await other.route("**/api/v4/instance", async (route) => {
    const response = await route.fetch();
    await route.fulfill({ response, json: { ...await response.json() as object, publicBoardsEnabled: false } });
  });
  await other.goto(`/?workspace=${workspace}&settings=workspace`);
  await expect(other.getByText("Public boards are turned off on this server")).toBeVisible();
  await expect(other.getByLabel("Who may publish public boards")).toHaveCount(0);
  await other.goto(`/?workspace=${workspace}&settings=projects&item=${project}`);
  await other.getByRole("navigation", { name: "Project settings" }).getByRole("link", { name: "Public boards", exact: true }).click();
  const section = other.getByRole("region", { name: "Public boards" });
  await expect(section.getByText("You can still revoke and delete existing public boards.")).toBeVisible();
  await expect(section.getByRole("group", { name: "New public board" })).toHaveCount(0);
  await section.getByRole("button", { name: "More actions for Roadmap" }).click();
  const menu = other.getByRole("menu", { name: "More actions for Roadmap" });
  await expect(menu.getByRole("menuitem", { name: "Delete…" })).toBeVisible();
  await expect(menu.getByRole("menuitem", { name: /Rotate link/u })).toHaveCount(0);
  await other.keyboard.press("Escape");
  await other.close();
});

const manifest = {
  manifestVersion: 1, id: "com.example.hello", name: "Hello plugin", publisher: "Example Publisher", version: "1.0.0",
  description: "Greets new issues.", apiVersion: 4, endpoint: "https://hello.example.com/webhooks",
  scopes: ["issues:read", "issues:write"], events: ["issue.created", "plugin.ping"],
  configSchema: { type: "object", properties: {
    greeting: { type: "string", title: "Greeting", description: "Text of the comment.", maxLength: 50 },
    tone: { type: "string", title: "Tone", enum: ["short", "long"] },
    retries: { type: "number", title: "Retries", minimum: 0, maximum: 5 },
    loud: { type: "boolean", title: "Loud" },
  }, required: ["greeting"] },
  links: [{ label: "Open in Hello", url: "https://hello.example.com/issues/{issue}?workspace={workspace}" }],
};
let installId = "";

test("keyboard-only plugin install through the review screen; token and secret shown once (V6-5, E03)", async () => {
  await page.goto(`/?workspace=${workspace}&settings=plugins`);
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
  await expect(page.getByRole("alert")).toContainText("Endpoint");
  await textarea.focus();
  await page.keyboard.press("ControlOrMeta+a");
  await page.keyboard.insertText(JSON.stringify(manifest));
  await pressOn(page, review);

  const reviewed = page.getByRole("region", { name: "Review Hello plugin" });
  await expect(reviewed.getByRole("heading", { name: "Review Hello plugin" })).toBeFocused();
  // Cancel returns to the manifest field, which keeps what was pasted; review again.
  await pressOn(page, reviewed.getByRole("button", { name: "Cancel" }));
  await expect(page.getByLabel("Plugin manifest (JSON)")).toBeFocused();
  await expect(page.getByLabel("Plugin manifest (JSON)")).toHaveValue(JSON.stringify(manifest));
  await pressOn(page, page.getByRole("button", { name: "Review plugin" }));
  await expect(reviewed.getByRole("heading", { name: "Review Hello plugin" })).toBeFocused();
  for (const fact of ["Example Publisher", "com.example.hello", "hello.example.com", "issues:read", "issues:write", "issue.created", "plugin.ping",
    "Open in Hello: https://hello.example.com/issues/{issue}?workspace={workspace}"]) await expect(reviewed).toContainText(fact);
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
  await expect(page.getByRole("heading", { name: "Hello plugin", level: 3 })).toBeFocused();
  await expect(page.getByText(token ?? "")).toHaveCount(0);
  await expect(page.getByText(secret ?? "")).toHaveCount(0);

  const installs = await api<{ items: { id: string; projects: { id: string }[]; grant: string; config: object }[] }>(page, "GET", `/workspaces/${workspace}/plugins`);
  expect(installs.items).toHaveLength(1);
  installId = installs.items[0]?.id ?? "";
  expect(installs.items[0]?.projects.map((p) => p.id)).toEqual([project]);
  expect(installs.items[0]?.grant).toBe("contributor");
  expect(installs.items[0]?.config).toEqual({ greeting: "Hello from the plugin", loud: false });
  // The token works only through its scopes and project.
  const bearer = { headers: { Authorization: `Bearer ${token ?? ""}` } };
  expect((await page.request.get(`/api/v4/workspaces/${workspace}/projects/${project}`, bearer)).status()).toBe(200);
  const ungranted = (await api<{ items: { id: string; key: string }[] }>(page, "GET", `/workspaces/${workspace}/projects`)).items.find((p) => p.key === "START")?.id ?? "";
  expect(ungranted).not.toBe("");
  expect((await page.request.get(`/api/v4/workspaces/${workspace}/projects/${ungranted}`, bearer)).status()).toBe(404);
  await page.reload();
  await expect(page.getByRole("row", { name: /Hello plugin/u })).toContainText("Enabled");
  await expect(page.getByText(token ?? "")).toHaveCount(0);
});

test("plugin detail: settings with server errors inline, grants, ping, deliveries, disable, links on issues (V6-5, E03)", async () => {
  await page.goto(`/?workspace=${workspace}&settings=plugins&item=${installId}`);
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
  const saved = await api<{ config: object; version: number }>(page, "GET", `/workspaces/${workspace}/plugins/${installId}`);
  expect(saved.config).toEqual({ greeting: "Hello from the plugin", tone: "long", retries: 3, loud: false });

  await detail.getByRole("radio", { name: /Viewer/u }).check();
  await detail.getByRole("button", { name: "Save project access" }).click();
  await expect(detail.getByRole("status").filter({ hasText: "Project access saved." })).toBeVisible();
  expect((await api<{ grant: string }>(page, "GET", `/workspaces/${workspace}/plugins/${installId}`)).grant).toBe("viewer");

  await detail.getByRole("button", { name: "Send ping" }).click();
  await expect(detail.getByRole("table", { name: "Recent deliveries of Hello plugin" })).toContainText("Ping");
  await noViolations(page, "plugin detail", ".settings");

  // Plugin links in the issue view: new tab, no opener or referrer, label as text, ids only.
  await page.goto(`/?workspace=${workspace}&project=${project}&tab=issues&issue=${issues.roadmap.key}`);
  const link = page.getByRole("link", { name: /Open in Hello/u });
  await expect(link).toHaveAttribute("target", "_blank");
  await expect(link).toHaveAttribute("rel", "noopener noreferrer");
  await expect(link).toHaveAttribute("href", `https://hello.example.com/issues/${issues.roadmap.id}?workspace=${workspace}`);
  await noViolations(page, "issue view with plugin links", ".issue-view");

  await page.goto(`/?workspace=${workspace}&settings=plugins&item=${installId}`);
  await detail.getByRole("button", { name: "Disable Hello plugin" }).click();
  await reauthIfAsked(page, detail.getByText("Disabled: no webhooks are sent"));
  await detail.getByRole("button", { name: "Enable Hello plugin" }).click();
  await reauthIfAsked(page, detail.getByRole("status").filter({ hasText: "Hello plugin is enabled." }));
  await detail.getByRole("button", { name: "Rotate webhook secret" }).click();
  await page.getByRole("dialog").getByRole("button", { name: "Rotate secret", exact: true }).click();
  const rotated = page.getByRole("status").filter({ hasText: "won’t be shown again" });
  await reauthIfAsked(page, rotated);
  await expect(rotated).toBeFocused();
  await expect(rotated.locator("code")).toHaveText(/^schoty_whs_/u);
  await rotated.getByRole("button", { name: /^Done/u }).click();
  // Focus returns to the control that opened the secret.
  await expect(detail.getByRole("button", { name: "Rotate webhook secret" })).toBeFocused();
});

test("keyboard-only audit log: filters, details as text, load more (V6-5, E05)", async () => {
  await page.goto(`/?workspace=${workspace}&settings=audit`);
  await settled(page);
  const section = page.getByRole("region", { name: "Audit log" });
  const rows = section.locator("tbody tr");
  await expect(rows.first()).toBeVisible();
  // More than one page of publication events: rename the Roadmap board 55 times.
  const pubs = `/workspaces/${workspace}/projects/${project}/publications`;
  type Pub = { id: string; name: string; version: number; layout: string; fields: string[]; issueIds: string[]; indexable: boolean; active: boolean };
  let roadmap: Pub | undefined = (await api<{ items: Pub[] }>(page, "GET", pubs)).items.find((item) => item.name === "Roadmap");
  if (!roadmap) throw new Error("Roadmap publication missing");
  for (let i = 1; i <= 55; i++) {
    const { id, version, layout, fields, issueIds, indexable, active }: Pub = roadmap;
    roadmap = await api<Pub>(page, "PUT", `${pubs}/${id}`, { name: `Roadmap ${String(i)}`, layout, fields, issueIds, indexable, active, slug: null },
      { "If-Match": `"${String(version)}"` });
  }
  const total = (await api<{ items: unknown[] }>(page, "GET", `/workspaces/${workspace}/audit-events?action=publication.&limit=200`)).items.length;
  expect(total).toBeGreaterThan(55);
  const actionFilter = section.getByLabel("Action starts with");
  await tabTo(page, actionFilter);
  await page.keyboard.type("publication.");
  await page.keyboard.press("Enter");
  await expect(rows).toHaveCount(50);
  await pressOn(page, section.getByRole("button", { name: "Load more" }));
  await expect(rows).toHaveCount(Math.min(total, 100));
  for (const action of await rows.locator("td:nth-child(3)").allTextContents()) expect(action).toMatch(/^publication\./u);

  await actionFilter.focus();
  await page.keyboard.press("ControlOrMeta+a");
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
  await expect(time).toHaveText(await time.evaluate((element) => new Date(element.getAttribute("datetime") ?? "").toLocaleString(undefined, { dateStyle: "medium", timeStyle: "medium" })));
  await noViolations(page, "audit log", ".settings");

  // A time range in the future finds nothing.
  await section.getByLabel("From").fill("2099-01-01T12:00");
  await pressOn(page, section.getByRole("button", { name: "Apply filters" }));
  await expect(section.getByText("No events match these filters.", { exact: false })).toBeVisible();
});

test("plugin uninstall needs the typed name; the audit log records it (V6-5, E03)", async () => {
  await page.goto(`/?workspace=${workspace}&settings=plugins&item=${installId}`);
  const detail = page.getByRole("region", { name: "Hello plugin" });
  const uninstall = detail.getByRole("button", { name: "Uninstall Hello plugin" });
  await expect(uninstall).toBeDisabled();
  await detail.getByLabel("Type Hello plugin to confirm").fill("Hello");
  await expect(uninstall).toBeDisabled();
  await detail.getByLabel("Type Hello plugin to confirm").fill("Hello plugin");
  await uninstall.click();
  await reauthIfAsked(page, page.getByText("No plugins installed."));
  await expect(page.getByRole("heading", { name: "Plugins", level: 2 })).toBeFocused();
  await page.goto(`/?workspace=${workspace}&project=${project}&tab=issues&issue=${issues.roadmap.key}`);
  await expect(page.locator(".issue-view .description-field")).toContainText("Confidential description text");
  await expect(page.getByRole("link", { name: /Open in Hello/u })).toHaveCount(0);
  const events = await api<{ items: { action: string }[] }>(page, "GET", `/workspaces/${workspace}/audit-events?action=plugin.`);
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

  const view = (await api<{ items: { id: string; name: string; display: { layout: string } }[] }>(page, "GET", `/workspaces/${workspace}/views`)).items;
  const board = view.find((v) => v.display.layout !== "list");
  const list = view.find((v) => v.display.layout === "list");
  const pages: [string, string][] = [
    ["/account", "account"], ["/nowhere", "page not found"],
    [`/?workspace=${workspace}`, "projects"], [`/?workspace=${workspace}&page=home`, "my work"], [`/?workspace=${workspace}&page=inbox`, "inbox"],
    [`/?workspace=${workspace}&page=approvals`, "approvals"], [`/?workspace=${workspace}&page=agents`, "agents"], [`/?workspace=${workspace}&page=dashboards`, "dashboards"],
    [`/?workspace=${workspace}&project=${project}&tab=issues`, "project issues"], [`/?workspace=${workspace}&project=${project}&trash=1`, "trash"],
    [`/?workspace=${workspace}&q=Public`, "search results"], [`/?workspace=${workspace}&project=${project}&tab=issues&issue=${issues.roadmap.key}`, "issue panel"],
    ...(board ? [[`/?workspace=${workspace}&view=${board.id}`, "board"], [`/?workspace=${workspace}&view=${board.id}&as=calendar`, "calendar"],
      [`/?workspace=${workspace}&view=${board.id}&as=timeline`, "timeline"]] as [string, string][] : []),
    ...(list ? [[`/?workspace=${workspace}&view=${list.id}`, "list view"]] as [string, string][] : []),
    [`/?workspace=${workspace}&settings=projects&item=${project}`, "project settings"],
  ];
  for (const [path, name] of pages) {
    await page.goto(path);
    await settled(page);
    await noViolations(page, name);
  }
  // Every settings section the owner (an instance administrator) sees.
  await page.goto(`/?workspace=${workspace}&settings=projects`);
  await expect(page.getByRole("navigation", { name: "Settings sections" }).getByRole("link", { name: "Audit log" })).toBeVisible();
  const sections = await page.getByRole("navigation", { name: "Settings sections" }).getByRole("link").evaluateAll((links) => links.map((l) => l.getAttribute("href") ?? ""));
  expect(sections.length).toBeGreaterThanOrEqual(15); // Teams went in 2.0 (ADR 0083)
  for (const href of sections) {
    await page.goto(href);
    await settled(page);
    await noViolations(page, `settings ${href}`);
  }
});
