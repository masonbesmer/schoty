import { expect, test, type Browser, type Page } from "@playwright/test";
import { base, login } from "./helpers.ts";

// Fixes of the third 2026-12-15 QA run, batch G3: the New issue dialog with a long description (A05-20), pasted colours,
// table spans and oversized pastes (A05-21, A05-22, A05-23), the description's live update (A17-1) and an issue of an
// archived project (A03-19).
test.describe.configure({ mode: "serial", timeout: 180_000 });

const run = Date.now().toString(36).slice(-6);
const KEY = `G${run.toUpperCase()}`;

async function call<T>(page: Page, method: "GET" | "POST" | "PATCH", path: string, body?: object, status = 200, headers: Record<string, string> = {}): Promise<T> {
  const response = await page.request.fetch(`/api/v2${path}`, { method, headers: { Origin: base, "Idempotency-Key": crypto.randomUUID(), ...headers }, ...(body && { data: body }) });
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
      const hit = await page.evaluate(([left, top]) => document.elementFromPoint(left ?? 0, top ?? 0)?.closest("button")?.textContent, [x, y]);
      expect(hit, `${String(size.width)}×${String(size.height)}`).toBe("Create issue");
      const created = page.waitForResponse((response) => response.request().method() === "POST" && /\/issues$/u.test(response.url()));
      await page.mouse.click(x, y);
      expect((await created).status()).toBe(201);
      await expect(dialog).toBeHidden();
    } finally {
      await context.close();
    }
  }
});
