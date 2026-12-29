import { expect, test, type Locator, type Page } from "@playwright/test";
import { base, login, openProject, viewAction } from "./helpers.ts";

// QA run f275947 (2026-12-22): the shared foundations. Dialogs give focus back and never open on × (P14-005, P14-006), popovers close
// when Tab leaves them and follow a rotated screen (P16-001, P15-003, P15-004), a form's error is at its field (P21-001, P22-002), and
// an action that removes its own button leaves focus somewhere useful (P07-012, P10-003, P09-015, P02-005).
test.describe.configure({ mode: "serial", timeout: 120_000 });

const run = Date.now().toString(36).slice(-6);
const wide = { width: 1440, height: 900 };

type Issue = { id: string; key: string; version: number };

async function call<T>(page: Page, method: "GET" | "POST" | "DELETE", path: string, body?: object, status = 200, headers: Record<string, string> = {}): Promise<T> {
  const response = await page.request.fetch(`/api/v4${path}`, {
    method, headers: { Origin: base, ...(method !== "GET" && { "Idempotency-Key": crypto.randomUUID() }), ...headers }, ...(body && { data: body }),
  });
  expect(response.status(), `${method} ${path}: ${await response.text()}`).toBe(status);
  return (status === 204 ? undefined : await response.json()) as T;
}

let workspace = "";
let project = "";
const name = `Focus ${run}`;

async function signIn(page: Page) {
  await page.setViewportSize(wide);
  await page.goto("/login");
  await login(page);
  await expect(page.getByRole("button", { name: /^Account: / }).first()).toBeAttached();
  if (project) return;
  const workspaces = (await call<{ items: { id: string; slug: string }[] }>(page, "GET", "/workspaces")).items;
  workspace = workspaces.find((item) => item.slug === "workspace")?.id ?? workspaces[0]?.id ?? "";
  project = (await call<{ id: string }>(page, "POST", `/workspaces/${workspace}/projects`, { slug: `focus-${run}`, key: `F${run.toUpperCase()}`, name, visibility: "workspace" }, 201)).id;
}
const issue = (page: Page, title: string, extra: object = {}) => call<Issue>(page, "POST", `/workspaces/${workspace}/issues`, { projectId: project, title, ...extra }, 201);

/** Opens a dialog and closes it by Escape, × and Cancel: it never opens on ×, and focus goes back to `opener` each time. */
async function closesEveryWay(page: Page, opener: Locator, open: () => Promise<void>) {
  const dialog = page.locator("dialog[open]");
  const close = dialog.getByRole("button", { name: "Close", exact: true });
  for (const way of ["Escape", "×", "Cancel"]) {
    await open();
    await expect(dialog).toBeVisible();
    await expect(close).not.toBeFocused();
    await expect.poll(() => dialog.evaluate((element) => element.contains(document.activeElement))).toBe(true);
    if (way === "Escape") await page.keyboard.press("Escape");
    else if (way === "×") await close.click();
    else await dialog.getByRole("button", { name: /^(Cancel|Keep the current status)$/u }).click();
    await expect(dialog).toHaveCount(0);
    await expect(opener, way).toBeFocused();
  }
}

