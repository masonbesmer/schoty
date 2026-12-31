import { expect, test, type Browser, type Page } from "@playwright/test";
import { base, login, toDocumentEnd } from "./helpers.ts";

// Fixes of the third 2026-12-15 QA run, batch G3: the New issue dialog with a long description (A05-20), pasted colours,
// table spans and oversized pastes (A05-21, A05-22, A05-23), the description's live update (A17-1) and an issue of an
// archived project (A03-19).
test.describe.configure({ mode: "serial", timeout: 180_000 });

const run = Date.now().toString(36).slice(-6);
const KEY = `G${run.toUpperCase()}`;

async function call<T>(page: Page, method: "GET" | "POST" | "PATCH", path: string, body?: object, status = 200, headers: Record<string, string> = {}): Promise<T> {
  const response = await page.request.fetch(`/api/v4${path}`, { method, headers: { Origin: base, "Idempotency-Key": crypto.randomUUID(), ...headers }, ...(body && { data: body }) });
  expect(response.status(), `${method} ${path}: ${await response.text()}`).toBe(status);
  return (response.status() === 204 ? undefined : await response.json()) as T;
}

let workspace = "";
let project = "";
let state: Awaited<ReturnType<ReturnType<Page["context"]>["storageState"]>>;

async function signedIn(browser: Browser, viewport = { width: 1400, height: 950 }, touch = false) {
  const context = await browser.newContext({ baseURL: base, storageState: state, viewport, hasTouch: touch, isMobile: touch });
  return { context, page: await context.newPage() };
}

test("setup: a project for the journeys", async ({ page }) => {
  await page.goto("/login");
  await login(page);
  await expect(page.getByRole("button", { name: /^Account: / }).first()).toBeAttached();
  const workspaces = (await call<{ items: { id: string; slug: string }[] }>(page, "GET", "/workspaces")).items;
  workspace = workspaces.find((item) => item.slug === "workspace")?.id ?? workspaces[0]?.id ?? "";
  project = (await call<{ id: string }>(page, "POST", `/workspaces/${workspace}/projects`,
    { slug: `g3-${run}`, key: KEY, name: `G3 ${run}`, visibility: "workspace" }, 201)).id;
  state = await page.context().storageState();
});

test("A05-20: a 40-line description scrolls inside New issue and a real click on Create issue creates it, at every size", async ({ browser }) => {
  const sizes = [{ width: 1400, height: 950, touch: false }, { width: 1920, height: 1080, touch: false }, { width: 375, height: 812, touch: true },
    // 200% zoom of a 1400×950 window.
    { width: 700, height: 475, touch: false }];
  for (const [at, size] of sizes.entries()) {
    const { context, page } = await signedIn(browser, { width: size.width, height: size.height }, size.touch);
    try {
      await page.goto(`/?workspace=${workspace}&project=${project}&tab=issues`);
      await page.getByRole("region", { name: "Issues" }).waitFor();
      await page.keyboard.press("c");
      const dialog = page.getByRole("dialog", { name: /^New issue/u });
      await dialog.getByLabel("Title").fill(`Long description ${String(at)}`);
      const description = dialog.getByRole("textbox", { name: "Description" });
      await description.click();
      // 40 pasted lines.
      await page.evaluate((text) => {
        const data = new DataTransfer();
        data.setData("text/html", text);
        document.activeElement?.dispatchEvent(new ClipboardEvent("paste", { clipboardData: data, bubbles: true, cancelable: true }));
      }, Array.from({ length: 40 }, (_, line) => `<p>pasted line ${String(line)}</p>`).join(""));
      await expect(description).toContainText("pasted line 39");
      const create = dialog.getByRole("button", { name: "Create issue" });
      await create.scrollIntoViewIfNeeded();
      const box = await create.boundingBox() ?? { x: -1, y: -1, width: 0, height: 0 };
      const x = box.x + box.width / 2;
      const y = box.y + box.height / 2;
      // Nothing lies over the button: the element under its centre is the button.
      // (Compared as elements: the button also holds its busy label, "Creating…", laid in the same cell.)
      const hit = await create.evaluate((button, [left, top]) => document.elementFromPoint(left ?? 0, top ?? 0)?.closest("button") === button, [x, y]);
      expect(hit, `${String(size.width)}×${String(size.height)}`).toBe(true);
      const created = page.waitForResponse((response) => response.request().method() === "POST" && /\/issues$/u.test(response.url()));
      await page.mouse.click(x, y);
      expect((await created).status()).toBe(201);
      await expect(dialog).toBeHidden();
    } finally {
      await context.close();
    }
  }
});

type Issue = { id: string; key: string; title: string; version: number; description: { content: unknown[] } };

async function newIssue(page: Page, title: string) {
  return await call<Issue>(page, "POST", `/workspaces/${workspace}/issues`, { projectId: project, title }, 201);
}

