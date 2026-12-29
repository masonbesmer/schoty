import { expect, test, type Page } from "@playwright/test";
import { base, issueSettled, login } from "./helpers.ts";

// The issue view, the New issue dialog and the editor after the Laws of UX overhaul (lawsofux.com): properties in labelled
// groups with the rare ones folded (chunking, Hick), the one recommended next step with Undo (Von Restorff, Tesler), a calm
// completion note (peak-end), forgiving dates (Postel), reversible removals without confirmation (flow), the New issue
// dialog's essentials-first chips and Create another (Hick, Jakob), and the editor's "/" menu (Hick, choice overload).

test.describe.configure({ mode: "serial", timeout: 120_000 });

const run = Date.now().toString(36).slice(-6);
const wide = { width: 1440, height: 900 };

type Issue = { id: string; key: string; version: number; title: string; status: string };

async function call<T>(page: Page, method: "GET" | "POST" | "PATCH" | "DELETE", path: string, body?: object, headers: Record<string, string> = {}): Promise<T> {
  const response = await page.request.fetch(`/api/v4${path}`, {
    method, headers: { Origin: base, ...(method !== "GET" && { "Idempotency-Key": crypto.randomUUID() }), ...headers }, ...(body && { data: body }),
  });
  expect(response.ok(), `${method} ${path}: ${String(response.status())} ${await response.text()}`).toBe(true);
  return (response.status() === 204 ? undefined : await response.json()) as T;
}

let ws = "";
let project = "";
const at = (version: number) => ({ "If-Match": `"${String(version)}"` });
const make = (page: Page, title: string, extra: object = {}) => call<Issue>(page, "POST", `${ws}/issues`, { projectId: project, title, ...extra });
const read = (page: Page, issue: Issue) => call<Issue>(page, "GET", `${ws}/issues/${issue.id}`);

async function signIn(page: Page) {
  await page.setViewportSize(wide);
  await page.goto("/login");
  await login(page);
  await expect(page.getByRole("button", { name: /^Account: / }).first()).toBeAttached();
  if (project) return;
  const workspaces = (await call<{ items: { id: string; slug: string }[] }>(page, "GET", "/workspaces")).items;
  ws = `/workspaces/${workspaces.find((item) => item.slug === "workspace")?.id ?? workspaces[0]?.id ?? ""}`;
  project = (await call<{ id: string }>(page, "POST", `${ws}/projects`, { slug: `laws-${run}`, key: `L${run.toUpperCase()}`, name: `Laws ${run}`, visibility: "workspace" })).id;
}

async function open(page: Page, issue: Issue) {
  await page.goto(`/?workspace=${ws.split("/")[2] ?? ""}&issue=${issue.key}`);
  await issueSettled(page);
  await expect(page.locator(".issue-view .title-input")).toHaveValue(issue.title);
}

const aside = (page: Page) => page.getByRole("complementary", { name: "Properties" });
const toast = (page: Page) => page.locator("#toast");

test("chunking, Hick: the properties come in labelled groups and the rare ones are folded behind a count", async ({ page }) => {
  await signIn(page);
  const item = await make(page, `Grouped ${run}`);
  await open(page, item);
  await expect(aside(page).getByRole("group", { name: "Essentials" }).getByRole("button", { name: /^Status / })).toBeVisible();
  await expect(aside(page).getByRole("group", { name: "Planning" }).getByRole("button", { name: /^Due date/u })).toBeVisible();
  // Type, project, creator and the last update wait behind one summary that says how many rows it holds.
  const more = aside(page).getByText(/^Show \d more details$/u);
  await expect(more).toBeVisible();
  await expect(aside(page).getByText("Created by", { exact: true })).toBeHidden();
  await more.click();
  await expect(aside(page).getByText("Created by", { exact: true })).toBeVisible();
  await expect(aside(page).getByText("Show fewer details")).toBeVisible();
});

test("Von Restorff, Tesler: the recommended next status is the one filled button, and its move is undone from the toast", async ({ page }) => {
  await signIn(page);
  const item = await make(page, `Next step ${run}`);
  await open(page, item);
  const status = aside(page).locator('[data-prop="Status"]');
  const before = (await status.textContent()) ?? "";
  const next = page.locator(".issue-view .issue-tools").getByRole("button", { name: /^Move to /u });
  await expect(next).toHaveCount(1);
  await expect(page.locator(".issue-view .issue-tools .next-step")).toHaveClass(/primary/u);
  // The label alone: the busy words ("Moving…") share the button's cell, hidden until it is pressed.
  const target = ((await next.locator(".ux-button-label").textContent()) ?? "").replace(/^Move to /u, "");
  await next.click();
  await expect(status).toContainText(target);
  await expect(toast(page)).toContainText(item.key);
  // No confirmation came first; the change is taken back from the toast.
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await page.locator("#toast").getByRole("button", { name: "Undo" }).click();
  await expect(status).toHaveText(before);
  // The status list marks the same step as recommended.
  await status.click();
  // "Recommended" is drawn as a tag and heard as the row's description: the row's name stays the status.
  await expect(page.getByRole("option", { name: target })).toHaveAccessibleDescription("Recommended");
  await page.keyboard.press("Escape");
});