test("P14-005, P14-006, P12-015, P12-016, P10-010: every way out of a dialog gives focus back to what opened it", async ({ page }) => {
  await signIn(page);
  const item = await issue(page, `Dialogs ${run}`);
  await page.goto(`/?workspace=${workspace}&issue=${item.key}`);
  const actions = page.getByRole("button", { name: `Actions for ${item.key}`, exact: true });
  // The properties with a popup of their own open it from the menu too (ADR 0198); it has no Cancel, since nothing waits for a Save.
  for (const [action, popup] of [["Change status…", "Status"], ["Priority…", "Priority"], ["Start date…", "Start date"], ["Due date…", "Due date"]] as const) {
    const layer = page.getByRole("dialog", { name: `${popup}: ${item.key}` });
    for (const way of ["Escape", "outside", "same"]) {
      await actions.click();
      await page.getByRole("menuitem", { name: action, exact: true }).click();
      await expect(layer).toBeVisible();
      await expect.poll(() => layer.evaluate((element) => element.contains(document.activeElement))).toBe(true);
      if (way === "Escape") await page.keyboard.press("Escape");
      else if (way === "outside") await page.locator(".issue-head").click({ position: { x: 4, y: 4 } });
      else if (popup.endsWith("date")) await layer.getByRole("button", { name: "Close" }).click();
      else await layer.getByRole("option", { selected: true }).click();
      await expect(layer).toHaveCount(0);
      // A press elsewhere takes the focus with it, as everywhere.
      if (way !== "outside") await expect(actions, `${popup}, ${way}`).toBeFocused();
    }
  }
  for (const action of ["Assignees…", "Labels…"]) {
    await closesEveryWay(page, actions, async () => {
      await actions.click();
      await page.getByRole("menuitem", { name: action, exact: true }).click();
    });
  }
  await page.goto(`/?workspace=${workspace}&project=${project}&tab=milestones`);
  const create = page.getByRole("button", { name: "New milestone" });
  await closesEveryWay(page, create, () => create.click());
  await page.goto(`/?workspace=${workspace}&project=${project}`);
  const board = page.getByRole("button", { name: "Board actions" });
  for (const action of ["Edit columns", "View settings"]) await closesEveryWay(page, board, () => viewAction(page, action));
  // Ctrl+K again while the commands are open changes nothing about where focus goes back (P03-010).
  await create.or(page.locator(".view-head").getByRole("button", { name: "New issue" })).focus();
  await page.keyboard.press("Control+k");
  await page.keyboard.press("Control+k");
  await page.keyboard.press("Escape");
  await expect(page.locator(".view-head").getByRole("button", { name: "New issue" })).toBeFocused();
});

test("P16-001, P03-019, P15-003, P15-004: popovers close when Tab leaves them and stay on screen when it turns", async ({ page }) => {
  await signIn(page);
  const item = await issue(page, `Popovers ${run}`);
  await page.goto(`/?workspace=${workspace}&issue=${item.key}`);
  const status = page.getByRole("button", { name: /^Status /u });
  const popup = page.getByRole("dialog", { name: "Status" });
  await status.click();
  await expect(popup).toBeVisible();
  await expect.poll(() => popup.evaluate((element) => element.contains(document.activeElement))).toBe(true);
  for (let tab = 0; tab < 6 && await popup.isVisible(); tab++) await page.keyboard.press("Tab");
  await expect(popup).toBeHidden();
  // What has focus now is drawn, not covered.
  expect(await page.evaluate(() => {
    const focused = document.activeElement;
    if (!focused || focused === document.body) return false;
    const box = focused.getBoundingClientRect();
    return focused.contains(document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2));
  })).toBe(true);

  // The due date card opens on its day, so the arrow keys move through days.
  await page.getByRole("button", { name: /^Due date /u }).click();
  await expect(page.locator(":popover-open [data-day]:focus")).toHaveCount(1);
  await page.keyboard.press("Escape");

  await page.setViewportSize({ width: 390, height: 844 });
  await status.click();
  await expect(popup).toBeVisible();
  await page.setViewportSize({ width: 844, height: 390 });
  await expect.poll(async () => {
    const box = await popup.boundingBox();
    return box !== null && box.y >= 0 && box.y + box.height <= 390 && box.x >= 0 && box.x + box.width <= 844;
  }).toBe(true);
  await page.keyboard.press("Escape");
  await expect(status).toBeFocused();
  // A menu stays open and in the window too.
  await page.getByRole("button", { name: `Actions for ${item.key}`, exact: true }).click();
  const menu = page.getByRole("menu", { name: `Actions for ${item.key}` });
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(menu).toBeVisible();
  expect(await menu.evaluate((element) => element.contains(document.activeElement) && element.getBoundingClientRect().right <= innerWidth)).toBe(true);
});

