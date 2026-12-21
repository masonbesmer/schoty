import { expect, test, type Page } from "@playwright/test";
import { base, login, toDocumentEnd } from "./helpers.ts";

// QA fix run 2, batch F4 (2026-12-15): the editor, comments and attachments. A05-14 (another issue's image pasted),
// A05-15 (Attach after a description edit), A05-16 (a rule in a comment), A05-17 (Enter in a reply), A17-4 (Enter in
// Edit comment), A05-18 (pasted Markdown links), A05-19 (canonical documents from the API).
test.describe.configure({ mode: "serial", timeout: 120_000 });

const run = Date.now().toString(36).slice(-6);
/** A 2×2 PNG. */
const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAIAAAD91JpzAAAAE0lEQVR4nGP4z8DwnwGM/zMwAAAf7gP9NRsAMwAAAABJRU5ErkJggg==", "base64");

type Node = { type: string; text?: string; attrs?: Record<string, unknown>; marks?: unknown[]; content?: Node[] };
type Doc = { type: "doc"; schemaVersion: number; content: Node[] };
type Issue = { id: string; key: string; version: number; description: Doc };

async function call<T>(page: Page, method: "GET" | "POST" | "PATCH", path: string, body?: object, status = 200, ifMatch?: string): Promise<T> {
  const response = await page.request.fetch(`/api/v2${path}`, { method,
    headers: { Origin: base, ...(method === "POST" && { "Idempotency-Key": crypto.randomUUID() }), ...(ifMatch && { "If-Match": ifMatch }) }, ...(body && { data: body }) });
  expect(response.status(), `${method} ${path}: ${await response.text()}`).toBe(status);
  return await response.json() as T;
}

let workspace = "";
let project = "";
const doc = (...content: object[]) => ({ type: "doc", schemaVersion: 1, content });
const create = (page: Page, title: string) => call<Issue>(page, "POST", `/workspaces/${workspace}/issues`, { projectId: project, title }, 201);
const read = (page: Page, issue: Issue) => call<Issue>(page, "GET", `/workspaces/${workspace}/issues/${issue.id}`);
const comments = async (page: Page, issue: Issue) =>
  (await call<{ items: { id: string; body?: Doc; parentId?: string }[] }>(page, "GET", `/workspaces/${workspace}/issues/${issue.id}/comments?limit=100`)).items;
const open = async (page: Page, issue: Issue) => {
  await page.goto(`/?workspace=${workspace}&project=${project}&tab=issues&issue=${issue.key}`);
  const view = page.locator(".issue-view");
  await expect(view.getByLabel("Title")).toHaveValue(new RegExp(` ${run}$`, "u"));
  return view;
};

test.beforeAll(async ({ browser }) => {
  // Hooks keep the 30 s default; login() may wait 20 s out the sign-in limit when the suite signs in often.
  test.setTimeout(90_000);
  const page = await browser.newPage({ baseURL: base });
  await page.goto("/login");
  await login(page);
  await expect(page.getByRole("button", { name: /^Account: / }).first()).toBeAttached();
  const workspaces = (await call<{ items: { id: string; slug: string }[] }>(page, "GET", "/workspaces")).items;
  workspace = workspaces.find((item) => item.slug === "workspace")?.id ?? workspaces[0]?.id ?? "";
  project = (await call<{ id: string }>(page, "POST", `/workspaces/${workspace}/projects`,
    { slug: `f4-${run}`, key: `FQ${run.toUpperCase()}`, name: `F4 ${run}`, visibility: "private" }, 201)).id;
  await page.close();
});

test.beforeEach(async ({ page }) => {
  await page.goto("/login");
  await login(page);
});

