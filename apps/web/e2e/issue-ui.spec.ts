import { expect, test, type Page } from "@playwright/test";
import { base, login, openBacklogGroups } from "./helpers.ts";

// Issue view fixes from the 2026-12-14 QA run (A15-1, A04-1, A04-2): date pickers on small screens, typed dates, new-tab clicks.
test.describe.configure({ mode: "serial", timeout: 120_000 });

const run = Date.now().toString(36).slice(-6);

async function call<T>(page: Page, method: "GET" | "POST", path: string, body?: object, status = 200): Promise<T> {
  const response = await page.request.fetch(`/api/v4${path}`, { method, headers: { Origin: base, ...(method === "POST" && { "Idempotency-Key": crypto.randomUUID() }) }, ...(body && { data: body }) });
  expect(response.status(), `${method} ${path}: ${await response.text()}`).toBe(status);
  return await response.json() as T;
}

/** A project with one issue; returns the issue view's address. */
async function issueView(page: Page) {
  await page.goto("/login");
  await login(page);
  await expect(page.getByRole("button", { name: /^Account: / }).first()).toBeAttached();
  const workspaces = (await call<{ items: { id: string; slug: string }[] }>(page, "GET", "/workspaces")).items;
  const workspace = workspaces.find((item) => item.slug === "workspace")?.id ?? workspaces[0]?.id ?? "";
  const project = (await call<{ id: string }>(page, "POST", `/workspaces/${workspace}/projects`,
    { slug: `dates-${run}`, key: `D${run.toUpperCase()}`, name: `Dates ${run}`, visibility: "private" }, 201)).id;
  const issue = await call<{ key: string }>(page, "POST", `/workspaces/${workspace}/issues`, { projectId: project, title: `Dates ${run}` }, 201);
  return { url: `/?workspace=${workspace}&project=${project}&issue=${issue.key}`, workspace, project, key: issue.key };
}

let target = "";

test("A15-1: the start and due date pickers open on screen at 375px, in a short window and at 1280px", async ({ browser, page }) => {
  target = (await issueView(page)).url;
  const state = await page.context().storageState();
  for (const size of [{ width: 375, height: 812, touch: true }, { width: 375, height: 667, touch: true }, { width: 640, height: 400, touch: false }, { width: 1280, height: 800, touch: false }]) {
    const context = await browser.newContext({ baseURL: base, storageState: state, viewport: { width: size.width, height: size.height }, hasTouch: size.touch, isMobile: size.touch });
    const small = await context.newPage();
    try {
      await small.goto(target);
      const properties = small.getByRole("complementary", { name: "Properties" });
      for (const field of ["Start date", "Due date"]) {
        const chip = properties.getByRole("button", { name: new RegExp(`^${field}`, "u") });
        await chip.scrollIntoViewIfNeeded();
        await chip.click();
        const popover = small.locator(".popover:popover-open");
        await expect(popover).toBeVisible();
        // The card is placed when it opens and clamped to the window just after (the toggle event), so settle first.
        await expect(async () => {
          const box = await popover.boundingBox();
          expect(box, `${field} at ${String(size.width)}×${String(size.height)}`).not.toBeNull();
          // Fully inside the window; a taller card scrolls inside itself.
          expect(box?.y ?? -1, `${field} top at ${String(size.width)}×${String(size.height)}`).toBeGreaterThanOrEqual(0);
          expect((box?.y ?? 0) + (box?.height ?? 0), `${field} bottom at ${String(size.width)}×${String(size.height)}`).toBeLessThanOrEqual(size.height);
        }).toPass({ timeout: 3_000 });
        await expect(popover.getByRole("grid").first()).toBeVisible();
        await small.keyboard.press("Escape");
        await expect(popover).toHaveCount(0);
      }
    } finally {
      await context.close();
    }
  }
});

test("A15-1: Start date… in the issue's menu sets the start date", async ({ page }) => {
  await page.goto("/login");
  await login(page);
  await page.goto(target);
  const key = new URL(target, base).searchParams.get("issue") ?? "";
  await page.getByRole("button", { name: `Actions for ${key}` }).first().click();
  await page.getByRole("menuitem", { name: "Start date…" }).click();
  const dialog = page.getByRole("dialog", { name: `Start date: ${key}` });
  await dialog.getByLabel("Work starts on this date").fill("2027-01-20");
  await dialog.getByRole("button", { name: "Save" }).click();
  await expect(dialog).toHaveCount(0);
  await expect(page.getByRole("complementary", { name: "Properties" }).getByRole("button", { name: /^Start date/u })).toContainText("Jan 20");
});

test("A04-1: a five-digit year typed into the due date card leaves the app working", async ({ page }) => {
  const errors: string[] = [];
  page.on("pageerror", (error) => { errors.push(error.message); });
  await page.goto("/login");
  await login(page);
  await page.goto(target);
  await page.getByRole("complementary", { name: "Properties" }).getByRole("button", { name: /^Due date/u }).click();
  // The date is typed freely now (Postel's law): a text field that reads "fri", "+3d" or an ISO date.
  const input = page.locator(".popover:popover-open .due-input");
  await input.focus();
  await page.keyboard.type("02032027");
  await page.keyboard.type("0");
  // Some Chromium builds keep four year digits when typing; a date field can still hold "20270-02-03" (its value is set
  // the way the browser sets it for a typed fifth digit).
  await input.evaluate((element: HTMLInputElement) => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(element, "20270-02-03");
    element.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await expect(page.locator(".popover:popover-open").getByRole("button", { name: "Save" })).toBeDisabled();
  await expect(page.locator(".popover:popover-open").getByRole("grid").first()).toBeVisible();
  await expect(page.getByRole("complementary", { name: "Properties" })).toBeVisible();
  expect(errors).toEqual([]);
});

test("A04-2: Ctrl-click on an issue link opens a new tab and leaves this one", async ({ page, context }) => {
  await page.goto("/login");
  await login(page);
  const project = new URL(target, base).searchParams.get("project") ?? "";
  const workspace = new URL(target, base).searchParams.get("workspace") ?? "";
  await openBacklogGroups(page, [project]);
  await page.goto(`/?workspace=${workspace}&project=${project}&tab=issues`);
  const link = page.locator(".row-title a").first();
  await expect(link).toBeVisible();
  const before = page.url();
  const opened = context.waitForEvent("page");
  await link.click({ modifiers: ["ControlOrMeta"] });
  const tab = await opened;
  await tab.waitForLoadState();
  expect(new URL(tab.url()).searchParams.get("issue")).toBeTruthy();
  expect(page.url()).toBe(before);
  await tab.close();
});