test("flow, Fitts: a next step that needs something first opens the status list under itself, also with the properties hidden", async ({ page }) => {
  await signIn(page);
  const item = await make(page, `Blocked step ${run}`);
  const blocker = await make(page, `Blocker ${run}`);
  await call(page, "POST", `${ws}/issues/${item.id}/relations`, { kind: "blocked-by", issueId: blocker.id }, at(item.version));
  await open(page, item);
  const toggle = page.getByRole("button", { name: "Properties", exact: true });
  if (await toggle.getAttribute("aria-pressed") === "true") await toggle.click();
  await expect(aside(page)).toHaveCount(0);
  const next = page.locator(".issue-view .issue-tools").getByRole("button", { name: /^Move to /u });
  const target = ((await next.locator(".ux-button-label").textContent()) ?? "").replace(/^Move to /u, "");
  await next.click();
  const list = page.getByRole("dialog", { name: `Status: ${item.key}` });
  await expect(list).toBeVisible();
  await list.getByRole("checkbox", { name: /open blockers/u }).check();
  await list.getByRole("option", { name: new RegExp(`^${target}`, "u") }).first().click();
  await expect(list).toBeHidden();
  await expect(toast(page)).toContainText(`Moved ${item.key} to ${target}.`);
  await expect.poll(async () => (await read(page, item)).status).not.toBe(item.status);
  await toggle.click();
});

test("peak-end, goal-gradient: a parent shows how far its sub-issues are, and finishing one ends on a calm note with the next step", async ({ page }) => {
  await signIn(page);
  const parent = await make(page, `Parent ${run}`);
  const child = await make(page, `Child ${run}`, { parentId: parent.id });
  await make(page, `Sibling ${run}`, { parentId: parent.id });
  await open(page, parent);
  await expect(page.getByRole("progressbar", { name: `Sub-issues of ${parent.key} closed` })).toHaveAttribute("aria-valuetext", "0 of 2 done");

  await open(page, child);
  await aside(page).locator('[data-prop="Status"]').click();
  await page.getByRole("option", { name: /^Done/u }).first().click();
  const note = page.locator(".issue-view .issue-completed");
  await expect(note).toContainText(`${child.key} is done`);
  await note.getByRole("link", { name: `Open parent ${parent.key}` }).click();
  await expect(page.locator(".issue-view .title-input")).toHaveValue(parent.title);
  await expect(page.getByRole("progressbar", { name: `Sub-issues of ${parent.key} closed` })).toHaveAttribute("aria-valuetext", "1 of 2 done");
});

test("Postel: a due date is typed in words, and the card says which day it read before taking it", async ({ page }) => {
  await signIn(page);
  const item = await make(page, `Dates ${run}`);
  await open(page, item);
  await aside(page).getByRole("button", { name: /^Due date/u }).click();
  const input = page.locator(".popover:popover-open .due-input");
  await input.fill("not a date");
  await expect(page.locator(".popover:popover-open .due-reason")).toContainText("Could not read that date");
  await expect(input).toHaveValue("not a date");
  await input.fill("tomorrow");
  await expect(page.locator(".popover:popover-open .due-reason")).toContainText("Press Enter to choose it.");
  await page.keyboard.press("Enter");
  await expect(aside(page).getByRole("button", { name: /^Due date/u })).not.toContainText("Add date");
  await expect.poll(async () => ((await read(page, item)) as Issue & { dueDate?: string }).dueDate ?? "").toMatch(/^\d{4}-\d{2}-\d{2}$/u);
});

test("flow: removing a relation asks nothing and is undone from its toast", async ({ page }) => {
  await signIn(page);
  const item = await make(page, `Related ${run}`);
  const other = await make(page, `Other ${run}`);
  await call(page, "POST", `${ws}/issues/${item.id}/relations`, { kind: "relates", issueId: other.id }, at(item.version));
  await open(page, item);
  const relations = aside(page).getByRole("group", { name: "Relations" });
  await expect(relations.getByRole("link", { name: new RegExp(other.key, "u") })).toBeVisible();
  await relations.getByRole("button", { name: `Remove relates to ${other.key}` }).click();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect(relations).toHaveCount(0);
  await page.locator("#toast").getByRole("button", { name: "Undo" }).click();
  await expect(aside(page).getByRole("group", { name: "Relations" }).getByRole("link", { name: new RegExp(other.key, "u") })).toBeVisible();
});

