import { expect, test, type Page } from "@playwright/test";
import { base, login } from "./helpers.ts";

// Proposals from the 2026-12-14 QA run, batch P4: "@" suggestions (A09-4), images in text (A05-11, A05-12), pasted
// Markdown (A05-13), Attach in comments and thumbnails (A17-20), typed issue keys and comment search (A17-13).
test.describe.configure({ mode: "serial", timeout: 120_000 });

const run = Date.now().toString(36).slice(-6);
/** A 2×2 PNG. */
const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAIAAAD91JpzAAAAE0lEQVR4nGP4z8DwnwGM/zMwAAAf7gP9NRsAMwAAAABJRU5ErkJggg==", "base64");

async function call<T>(page: Page, method: "GET" | "POST" | "PATCH", path: string, body?: object, status = 200, ifMatch?: string): Promise<T> {
  const response = await page.request.fetch(`/api/v2${path}`, { method,
    headers: { Origin: base, ...(method === "POST" && { "Idempotency-Key": crypto.randomUUID() }), ...(ifMatch && { "If-Match": ifMatch }) }, ...(body && { data: body }) });
  expect(response.status(), `${method} ${path}: ${await response.text()}`).toBe(status);
  return await response.json() as T;
}

type Issue = { id: string; key: string; version: number };
let workspace = "";
let project = "";
let first: Issue;
let second: Issue;
const view = (issue: Issue) => `/?workspace=${workspace}&project=${project}&issue=${issue.key}`;
const doc = (...content: object[]) => ({ type: "doc", schemaVersion: 1, content });

test.beforeAll(async ({ browser }) => {
  const page = await browser.newPage({ baseURL: base });
  await page.goto("/login");
  await login(page);
  await expect(page.getByRole("button", { name: /^Account: / }).first()).toBeAttached();
  const workspaces = (await call<{ items: { id: string; slug: string }[] }>(page, "GET", "/workspaces")).items;
  workspace = workspaces.find((item) => item.slug === "workspace")?.id ?? workspaces[0]?.id ?? "";
  project = (await call<{ id: string }>(page, "POST", `/workspaces/${workspace}/projects`,
    { slug: `p4-${run}`, key: `PF${run.toUpperCase()}`, name: `P4 ${run}`, visibility: "private" }, 201)).id;
  first = await call<Issue>(page, "POST", `/workspaces/${workspace}/issues`, { projectId: project, title: `Editor ${run}` }, 201);
  second = await call<Issue>(page, "POST", `/workspaces/${workspace}/issues`, { projectId: project, title: `Target ${run}` }, 201);
  await page.close();
});

test.beforeEach(async ({ page }) => {
  await page.goto("/login");
  await login(page);
});

const commentBox = (page: Page) => page.getByRole("textbox", { name: "Add a comment" });

test("A09-4: typing @ lists people at the caret; Enter inserts the mention without sending", async ({ page }) => {
  await page.goto(view(first));
  const box = commentBox(page);
  await box.click();
  await page.keyboard.type("Ping @");
  const list = page.getByRole("listbox", { name: "Mention" });
  await expect(list).toBeVisible();
  const person = list.getByRole("option").first();
  const name = (await person.textContent()) ?? "";
  await page.keyboard.press("Enter");
  await expect(list).toHaveCount(0);
  await expect(box.locator(".mention")).toHaveText(`@${name}`);
  // Escape closes a fresh list and leaves the typed text.
  await page.keyboard.type("@zz");
  await expect(page.locator(".popover.mention-suggest")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.locator(".popover.mention-suggest")).toHaveCount(0);
  await expect(box).toContainText("@zz");
});