test("A05-14: an image copied from another issue pastes as its name; the description, a comment and a new issue still save", async ({ page, context }) => {
  await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  const source = await create(page, `Source ${run}`);
  const target = await create(page, `Target ${run}`);

  // Issue A: text and an attached image in its description (Attach stores `schoty-attachment:<id>`, ADR 0108).
  let view = await open(page, source);
  const description = view.getByRole("textbox", { name: "Description" });
  await description.click();
  await page.keyboard.type(`Source text ${run}`);
  await page.keyboard.press("Enter");
  await view.locator('.description-field input[type="file"]').setInputFiles({ name: `a-shot-${run}.png`, mimeType: "image/png", buffer: PNG });
  await expect(description.locator("img.schoty-image")).toBeVisible();
  await expect.poll(async () => JSON.stringify((await read(page, source)).description)).toContain("schoty-attachment:");

  // A real copy: everything in A's description.
  await description.click();
  await page.keyboard.press("ControlOrMeta+a");
  await page.keyboard.press("ControlOrMeta+c");
  expect(await page.evaluate(async () => {
    const items = await navigator.clipboard.read();
    return items[0]?.types.includes("text/html") ? await (await items[0].getType("text/html")).text() : "";
  })).toContain("schoty-attachment:");

  // Pasted in A's own comment box, its own image stays an image and posts.
  const ownBox = view.getByRole("textbox", { name: "Add a comment" });
  await ownBox.click();
  await page.keyboard.press("ControlOrMeta+v");
  await expect(ownBox.locator("img.schoty-image")).toBeVisible();
  await view.getByRole("button", { name: "Send comment" }).click();
  await expect.poll(async () => JSON.stringify(await comments(page, source))).toContain("schoty-attachment:");

  // Issue B's description: the image becomes its file name, and typing after the paste saves.
  view = await open(page, target);
  const other = view.getByRole("textbox", { name: "Description" });
  await other.click();
  await page.keyboard.type(`My B notes ${run}. `);
  await page.keyboard.press("ControlOrMeta+v");
  await page.keyboard.type(` typed after pasting ${run}`);
  await expect(other.locator("img")).toHaveCount(0);
  await expect(other).toContainText(`a-shot-${run}.png`);
  await expect.poll(async () => JSON.stringify((await read(page, target)).description), { timeout: 15_000 }).toContain(`typed after pasting ${run}`);
  const stored = JSON.stringify((await read(page, target)).description);
  expect(stored).not.toContain('"image"');
  expect(stored).toContain(`Source text ${run}`);
  expect(stored).toContain(`a-shot-${run}.png`);
  await expect(view.getByRole("alert")).toHaveCount(0);

  // Issue B's comment box: the same paste posts.
  const box = view.getByRole("textbox", { name: "Add a comment" });
  await box.click();
  await page.keyboard.press("ControlOrMeta+v");
  await expect(box.locator("img")).toHaveCount(0);
  await view.getByRole("button", { name: "Send comment" }).click();
  await expect.poll(async () => JSON.stringify(await comments(page, target))).toContain(`a-shot-${run}.png`);
  expect(JSON.stringify(await comments(page, target))).not.toContain('"image"');

  // The New issue dialog, where no issue exists yet: the paste creates the issue.
  await page.getByRole("button", { name: /^New issue/u }).first().click();
  const dialog = page.getByRole("dialog", { name: /^New issue/u });
  await dialog.getByLabel("Title").fill(`Created ${run}`);
  await dialog.getByRole("textbox", { name: "Description" }).click();
  await page.keyboard.press("ControlOrMeta+v");
  await expect(dialog.getByRole("textbox", { name: "Description" }).locator(".image-placeholder, img")).toHaveCount(0);
  await dialog.getByRole("button", { name: "Create issue" }).click();
  await expect(dialog).toHaveCount(0);
  // Creating opens the new issue.
  await expect(page).toHaveURL(/[?&]issue=[A-Z0-9]+-\d+/u);
  const key = new URL(page.url()).searchParams.get("issue") ?? "";
  const created = await call<Issue>(page, "GET", `/workspaces/${workspace}/issues/by-key/${key}`);
  expect(created.description.content.length).toBeGreaterThan(0);
  const createdDoc = JSON.stringify(created.description);
  expect(createdDoc).toContain(`a-shot-${run}.png`);
  expect(createdDoc).not.toContain('"image"');

  // If the server still refuses the description, the alert gives the server's reason, never a guessed https one.
  view = await open(page, target);
  await view.getByRole("textbox", { name: "Description" }).click();
  await page.route("**/api/v2/workspaces/*/issues/*", (route) => route.request().method() === "PATCH"
    ? route.fulfill({ status: 422, contentType: "application/problem+json", body: JSON.stringify({ title: "Check the issue fields.", status: 422, code: "validation_failed",
      fieldErrors: [{ field: "description", code: "invalid_document", message: "It mentions someone who cannot be mentioned in this project. Remove the mention." }] }) })
    : route.continue());
  await toDocumentEnd(page);
  await page.keyboard.type(" refused");
  const alert = view.getByRole("alert").filter({ hasText: "could not be saved" });
  await expect(alert).toContainText("It mentions someone who cannot be mentioned in this project.");
  await expect(alert).not.toContainText("https");
  await page.unroute("**/api/v2/workspaces/*/issues/*");
});