test("Hick, Jakob, Parkinson: the New issue dialog shows the essentials first, and Create another keeps it open for the next", async ({ page }) => {
  await signIn(page);
  await page.goto(`/?workspace=${ws.split("/")[2] ?? ""}&page=home`);
  await page.getByRole("button", { name: "New issue" }).first().click();
  const form = page.locator(".new-issue-form");
  await expect(form.getByRole("button", { name: /^Priority/u })).toBeVisible();
  await expect(form.getByRole("button", { name: /^Parent/u })).toHaveCount(0);
  await form.getByRole("button", { name: /^More properties \(\d\)$/u }).click();
  await expect(form.getByRole("button", { name: /^Parent/u })).toBeVisible();
  await form.getByRole("button", { name: "Fewer properties" }).click();
  // Cancel stands beside the primary, as in other apps' dialogs.
  await expect(form.getByRole("button", { name: "Cancel" })).toBeVisible();

  await form.getByRole("checkbox", { name: "Create another" }).check();
  await form.getByLabel("Title").fill(`First of two ${run}`);
  await page.keyboard.press("Enter");
  await expect(toast(page)).toContainText("The form is ready for the next one.");
  await expect(form.getByLabel("Title")).toHaveValue("");
  await expect(form.getByLabel("Title")).toBeFocused();
  await form.getByRole("checkbox", { name: "Create another" }).uncheck();
  await form.getByLabel("Title").fill(`Second of two ${run}`);
  await page.keyboard.press("Enter");
  await expect(page.locator(".issue-view .title-input")).toHaveValue(`Second of two ${run}`);
  await expect(page.locator("#toast").getByRole("button", { name: "Undo" })).toBeVisible();
});

test("Hick, choice overload: typing / in the description lists the blocks in groups, and typing filters them", async ({ page }) => {
  await signIn(page);
  const item = await make(page, `Slash ${run}`);
  await open(page, item);
  const editor = page.locator(".issue-view .description-field .ProseMirror");
  await editor.click();
  await page.keyboard.type("/");
  const menu = page.getByRole("listbox", { name: "Insert a block" });
  await expect(menu.getByRole("group", { name: "Lists" }).getByRole("option", { name: "Checklist" })).toBeVisible();
  await page.keyboard.type("chec");
  await expect(menu.getByRole("option")).toHaveCount(1);
  await page.keyboard.press("Enter");
  await expect(menu).toHaveCount(0);
  await expect(editor.locator('ul[data-type="taskList"]')).toHaveCount(1);
  await page.keyboard.type(`first step ${run}`);
  await expect.poll(async () => JSON.stringify(((await read(page, item)) as Issue & { description?: object }).description ?? {})).toContain("taskList");
  // The description's head shows the checklist's progress once saved.
  await expect(page.getByRole("progressbar", { name: "Checklist" })).toHaveAttribute("aria-valuetext", "0 of 1 done");
  // Fitts: each item's checkbox has a whole target with a mouse (its label, 32×32), and two items' targets do not overlap.
  await page.keyboard.press("Enter");
  await page.keyboard.type(`second step ${run}`);
  const boxes = await editor.locator('ul[data-type="taskList"] > li > label').evaluateAll((labels) => labels.map((label) => label.getBoundingClientRect().toJSON() as DOMRect));
  expect(boxes).toHaveLength(2);
  for (const box of boxes) { expect(box.width).toBeGreaterThanOrEqual(32); expect(box.height).toBeGreaterThanOrEqual(32); }
  expect((boxes[1]?.top ?? 0) - (boxes[0]?.bottom ?? 0)).toBeGreaterThanOrEqual(0);
});

test("Zeigarnik, working memory: older comments and replies say how many remain, from the server's totals", async ({ page }) => {
  await signIn(page);
  const item = await make(page, `Talkative ${run}`);
  const say = (words: string, parentId?: string) => call<{ id: string }>(page, "POST", `${ws}/issues/${item.id}/comments`,
    { ...(parentId && { parentId }), body: { type: "doc", schemaVersion: 1, content: [{ type: "paragraph", content: [{ type: "text", text: words }] }] } }, at(item.version));
  let last = { id: "" };
  for (let n = 1; n <= 53; n++) last = await say(`Point ${String(n)}.`);
  for (let n = 1; n <= 51; n++) await say(`Answer ${String(n)}.`, last.id);
  await open(page, item);
  const activity = page.locator(".activity");
  // Comments only: 50 of the 53 are shown, and the button names the 3 left (ADR 0210).
  await activity.getByRole("button", { name: /^Show in activity: / }).click();
  await page.getByRole("menuitemradio", { name: "Comments" }).click();
  await expect(activity.locator(".activity-more")).toContainText("The latest 50 of 53 shown.");
  await expect(activity.getByRole("button", { name: "Show 3 older comments" })).toBeVisible();
  // The newest comment's thread shows 50 of its 51 replies; one is left.
  await expect(activity.getByRole("button", { name: "Show 1 older reply to You" })).toBeVisible();
  await activity.getByRole("button", { name: "Show 3 older comments" }).click();
  await expect(activity.getByText("Point 1.", { exact: true })).toBeVisible();
  await expect(activity.locator(".activity-more")).toHaveCount(0);
});