test("A17-13: a typed issue key followed by a space becomes a reference", async ({ page }) => {
  await page.goto(view(first));
  const box = commentBox(page);
  await box.click();
  await page.keyboard.type(`Same cause as ${second.key} and NOPE-1 `);
  await expect(box.locator(".issue-ref")).toHaveCount(1);
  await expect(box.locator(".issue-ref-key")).toHaveText(second.key);
  await page.keyboard.press("Enter");
  await expect(page.locator(".activity-list .comment .issue-ref", { hasText: second.key })).toBeVisible();
});

test("A05-13: pasted plain-text Markdown is converted", async ({ page }) => {
  await page.goto(view(first));
  const description = page.getByRole("textbox", { name: "Description" });
  await description.click();
  const paste = (text: string) => description.evaluate((element, value) => {
    const data = new DataTransfer();
    data.setData("text/plain", value);
    element.dispatchEvent(new ClipboardEvent("paste", { clipboardData: data, bubbles: true, cancelable: true }));
  }, text);
  await paste("# MD heading\n\n- md item\n\n```go\nfunc main() {}\n```");
  await expect(description.locator("h1")).toHaveText("MD heading");
  await expect(description.locator("li")).toHaveText("md item");
  await expect(description.locator("pre")).toContainText("func main() {}");
});

test("A05-12, A17-20: Attach in the comment box inserts the image; it shows in the comment and as a thumbnail", async ({ page }) => {
  await page.goto(view(first));
  const composer = page.locator("form.composer").first();
  await commentBox(page).click();
  await composer.locator('input[type="file"]').setInputFiles({ name: `shot-${run}.png`, mimeType: "image/png", buffer: PNG });
  const image = commentBox(page).locator("img.schoty-image");
  await expect(image).toBeVisible();
  await expect(image).toHaveAttribute("src", /\/attachments\/[0-9a-f-]{36}\/content\?inline=true$/u);
  expect(await image.evaluate((img: HTMLImageElement) => img.naturalWidth)).toBe(2);
  await composer.getByRole("button", { name: "Send comment" }).click();
  await expect(page.locator(".activity-list .comment img.schoty-image")).toBeVisible();
  const attachments = page.getByRole("region", { name: "Attachments" });
  await expect(attachments.locator("img.attachment-thumb")).toBeVisible();
  await expect(attachments.getByRole("link", { name: `shot-${run}.png`, exact: true })).toBeVisible();
});

test("A05-11: an https image is stored but shown as a link that is not loaded", async ({ page }) => {
  const current = await call<Issue>(page, "GET", `/workspaces/${workspace}/issues/${second.id}`);
  await call(page, "PATCH", `/workspaces/${workspace}/issues/${second.id}`,
    { description: doc({ type: "image", attrs: { src: "https://example.test/a.png" } }) }, 200, `"${String(current.version)}"`);
  const requests: string[] = [];
  page.on("request", (request) => { requests.push(request.url()); });
  await page.goto(view(second));
  const placeholder = page.getByRole("textbox", { name: "Description" }).locator(".image-placeholder");
  await expect(placeholder).toContainText("External image (not loaded)");
  await expect(placeholder.getByRole("link", { name: "https://example.test/a.png" })).toBeVisible();
  expect(requests.some((url) => url.startsWith("https://example.test"))).toBe(false);
});

test("A17-13: comment text finds its issue in search; an empty result says what search covers", async ({ page }) => {
  const word = `zircon${run}`;
  const current = await call<Issue>(page, "GET", `/workspaces/${workspace}/issues/${second.id}`);
  await call(page, "POST", `/workspaces/${workspace}/issues/${second.id}/comments`, { body: doc({ type: "paragraph", content: [{ type: "text", text: `Only here: ${word}` }] }) },
    201, `"${String(current.version)}"`);
  await page.goto(`/?workspace=${workspace}&q=${word}`);
  await expect(page.getByRole("region", { name: "Issues" }).getByText(second.key)).toBeVisible();
  await page.goto(`/?workspace=${workspace}&q=nothing${run}here`);
  await expect(page.getByText(/^Nothing matches\. Search looks at issue keys and numbers/u)).toBeVisible();
});