test("P05-013, P05-016, P01-005, P06-009: an error is at its field, takes focus there and goes on the next edit", async ({ page, browser }) => {
  await signIn(page);
  await page.goto(`/?workspace=${workspace}&page=dashboards`);
  const field = page.getByLabel("Dashboard name");
  await field.fill("   ");
  await page.getByRole("button", { name: "Create dashboard" }).click();
  await expect(field).toBeFocused();
  await expect(field).toHaveAttribute("aria-invalid", "true");
  await expect(field).toHaveAccessibleDescription("Dashboard name can’t be blank. Fill it in to continue.");
  await field.pressSequentially("x");
  await expect(page.getByRole("alert")).toHaveCount(0);
  await expect(field).not.toHaveAttribute("aria-invalid", "true");

  await page.goto(`/?workspace=${workspace}&page=labels`);
  const label = page.getByLabel("New label");
  for (const attempt of ["added", "refused"]) {
    await label.fill(`Focus ${run}`);
    await page.getByRole("button", { name: "Create label" }).click();
    if (attempt === "added") {
      await expect(page.locator("#announcer")).toContainText(`Added label Focus ${run}`);
      await expect(label).toBeFocused();
    }
  }
  await expect(label).toHaveAccessibleDescription(/already has a label/u);

  await page.goto(`/?workspace=${workspace}&project=${project}`);
  await viewAction(page, "Edit columns");
  await page.getByRole("button", { name: "Add column" }).click();
  await expect(page.locator("dialog input:focus")).toHaveValue("New column");
  await page.keyboard.type("  ");
  await page.getByRole("button", { name: "Save columns" }).click();
  await expect(page.locator("dialog input:focus")).toHaveAccessibleDescription(/can’t be blank/u);
  await expect(page.getByRole("alert")).toBeInViewport();

  const guest = await browser.newPage({ baseURL: base });
  await guest.goto("/login");
  await guest.getByLabel("Email").fill(`nobody-${run}@example.test`);
  await guest.getByLabel("Password").fill("not the password");
  await guest.getByRole("button", { name: "Sign in", exact: true }).click();
  await expect(guest.getByLabel("Password")).toBeFocused();
  await expect(guest.getByLabel("Password")).toHaveAccessibleDescription(/\S/u);
  await guest.close();
});

test("P21-001: a refused change to an account is said in its panel, and its controls go back to what is stored", async ({ page }) => {
  await signIn(page);
  const invited = await call<{ token: string }>(page, "POST", `/workspaces/${workspace}/invites`, { email: `solo-${run}@example.test`, role: "member" }, 201);
  const other = await page.context().browser()?.newPage({ baseURL: base });
  if (!other) throw new Error("no browser");
  await call(other, "POST", `/workspaces/${workspace}/invites/redeem`, { token: invited.token, displayName: `Solo ${run}`, password: "solo keyboard fixture only" }, 201);
  await call(other, "POST", "/workspaces", { name: `Solo ${run}`, slug: `solo-${run}` }, 201);
  await other.close();
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/admin");
  await page.getByRole("button", { name: `Manage Solo ${run}` }).click();
  await expect(page.getByRole("heading", { name: `Solo ${run}` })).toBeInViewport();
  await page.getByLabel("Status").selectOption("disabled");
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await page.getByRole("dialog", { name: `Disable Solo ${run}?` }).getByRole("button", { name: "Disable" }).click();
  const refusal = page.getByRole("alert").filter({ hasText: "only active owner" });
  await expect(refusal).toBeInViewport();
  await expect(refusal).toBeFocused();
  await expect(page.getByLabel("Status")).toHaveValue("active");
});