test("A05-14: the server says why it refuses a document", async ({ page }) => {
  const issue = await create(page, `Refused ${run}`);
  const response = await page.request.fetch(`/api/v2/workspaces/${workspace}/issues/${issue.id}`, {
    method: "PATCH", headers: { Origin: base, "If-Match": `"${String(issue.version)}"` },
    data: { description: doc({ type: "image", attrs: { src: "schoty-attachment:0b8f6c9e-3a51-4f7e-9d0c-2f4a1b6e8c11" } }) },
  });
  expect(response.status()).toBe(422);
  const problem = await response.json() as { fieldErrors: { field: string; code: string; message?: string }[] };
  expect(problem.fieldErrors[0]).toMatchObject({ field: "description", code: "invalid_document" });
  expect(problem.fieldErrors[0]?.message).toContain("not attached to this issue");
});

test("A05-15: Attach in the comment box works right after a description edit", async ({ page }) => {
  const issue = await create(page, `Attach ${run}`);
  const view = await open(page, issue);
  await view.getByRole("textbox", { name: "Description" }).click();
  await page.keyboard.type(`Edited first ${run}`);
  await expect(view.getByRole("status").filter({ hasText: /^Saved$/u })).toBeVisible();
  await page.keyboard.type(" and once more");
  // The save that leaving the description starts is slow, so the upload starts while it runs.
  await page.route("**/api/v2/workspaces/*/issues/*", async (route) => {
    if (route.request().method() === "PATCH") await new Promise((resolve) => setTimeout(resolve, 1500));
    await route.continue();
  });
  const box = view.getByRole("textbox", { name: "Add a comment" });
  await box.click();
  await view.locator('form.composer input[type="file"]').setInputFiles({ name: `after-edit-${run}.png`, mimeType: "image/png", buffer: PNG });
  await expect(box.locator("img.schoty-image")).toBeVisible();
  await expect(view.getByRole("alert").filter({ hasText: "changed since it was loaded" })).toHaveCount(0);
  await page.unroute("**/api/v2/workspaces/*/issues/*");
  await view.getByRole("button", { name: "Send comment" }).click();
  await expect.poll(async () => JSON.stringify(await comments(page, issue))).toContain("schoty-attachment:");
  expect(JSON.stringify((await read(page, issue)).description)).toContain("and once more");
});