/** Pastes HTML (or plain text) into the focused editor as the browser would. */
async function paste(page: Page, html: string, plain = "") {
  await page.evaluate(([markup, text]) => {
    const data = new DataTransfer();
    if (markup) data.setData("text/html", markup);
    if (text) data.setData("text/plain", text);
    document.activeElement?.dispatchEvent(new ClipboardEvent("paste", { clipboardData: data, bubbles: true, cancelable: true }));
  }, [html, plain]);
}

test("A05-21, A05-23, A05-22: pasted colours stay, wide spans do not widen the table, and an oversized paste is refused with a reason", async ({ browser }) => {
  const { context, page } = await signedIn(browser);
  try {
    const issue = await newIssue(page, `Paste ${run}`);
    await page.goto(`/?workspace=${workspace}&project=${project}&issue=${issue.key}`);
    const view = page.getByRole("region", { name: `${issue.key} ${issue.title}` });
    const description = view.getByRole("textbox", { name: "Description" });
    await description.click();
    await page.keyboard.type("Keep this text. ");
    // Chrome's clipboard HTML for coloured text, and a cell spanning 200 columns over another row.
    await paste(page, '<p><span style="color: rgb(0, 144, 255);">blue words</span></p><table><tr><td colspan="200">wide cell</td></tr><tr><td>r</td></tr></table>');
    const storedText = async () => JSON.stringify((await call<Issue>(page, "GET", `/workspaces/${workspace}/issues/${issue.id}`)).description);
    await expect.poll(storedText).toContain('"color":"#0090ff"');
    const stored = await storedText();
    expect(stored.match(/"tableCell"/gu) ?? []).toHaveLength(2);

    // A list nested 35 levels and a 400 × 8 table: neither is pasted, the announcement says why, and typing still saves.
    await description.click();
    await toDocumentEnd(page);
    await paste(page, `${"<ul><li><p>level</p>".repeat(35)}${"</li></ul>".repeat(35)}`);
    await expect(page.getByRole("status").filter({ hasText: "Not pasted: it is nested more deeply" })).toBeVisible();
    await paste(page, `<table>${`<tr>${"<td>cell</td>".repeat(8)}</tr>`.repeat(400)}</table>`);
    await expect(page.getByRole("status").filter({ hasText: "more than 10,000 parts" })).toBeVisible();
    await page.keyboard.type(" typed after");
    await expect.poll(storedText).toContain("typed after");
    await expect(view.getByRole("alert")).toHaveCount(0);
  } finally {
    await context.close();
  }
});

test("A17-1: a colleague's save while the description is focused keeps the focus, and what is typed next is saved", async ({ browser }) => {
  const { context, page } = await signedIn(browser);
  try {
    const issue = await newIssue(page, `Live ${run}`);
    await page.goto(`/?workspace=${workspace}&project=${project}&issue=${issue.key}`);
    const view = page.getByRole("region", { name: `${issue.key} ${issue.title}` });
    const description = view.getByRole("textbox", { name: "Description" });
    await description.click();
    await expect(description).toBeFocused();
    // The colleague's save, through the API; the live update brings it into this view.
    await call(page, "PATCH", `/workspaces/${workspace}/issues/${issue.id}`, { description: { type: "doc", schemaVersion: 1, content: [{ type: "paragraph", content: [{ type: "text", text: "Colleague text." }] }] } },
      200, { "If-Match": `"${String(issue.version)}"` });
    await expect(description).toContainText("Colleague text.");
    await expect(description).toBeFocused();
    await toDocumentEnd(page);
    await page.keyboard.type(" MINE-LATE");
    await page.keyboard.press("Tab");
    await expect.poll(async () => JSON.stringify((await call<Issue>(page, "GET", `/workspaces/${workspace}/issues/${issue.id}`)).description)).toContain("Colleague text. MINE-LATE");
  } finally {
    await context.close();
  }
});

test("A03-19: an issue of an archived project names the project and says it is read-only", async ({ browser }) => {
  const { context, page } = await signedIn(browser);
  try {
    const issue = await newIssue(page, `Archived ${run}`);
    const etag = (await page.request.get(`/api/v4/workspaces/${workspace}/projects/${project}`)).headers()["etag"] ?? "";
    await call(page, "POST", `/workspaces/${workspace}/projects/${project}/archive`, undefined, 200, { "If-Match": etag });
    await page.goto(`/?workspace=${workspace}&issue=${issue.key}`);
    const view = page.getByRole("region", { name: `${issue.key} ${issue.title}` });
    await expect(view.getByText(`G3 ${run} is archived: its issues can be read but not changed or commented on.`)).toBeVisible();
    await expect(view.getByRole("navigation", { name: "Issue path" })).toContainText(`G3 ${run}`);
    await expect(view.getByRole("complementary", { name: "Properties" })).toContainText(`G3 ${run} (archived)`);
    await expect(view.getByRole("textbox", { name: "Add a comment" })).toHaveCount(0);
    const restoreTag = (await page.request.get(`/api/v4/workspaces/${workspace}/projects/${project}`)).headers()["etag"] ?? "";
    await call(page, "POST", `/workspaces/${workspace}/projects/${project}/restore`, undefined, 200, { "If-Match": restoreTag });
  } finally {
    await context.close();
  }
});