test("P07-012, P10-003, P09-015, P02-005: focus moves on when an action takes its own button away", async ({ page }) => {
  await signIn(page);
  const rows = [];
  for (const title of ["One", "Two"]) {
    const item = await issue(page, `${title} ${run}`);
    await call(page, "DELETE", `/workspaces/${workspace}/issues/${item.id}`, undefined, 204, { "If-Match": `"${String(item.version)}"` });
    rows.push(item);
  }
  await page.goto(`/?workspace=${workspace}&project=${project}&trash=1`);
  const restore = page.getByRole("button", { name: /^Restore /u });
  await expect(restore).toHaveCount(2);
  const key = (await restore.first().innerText()).replace("Restore ", "");
  await restore.first().click();
  await expect(restore).toHaveCount(1);
  await expect(page.locator("#announcer")).toHaveText(`Restored ${key}.`);
  await expect(restore).toBeFocused();
  await restore.click();
  // The empty state is one block (icon, the line, a sentence): focus goes to the block.
  await expect(page.locator("#trash-empty")).toBeFocused();
  await expect(page.locator("#trash-empty")).toContainText("Trash is empty.");

  await call(page, "POST", `/workspaces/${workspace}/projects/${project}/milestones`, { name: `Out ${run}` }, 201);
  await page.goto(`/?workspace=${workspace}&project=${project}&tab=milestones`);
  const milestone = page.getByRole("listitem", { name: `Out ${run}` });
  await milestone.getByRole("button", { name: "Release…" }).click();
  await page.getByRole("dialog").getByRole("button", { name: "Release", exact: true }).click();
  await expect(milestone.getByRole("button", { name: "Reopen" })).toBeVisible();
  await expect(milestone.getByRole("link")).toBeFocused();

  await page.goto(`/?workspace=${workspace}&project=${project}&tab=issues&filter=${encodeURIComponent(JSON.stringify({ kind: "priority", value: "high" }))}`);
  await page.locator(".view-head").getByRole("button", { name: "Clear filters" }).click();
  await expect(page.getByRole("button", { name: "Filter", exact: true })).toBeFocused();

  // The phone's menu closes on the page chosen in it; focus goes to that page's heading.
  await page.setViewportSize({ width: 390, height: 844 });
  await page.getByRole("button", { name: "Menu", exact: true }).click();
  await openProject(page, name, "Milestones");
  await expect(page.locator("#main-content h1")).toBeFocused();
});

test("a page the person scrolled away from stays where they are when their action ends", async ({ page }) => {
  await signIn(page);
  await page.setViewportSize({ width: 1000, height: 500 });
  for (let at = 0; at < 14; at++) {
    const item = await issue(page, `Away ${String(at)} ${run}`);
    await call(page, "DELETE", `/workspaces/${workspace}/issues/${item.id}`, undefined, 204, { "If-Match": `"${String(item.version)}"` });
  }
  await page.goto(`/?workspace=${workspace}&project=${project}&trash=1`);
  const restore = page.getByRole("button", { name: /^Restore /u });
  await expect(restore).toHaveCount(14);
  let go: () => void = () => undefined;
  await page.route("**/restore", async (route) => { await new Promise<void>((resolve) => { go = resolve; }); await route.continue(); });
  const scrolled = () => page.evaluate(() => scrollY);

  // Scrolled up meanwhile: the next row gets focus, and the page stays.
  await restore.nth(12).click();
  expect(await scrolled()).toBeGreaterThan(200);
  await page.mouse.wheel(0, -5_000);
  await expect.poll(scrolled).toBe(0);
  go();
  await expect(restore).toHaveCount(13);
  await expect(restore.nth(12)).toBeFocused();
  expect(await scrolled()).toBe(0);

  // Not scrolled: the next row comes into view with its focus, also after a double click.
  await restore.nth(11).dblclick();
  await expect.poll(() => page.evaluate(() => document.activeElement?.matches("button:not(:disabled)"))).toBe(false);
  go();
  await expect(restore).toHaveCount(12);
  await expect(restore.nth(11)).toBeFocused();
  await expect(restore.nth(11)).toBeInViewport();

  // Pressed elsewhere: focus stays out of it.
  const search = page.getByRole("combobox", { name: /^Search/u }).or(page.getByRole("searchbox")).first();
  await restore.nth(5).click();
  await search.click();
  go();
  await expect(restore).toHaveCount(11);
  await page.waitForTimeout(300);
  await expect(search).toBeFocused();
  await page.unrouteAll({ behavior: "ignoreErrors" });
});