test("A05-16, A05-17, A17-4: a rule shows in the feed, Enter sends a reply and saves an edit", async ({ page }) => {
  const issue = await create(page, `Comments ${run}`);
  const view = await open(page, issue);

  // A05-16: "---" typed at the start becomes a rule, which the feed draws.
  await view.getByRole("textbox", { name: "Add a comment" }).click();
  await page.keyboard.type("---");
  await page.keyboard.type(`below the rule ${run}`);
  await page.keyboard.press("Enter");
  const entry = view.locator(".entry.comment").filter({ hasText: `below the rule ${run}` });
  await expect(entry.locator("hr")).toBeVisible();
  await expect(entry).not.toContainText("Unsupported content");

  // A05-17: Enter in a reply box sends the reply.
  await entry.hover();
  await entry.getByRole("button", { name: "Reply to You" }).click();
  const reply = view.getByRole("textbox", { name: "Reply to You" });
  await expect(reply).toBeFocused();
  await page.keyboard.type(`a reply ${run}`);
  await page.keyboard.press("Enter");
  await expect(entry.getByRole("list", { name: "Replies to You" })).toContainText(`a reply ${run}`);
  await expect.poll(async () => (await comments(page, issue)).length).toBe(1);

  // A17-4: in Edit comment, Shift+Enter breaks the line and Enter saves; no empty paragraph is stored after the text.
  await entry.locator(":scope > .comment-actions").getByRole("button", { name: /^More actions/u }).click();
  await page.getByRole("menuitem", { name: "Edit" }).click();
  const editing = page.getByRole("dialog", { name: "Edit comment" });
  // The caret starts after the text, so no key moves it there first.
  await expect(editing.getByRole("textbox", { name: "Comment" })).toBeFocused();
  await page.keyboard.press("Shift+Enter");
  await page.keyboard.type(`second line ${run}`);
  await page.keyboard.press("Enter");
  await expect(editing).toHaveCount(0);
  await expect(entry).toContainText(`second line ${run}`);
  const body = (await comments(page, issue)).find((item) => JSON.stringify(item.body).includes(`second line ${run}`))?.body;
  const last = body?.content.at(-1);
  expect(last?.type).toBe("paragraph");
  expect(last?.content?.at(-1)?.text).toBe(`second line ${run}`);
});

test("A05-18: pasted Markdown links with other addresses stay as typed", async ({ page }) => {
  const issue = await create(page, `Markdown ${run}`);
  const view = await open(page, issue);
  const description = view.getByRole("textbox", { name: "Description" });
  await description.click();
  const paste = (text: string) => description.evaluate((element, value) => {
    const data = new DataTransfer();
    data.setData("text/plain", value);
    element.dispatchEvent(new ClipboardEvent("paste", { clipboardData: data, bubbles: true, cancelable: true }));
  }, text);
  await paste("Get it from [the mirror](ftp://files.example.com/a.tgz) today\n\nClick [here](javascript:alert(1)) please, or **see** [docs](https://example.test/a_(b))");
  await expect(description.locator("strong")).toHaveText("see");
  const text = async () => JSON.stringify((await read(page, issue)).description);
  await expect.poll(text, { timeout: 15_000 }).toContain("please, or ");
  const stored = (await read(page, issue)).description;
  const plain = stored.content.map((node) => (node.content ?? []).map((child) => child.text ?? "").join("")).join("\n");
  expect(plain).toContain("Get it from [the mirror](ftp://files.example.com/a.tgz) today");
  expect(plain).toContain("Click [here](javascript:alert(1)) please, or see docs");
  expect(JSON.stringify(stored)).toContain('"href":"https://example.test/a_(b)"');
  expect(JSON.stringify(stored)).not.toContain('"href":"javascript');
});

test("A05-19: the server stores an API client's document in canonical form", async ({ page }) => {
  const issue = await create(page, `Canonical ${run}`);
  const saved = await call<Issue>(page, "PATCH", `/workspaces/${workspace}/issues/${issue.id}`,
    { description: doc({ type: "paragraph", attrs: { textAlign: "left" }, content: [{ type: "text", text: "left", marks: [] }] }) }, 200, `"${String(issue.version)}"`);
  expect(saved.description).toEqual(doc({ type: "paragraph", content: [{ type: "text", text: "left" }] }));
});