test("Escape pressed again and again keeps a dialog that asks about unsaved text, and its text", async ({ page }) => {
  await signIn(page);
  await page.goto(`/?workspace=${workspace}&settings=projects&item=${project}`);
  await page.getByRole("navigation", { name: "Project settings" }).getByRole("link", { name: "Templates", exact: true }).click();
  await page.getByRole("button", { name: "New template" }).click();
  const form = page.getByRole("dialog", { name: "New template" });
  const question = page.getByRole("dialog", { name: "Discard your changes?" });
  await form.getByLabel("Template name").fill(`Kept ${run}`);
  for (let press = 1; press <= 9; press++) {
    await page.keyboard.press("Escape");
    // The question opens and closes in turn; the form stays under it.
    await expect(question).toHaveCount(press % 2);
    await expect.poll(() => page.locator("dialog").evaluateAll((all) => all.every((item) => (item as HTMLDialogElement).open))).toBe(true);
  }
  // The question is on top and has focus, so it can be answered.
  await expect.poll(() => question.evaluate((element) => element.contains(document.activeElement))).toBe(true);
  await question.getByRole("button", { name: "Cancel" }).click();
  await expect(form.getByLabel("Template name")).toHaveValue(`Kept ${run}`);
  await form.getByLabel("Template name").click();
  await page.keyboard.press("Escape");
  await question.getByRole("button", { name: "Discard" }).click();
  await expect(page.locator("dialog")).toHaveCount(0);
  await expect(page.getByRole("button", { name: "New template" })).toBeFocused();
});

/** The buttons of the open dialog's or popover's last row as they are drawn, left to right, and whether the last one ends at the content's right edge. */
const footer = (layer: Locator) => layer.evaluate((element) => {
  const row = [...element.querySelectorAll<HTMLElement>(".dialog-actions, .due-foot")].at(-1);
  const buttons = [...row?.querySelectorAll("button") ?? []].map((button) => ({ name: button.textContent, box: button.getBoundingClientRect() }));
  const drawn = buttons.toSorted((a, b) => a.box.left - b.box.left);
  const style = row && getComputedStyle(row);
  const edge = row ? row.getBoundingClientRect().right - parseFloat(style?.paddingRight ?? "0") : 0;
  return { drawn: drawn.map((button) => button.name), tabbed: buttons.map((button) => button.name), right: Math.abs((drawn.at(-1)?.box.right ?? -99) - edge) <= 1,
    apart: drawn.length > 1 ? (drawn[1]?.box.left ?? 0) - (drawn[0]?.box.right ?? 0) : undefined };
});

test("ADR 0196: a dialog, a confirmation and a popover's form end with Cancel and then the action, at the right", async ({ page }) => {
  await signIn(page);
  const item = await issue(page, `Footers ${run}`, { dueDate: "2027-01-08" });
  // Only an issue with sub-issues asks before the trash (the rest go at once, with Undo): detaching them is not undone.
  await issue(page, `Footers child ${run}`, { parentId: item.id });
  for (const viewport of [wide, { width: 390, height: 844 }]) {
    await page.setViewportSize(viewport);
    await page.goto(`/?workspace=${workspace}&project=${project}&tab=milestones`);
    await page.getByRole("button", { name: "New milestone" }).click();
    expect(await footer(page.getByRole("dialog", { name: "New milestone" }))).toMatchObject({ drawn: ["Cancel", "Create milestone"], tabbed: ["Cancel", "Create milestone"], right: true });

    await page.goto(`/?workspace=${workspace}&project=${project}&issue=${item.key}`);
    await page.getByRole("button", { name: `Actions for ${item.key}`, exact: true }).click();
    await page.getByRole("menuitem", { name: "Move to trash", exact: true }).click();
    const sure = page.getByRole("dialog", { name: `Move to trash: ${item.key}` });
    expect(await footer(sure)).toMatchObject({ drawn: ["Cancel", "Detach sub-issues and trash"], tabbed: ["Cancel", "Detach sub-issues and trash"], right: true });
    await expect(sure.getByRole("button", { name: "Cancel" })).toBeFocused();
    await page.keyboard.press("Tab");
    await expect(sure.getByRole("button", { name: "Detach sub-issues and trash" })).toBeFocused();
    await sure.getByRole("button", { name: "Cancel" }).click();

    // What is neither, Clear, stands at the left, away from Save.
    await page.getByRole("button", { name: /^Due date/u }).click();
    const card = await footer(page.getByRole("dialog", { name: "Due date" }));
    expect(card).toMatchObject({ drawn: ["Clear", "Save"], tabbed: ["Clear", "Save"], right: true });
    expect(card.apart).toBeGreaterThan(100);
    await page.keyboard.press("Escape");
  }
});
