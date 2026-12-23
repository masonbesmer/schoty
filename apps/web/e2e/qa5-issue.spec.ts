import { expect, test, type Browser, type Page } from "@playwright/test";
import { allPages, base, login, viewAction } from "./helpers.ts";

// QA run f275947 (2026-12-22): nothing typed is lost and nobody's change is overwritten unasked (P14-001 to P14-004, P18-005,
// P19-001, P12-006, P05-010), the issue view and its editor (P13-002, P13-004, P12-002, P12-010), and the New issue dialog
// (P11-001 to P11-011). "Mate" is a second person with their own account.
test.describe.configure({ mode: "serial", timeout: 120_000 });

const run = Date.now().toString(36).slice(-6);
const wide = { width: 1440, height: 900 };
const project = `Issue ${run}`;
const text = (value: string) => ({ schemaVersion: 1, type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text: value }] }] });

type Issue = { id: string; key: string; version: number; title: string; priority: string; assigneeIds: string[]; dueDate?: string; startDate?: string; description: object; customFields?: { fieldId: string }[] };

async function call<T>(page: Page, method: "GET" | "POST" | "PATCH" | "PUT" | "DELETE", path: string, body?: object, headers: Record<string, string> = {}): Promise<T> {
  const response = await page.request.fetch(`/api/v2${path}`, {
    method, headers: { Origin: base, ...(method !== "GET" && { "Idempotency-Key": crypto.randomUUID() }), ...headers }, ...(body && { data: body }),
  });
  expect(response.ok(), `${method} ${path}: ${String(response.status())} ${await response.text()}`).toBe(true);
  return (response.status() === 204 ? undefined : await response.json()) as T;
}

let ws = "";
let id = "";
let mate: Page;
let mateId = "";
const at = (version: number) => ({ "If-Match": `"${String(version)}"` });
const make = (page: Page, title: string, extra: object = {}) => call<Issue>(page, "POST", `${ws}/issues`, { projectId: id, title, ...extra });
const read = (page: Page, issue: Issue) => call<Issue>(page, "GET", `${ws}/issues/${issue.id}`);
/** The other person changes the issue as it is now. */
const mateEdits = async (issue: Issue, patch: object) => call<Issue>(mate, "PATCH", `${ws}/issues/${issue.id}`, patch, at((await read(mate, issue)).version));
const go = (page: Page, query: string) => page.goto(`/?workspace=${ws.split("/")[2] ?? ""}&${query}`);

async function signIn(page: Page, browser: Browser) {
  await page.setViewportSize(wide);
  await page.goto("/login");
  await login(page);
  await expect(page.getByRole("button", { name: /^Account: / }).first()).toBeAttached();
  if (id) return;
  const workspaces = (await call<{ items: { id: string; slug: string }[] }>(page, "GET", "/workspaces")).items;
  ws = `/workspaces/${workspaces.find((item) => item.slug === "workspace")?.id ?? workspaces[0]?.id ?? ""}`;
  const made = await call<{ id: string; version: number }>(page, "POST", `${ws}/projects`, { slug: `issue-${run}`, key: `I${run.toUpperCase()}`, name: project, visibility: "workspace" });
  const invite = await call<{ token: string }>(page, "POST", `${ws}/invites`, { email: `mate-${run}@example.test`, role: "member" });
  mate = await browser.newPage({ baseURL: base });
  await call(mate, "POST", `${ws}/invites/redeem`, { token: invite.token, displayName: `Mate ${run}`, password: "a second person, for conflicts" });
  mateId = (await call<{ id: string }>(mate, "GET", "/me")).id;
  await call(page, "POST", `${ws}/projects/${made.id}/grants`, { userId: mateId, role: "manager" }, at(made.version));
  id = made.id;
}
test.afterAll(async () => { await mate.close(); });

const said = (page: Page, words: string | RegExp) => expect(page.locator("[aria-live]").filter({ hasText: words }).first()).toBeAttached();

test("P14-001: a card's popups save after the issue was open and someone else changed it, and nobody's assignee is lost", async ({ page, browser }) => {
  await signIn(page, browser);
  const item = await make(page, `Card ${run}`);
  await call(page, "POST", `${ws}/issues/${item.id}/transition`, { toStatus: "todo" }, at(item.version));
  await go(page, `project=${id}`);
  const card = page.locator(`.board [data-issue="${item.id}"]`);
  await card.locator(".card-link").click();
  await expect(page.locator(".issue-view .title-input")).toHaveValue(item.title);
  await page.getByRole("button", { name: "Close issue" }).click();
  await mateEdits(item, { title: `Renamed ${run}` });
  await expect(card).toContainText(`Renamed ${run}`);
  await card.getByRole("button", { name: /^Set priority/u }).click();
  await page.getByRole("option", { name: "High" }).click();
  await expect.poll(async () => (await read(page, item)).priority).toBe("high");
  await expect(card.getByRole("button", { name: /^Priority: High/u })).toBeVisible();
  // Two picks one after the other, the second before the board can show the first.
  await card.getByRole("button", { name: /assignee/iu }).click();
  const people = page.getByRole("dialog", { name: /assignee/iu });
  await people.getByRole("option").first().click();
  await people.getByRole("option", { name: `Mate ${run}` }).click();
  await expect.poll(async () => (await read(page, item)).assigneeIds.length).toBe(2);
});

test("P14-002: View settings and Edit columns do not undo someone else's change", async ({ page, browser }) => {
  await signIn(page, browser);
  const views = () => allPages<{ id: string; name: string; version: number; scopeId?: string; scope: string; query: object; display: object }>(page, `${ws}/views`);
  await go(page, `project=${id}`);
  await viewAction(page, "View settings");
  const dialog = page.locator("dialog[open]");
  await expect(dialog.getByLabel("View name")).toBeVisible();
  const view = (await views()).find((item) => item.scopeId === id);
  if (!view) throw new Error("no board view");
  const theirs = (name: string, background: string) => call<{ version: number }>(mate, "PUT", `${ws}/views/${view.id}`,
    { name, scope: view.scope, scopeId: id, query: view.query, display: { ...view.display, background } }, at(view.version));
  const renamed = await theirs(`Theirs ${run}`, "sage");
  await dialog.getByRole("button", { name: "Save view" }).click();
  await expect(dialog.getByRole("alert")).toContainText("This view changed since you started editing");
  expect((await views()).find((item) => item.id === view.id)?.name).toBe(`Theirs ${run}`);
  await dialog.getByRole("button", { name: "Discard my edits and load it" }).click();
  await expect(dialog.getByLabel("View name")).toHaveValue(`Theirs ${run}`);
  await expect(dialog.getByLabel("Board background")).toHaveValue("sage");
  await dialog.getByLabel("View name").fill(`Mine ${run}`);
  await call(mate, "PUT", `${ws}/views/${view.id}`, { name: "Theirs again", scope: view.scope, scopeId: id, query: view.query, display: view.display }, at(renamed.version));
  await dialog.getByRole("button", { name: "Save view" }).click();
  await dialog.getByRole("button", { name: "Save my edits over the newer version" }).click();
  await expect(dialog).toHaveCount(0);
  expect((await views()).find((item) => item.id === view.id)?.name).toBe(`Mine ${run}`);

  await viewAction(page, "Edit columns");
  await expect(dialog.getByLabel("Column 1")).toBeVisible();
  const columns = await call<{ viewVersion: number; columns: { id: string; name: string; mappings: object[] }[] }>(mate, "GET", `${ws}/views/${view.id}/columns`);
  await call(mate, "PUT", `${ws}/views/${view.id}/columns`, { columns: columns.columns.map((column, index) => index ? column : { ...column, name: `Theirs ${run}` }) }, at(columns.viewVersion));
  await expect(page.locator(".board")).toContainText(`Theirs ${run}`);
  await dialog.getByRole("button", { name: "Save columns" }).click();
  await expect(dialog.getByRole("alert")).toContainText("This board changed since you started editing");
  await dialog.getByRole("button", { name: "Discard my edits and load it" }).click();
  await expect(dialog.getByLabel("Column 1")).toHaveValue(`Theirs ${run}`);

  // Saving over a version without one of the columns makes that column again (review of f275947's fixes).
  await dialog.getByLabel("Column 1").fill(`Mine ${run}`);
  const now = await call<typeof columns>(mate, "GET", `${ws}/views/${view.id}/columns`);
  const last = now.columns.at(-1)?.name ?? "";
  await call(mate, "PUT", `${ws}/views/${view.id}/columns`, { columns: now.columns.slice(0, -1) }, at(now.viewVersion));
  await dialog.getByRole("button", { name: "Save columns" }).click();
  await dialog.getByRole("button", { name: "Save my edits over the newer version" }).click();
  await expect(dialog).toHaveCount(0);
  const saved = (await call<typeof columns>(page, "GET", `${ws}/views/${view.id}/columns`)).columns;
  expect(saved.map((column) => column.name)).toEqual([`Mine ${run}`, ...now.columns.slice(1, -1).map((column) => column.name), last]);
  expect(saved.at(-1)?.mappings).toHaveLength(now.columns.at(-1)?.mappings.length ?? 0);
});

test("P14-003, P14-004: a description edit survives someone else's change of another field, and the trash", async ({ page, browser }) => {
  await signIn(page, browser);
  const item = await make(page, `Draft ${run}`, { description: text("Before.") });
  await go(page, `issue=${item.key}`);
  const editor = page.getByRole("textbox", { name: "Description" });
  await expect(editor).toContainText("Before.");
  await editor.click();
  await page.keyboard.press("End");
  await page.keyboard.type(" Mine.");
  await mateEdits(item, { priority: "urgent" });
  await expect.poll(async () => JSON.stringify((await read(page, item)).description)).toContain("Before. Mine.");
  expect((await read(page, item)).priority).toBe("urgent");
  await expect(page.locator(".description-field [role=alert]")).toHaveCount(0);

  // The same field is still a conflict, with both texts kept.
  await page.keyboard.type(" More.");
  await mateEdits(item, { description: text("Theirs.") });
  await expect(page.locator(".description-field [role=alert]")).toContainText("This issue changed since you started editing");
  await call(mate, "DELETE", `${ws}/issues/${item.id}`, undefined, at((await read(mate, item)).version));
  await expect(page.locator(".issue-view")).toContainText(`${item.key} was moved to the trash.`);
  await expect(page.getByLabel(`Description of ${item.key}`)).toHaveValue("Before. Mine. More.");
  await page.getByRole("button", { name: `Restore ${item.key}` }).click();
  await expect(editor).toContainText("Before. Mine. More.");
  await page.getByRole("button", { name: "Discard my edits" }).click();
  await expect(editor).toHaveText("Theirs.");
});

test("a description edit made at the moment an earlier save is answered is saved too", async ({ page, browser }) => {
  await signIn(page, browser);
  const item = await make(page, `Autosave ${run}`);
  // The first save's answer arrives with an edit in the same task, before the page has drawn that edit.
  await page.addInitScript(() => {
    const send = window.fetch.bind(window);
    let left = 1;
    window.fetch = async (...args) => {
      const request = new Request(...args);
      const response = await send(request);
      if (request.method !== "PATCH" || !left--) return response;
      const body = await response.text();
      const late = () => {
        const field = document.querySelector<HTMLElement & { editor?: { commands: { insertContent: (text: string) => boolean } } }>(".description-field .ProseMirror");
        field?.editor?.commands.insertContent(" and late");
        return body;
      };
      return Object.assign(new Response(null, response), { text: () => Promise.resolve().then(late), json: () => Promise.resolve().then(() => JSON.parse(late()) as unknown) });
    };
  });
  await go(page, `project=${id}&tab=issues&issue=${item.key}`);
  const editor = page.getByRole("region", { name: new RegExp(item.key, "u") }).getByRole("textbox", { name: "Description" });
  await editor.click();
  await page.keyboard.type("Early");
  await expect(editor).toHaveText("Early and late");
  await expect.poll(async () => JSON.stringify((await read(page, item)).description)).toContain("Early and late");
});

test("P12-006: a field dialog saves over a change of another field, and says what the same field is now", async ({ page, browser }) => {
  await signIn(page, browser);
  const item = await make(page, `Menu ${run}`);
  await go(page, `issue=${item.key}`);
  const dialog = page.locator("dialog[open]");
  const open = async (action: string) => {
    await page.getByRole("button", { name: `Actions for ${item.key}`, exact: true }).click();
    // Opening an issue that is open already would only add a history entry (P12-019).
    await expect(page.getByRole("menuitem", { name: "Open", exact: true })).toHaveCount(0);
    await page.getByRole("menuitem", { name: action, exact: true }).click();
  };
  await open("Priority…");
  await mateEdits(item, { title: `Menu again ${run}` });
  await dialog.getByLabel("Priority").selectOption("high");
  await dialog.getByRole("button", { name: "Save" }).click();
  await expect(dialog).toHaveCount(0);
  await open("Priority…");
  await mateEdits(item, { priority: "low" });
  await dialog.getByLabel("Priority").selectOption("urgent");
  await dialog.getByRole("button", { name: "Save" }).click();
  await expect(dialog.getByRole("alert")).toContainText("It is now: Low.");
  await dialog.getByRole("button", { name: "Save" }).click();
  await expect(dialog).toHaveCount(0);
  expect((await read(page, item))).toMatchObject({ priority: "urgent", title: `Menu again ${run}` });
});

test("P19-001, P18-005: project settings keep what is typed while the project changes under them", async ({ page, browser }) => {
  await signIn(page, browser);
  const rule = await call<{ id: string }>(page, "POST", `${ws}/projects/${id}/automations`, { name: `Rule ${run}`, draft: { schemaVersion: 1, trigger: { type: "issue.created" }, nodes: [], edges: [] } });
  await call(page, "POST", `${ws}/fields`, { name: `Extra ${run}`, kind: "short-text", active: true });
  await go(page, `settings=projects&item=${id}`);
  await page.getByRole("button", { name: `Open Rule ${run}` }).click();
  const name = page.getByLabel("Rule name", { exact: true });
  await name.fill(`Unsaved ${run}`);
  await page.getByLabel(`Require Extra ${run} on Bug`).check();
  // A required field is a used one.
  await expect(page.getByLabel(`Use Extra ${run} on Bug`)).toBeChecked();
  await page.getByLabel(`Use Extra ${run} on Task`).check();
  await page.getByRole("button", { name: "Save Task" }).click();
  await said(page, "Task saved.");
  const now = await call<{ version: number }>(mate, "GET", `${ws}/projects/${id}`);
  await call(mate, "PATCH", `${ws}/projects/${id}`, { name: `${project} renamed` }, at(now.version));
  await expect(page.getByLabel("Project name", { exact: true })).toHaveValue(`${project} renamed`);
  await expect(name).toHaveValue(`Unsaved ${run}`);
  await expect(page.getByLabel(`Require Extra ${run} on Bug`)).toBeChecked();
  await expect(page.getByLabel(`Use Extra ${run} on Task`)).toBeChecked();
  await page.getByRole("button", { name: "Save Bug" }).click();
  await said(page, "Bug saved.");
  // Someone's change to the same rule: saving asks.
  const rules = (await call<{ items: { id: string; version: number; draft: object }[] }>(mate, "GET", `${ws}/projects/${id}/automations`)).items;
  const theirs = rules.find((item) => item.id === rule.id);
  await call(mate, "PUT", `${ws}/projects/${id}/automations/${rule.id}`, { name: `Theirs ${run}`, draft: theirs?.draft }, at(theirs?.version ?? 0));
  // The change may show before the press, which then finds Save turned off.
  await page.getByRole("button", { name: "Save draft" }).first().click({ timeout: 3000 }).catch(() => undefined);
  await expect(page.locator(".automation-editor")).toContainText("This rule changed since you started editing");
  // Leaving asks too.
  await page.getByRole("link", { name: "Inbox" }).first().click();
  await page.getByRole("dialog").getByRole("button", { name: "Cancel" }).click();
  await expect(name).toHaveValue(`Unsaved ${run}`);
  await page.getByRole("button", { name: "Save my edits over the newer version" }).click();
  await expect.poll(async () => (await call<{ items: { id: string; name: string }[] }>(page, "GET", `${ws}/projects/${id}/automations`)).items.find((item) => item.id === rule.id)?.name).toBe(`Unsaved ${run}`);
});

test("P05-010, P10-008: a dashboard asks before its edits are left, and a milestone edit survives a conflict", async ({ page, browser }) => {
  await signIn(page, browser);
  const board = await call<{ id: string }>(page, "POST", `${ws}/dashboards`, { name: `Dash ${run}`, scope: "personal", widgets: [] });
  await go(page, `page=dashboards&item=${board.id}`);
  await page.getByRole("button", { name: "Edit dashboard" }).click();
  await page.getByLabel("Dashboard name").fill(`Dash changed ${run}`);
  await page.getByRole("link", { name: "Inbox" }).first().click();
  const ask = page.locator("dialog[open]");
  await expect(ask).toContainText("Leave without saving?");
  await ask.getByRole("button", { name: "Cancel" }).click();
  await expect(page.getByLabel("Dashboard name")).toHaveValue(`Dash changed ${run}`);
  await page.getByRole("button", { name: "Save dashboard" }).click();
  await expect(page.getByRole("heading", { name: `Dash changed ${run}` })).toBeVisible();

  const milestones = `${ws}/projects/${id}/milestones`;
  const made = await call<{ id: string; version: number }>(page, "POST", milestones, { name: `Stone ${run}`, description: "", releaseNotes: "" });
  await go(page, `project=${id}&tab=milestones`);
  await page.getByRole("button", { name: `Edit Stone ${run}` }).click();
  await ask.getByLabel("Description").fill("Mine");
  await call(mate, "PUT", `${milestones}/${made.id}`, { name: `Stone moved ${run}`, description: "", releaseNotes: "", state: "open" }, at(made.version));
  await ask.getByRole("button", { name: "Save milestone" }).click();
  await expect(ask.getByRole("alert")).toContainText("This milestone changed since you started editing");
  await expect(ask.getByLabel("Description")).toHaveValue("Mine");
  await ask.getByRole("button", { name: "Discard my edits and load it" }).click();
  await expect(ask.getByLabel("Milestone name")).toHaveValue(`Stone moved ${run}`);
});

test("P13-002, P13-004, P16-017: an attached image stays while typing goes on, and the toolbars work from the keyboard", async ({ page, browser }) => {
  await signIn(page, browser);
  const item = await make(page, `Editor ${run}`, { description: text("Look:") });
  await go(page, `issue=${item.key}`);
  const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==", "base64");
  const field = page.locator(".description-field");
  const editor = field.getByRole("textbox", { name: "Description" });
  await editor.click();
  await page.keyboard.press("End");
  await field.locator("input[type=file]").setInputFiles({ name: "shot.png", mimeType: "image/png", buffer: png });
  await expect(editor.locator("img")).toHaveCount(1);
  await page.keyboard.type("and more");
  await expect(editor.locator("img")).toHaveCount(1);
  await expect.poll(async () => JSON.stringify((await read(page, item)).description)).toMatch(/Look:.*schoty-attachment:.*and more/u);
  // The change is listed with the file's name (P13-010), and the thumbnail opens the image (P13-017).
  await expect(page.locator(".activity")).toContainText("Added the attachment shot.png");
  await expect(page.getByRole("link", { name: "Open shot.png (new tab)" })).toHaveAttribute("href", /inline=true$/u);

  const box = page.locator(".composer").first();
  const comment = box.getByRole("textbox", { name: "Add a comment" });
  await comment.click();
  await box.locator("input[type=file]").setInputFiles({ name: "shot2.png", mimeType: "image/png", buffer: png });
  await expect(comment.locator("img")).toHaveCount(1);
  await page.keyboard.type("Seen");
  await page.keyboard.press("Enter");
  await expect(page.locator(".entry.comment").first()).toContainText("Seen");
  await expect(page.locator(".entry.comment").first().locator("img.schoty-image")).toHaveCount(1);

  await editor.getByText("Look:").dblclick();
  await page.keyboard.press("Alt+F10");
  const format = page.getByRole("toolbar", { name: "Formatting" });
  await expect(format.getByRole("button", { name: "Heading 1" })).toBeFocused();
  await page.keyboard.press("ArrowRight");
  await expect(format.getByRole("button", { name: "Heading 2" })).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(editor).toBeFocused();
  const insert = field.getByRole("toolbar", { name: "Insert" });
  await expect(insert.locator(":scope > button[tabindex='0']")).toHaveCount(1);
  await insert.getByRole("button", { name: "Attach files" }).focus();
  await page.keyboard.press("ArrowRight");
  await expect(insert.getByRole("button", { name: "Table" })).toBeFocused();
});

test("P12-002, P12-010, P12-017, P13-008, P14-008: status choices, finished sub-issues, the way to the properties and edited comments", async ({ page, browser }) => {
  await signIn(page, browser);
  const parent = await make(page, `Parent ${run}`);
  for (const [title, status] of [["One", "done"], ["Two", "canceled"]] as const) {
    const child = await make(page, `${title} ${run}`, { parentId: parent.id });
    await call(page, "POST", `${ws}/issues/${child.id}/transition`, { toStatus: status }, at(child.version));
  }
  const comments = `${ws}/issues/${parent.id}/comments`;
  const comment = await call<{ id: string; version: number }>(page, "POST", comments, { body: text("First words") }, at((await read(page, parent)).version));
  await go(page, `issue=${parent.key}`);
  await expect(page.locator(".subissues-done")).toContainText("All sub-issues are done or canceled");
  const skip = page.getByRole("link", { name: "Skip to the properties" });
  await skip.focus();
  await page.keyboard.press("Enter");
  await expect(page.locator("#issue-aside")).toBeFocused();
  await page.getByRole("button", { name: `Actions for ${parent.key}`, exact: true }).click();
  await page.getByRole("menuitem", { name: "Change status…" }).click();
  const dialog = page.locator("dialog[open]");
  await expect(dialog.getByRole("button", { name: /^Move to /u })).toHaveCount(4);
  await dialog.getByRole("button", { name: "Move to In progress" }).click();
  await expect(dialog).toHaveCount(0);
  await expect(page.locator('.issue-aside [data-prop="Status"]')).toContainText("In progress");

  await page.getByRole("button", { name: "More actions for the comment by You" }).click();
  await page.getByRole("menuitem", { name: "Edit" }).click();
  const field = dialog.getByRole("textbox", { name: "Comment" });
  await expect(field).toContainText("First words");
  await field.press("Control+a");
  await field.press("Backspace");
  await expect(dialog.getByRole("button", { name: "Save comment" })).toBeDisabled();
  await expect(dialog).toContainText("A comment needs some text.");
  await field.pressSequentially("Rewritten");
  await call(mate, "DELETE", `${comments}/${comment.id}`, undefined, at(comment.version));
  await dialog.getByRole("button", { name: "Save comment" }).click();
  await expect(dialog.getByRole("alert")).toContainText("This comment was deleted");
  await expect(field).toContainText("Rewritten");
});

test("P11-001 to P11-011: New issue shows and keeps what a template and the user set, and its parts stay in place", async ({ page, browser }) => {
  await signIn(page, browser);
  const points = await call<{ id: string }>(page, "POST", `${ws}/fields`, { name: `Points ${run}`, kind: "integer", active: true, minimum: "0", maximum: "100" });
  const p = await call<{ version: number }>(page, "GET", `${ws}/projects/${id}`);
  await call(page, "PUT", `${ws}/projects/${id}/issue-types/task`, { active: true, fields: [{ fieldId: points.id, required: false }] }, at(p.version));
  const template = (name: string, extra: object) => call(page, "POST", `${ws}/projects/${id}/templates`, { name, type: "task", title: `From ${name}`, priority: "high", labelIds: [], assigneeIds: [], customFields: [], ...extra });
  await template("Dated", { startOffsetDays: 2, dueOffsetDays: 7, customFields: [{ fieldId: points.id, value: { integer: 5 } }] });
  await template("Plain", {});
  await go(page, `project=${id}`);
  const form = page.locator(".new-issue-form");
  const chip = (name: RegExp) => form.getByRole("button", { name });
  const pick = async (name: string) => { await chip(/^Template/u).click(); await page.getByRole("option", { name }).click(); };
  await page.locator(".view-head").getByRole("button", { name: "New issue" }).click();
  const title = form.getByLabel("Title");
  await title.fill("x");
  await title.fill("");
  await pick("Dated");
  await expect(title).toHaveValue("From Dated");
  await expect(chip(/^Fields/u)).toContainText("1 set");
  await expect(chip(/^Start date/u)).toContainText("Starts");
  await chip(/^Priority/u).click();
  await page.getByRole("option", { name: "Low" }).click();
  await pick("Plain");
  await expect(chip(/^Priority/u)).toContainText("Low");
  await pick("Dated");
  for (const date of [/^Start date/u, /^Due date/u]) {
    await chip(date).click();
    await page.getByRole("button", { name: "Clear" }).click();
  }
  await chip(/^Fields/u).click();
  const value = page.getByLabel(`Points ${run}`);
  await expect(value).toHaveValue("5");
  await value.fill("150");
  await page.keyboard.press("Escape");
  await form.getByRole("button", { name: "Create issue" }).click();
  await expect(form.locator("> [role=alert]")).toContainText(`Points ${run} takes a whole number from 0 to 100.`);
  await value.fill("6");
  await page.keyboard.press("Escape");

  // A long description scrolls between the header and the footer, at each size.
  const editor = form.getByRole("textbox", { name: "Description" });
  await editor.click();
  for (let line = 0; line < 25; line++) { await page.keyboard.type(String(line)); await page.keyboard.press("Enter"); }
  for (const size of [{ width: 390, height: 844 }, { width: 844, height: 390 }, { width: 320, height: 256 }, wide]) {
    await page.setViewportSize(size);
    const reachable = (name: string) => form.getByRole("button", { name }).evaluate((element) => {
      const box = element.getBoundingClientRect();
      return element.contains(document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2));
    });
    await expect.poll(() => reachable("Close"), `Close at ${String(size.width)}`).toBe(true);
    await expect.poll(() => reachable("Create issue"), `Create at ${String(size.width)}`).toBe(true);
    await form.evaluate((element) => { element.scrollTop = 0; });
    const [crumbs, body] = [await form.locator(".new-issue-crumbs").boundingBox(), await form.locator(".new-issue-body").boundingBox()];
    expect((crumbs?.y ?? 0) + (crumbs?.height ?? 0), `header above the text at ${String(size.width)}`).toBeLessThanOrEqual((body?.y ?? 0) + 1);
  }
  await form.getByRole("button", { name: "Create issue" }).click();
  await expect(page.locator(".issue-view .title-input")).toHaveValue("From Dated");
  const found = (await call<{ items: Issue[] }>(page, "GET", `${ws}/issues?projectId=${id}&limit=100`)).items.find((item) => item.title === "From Dated");
  if (!found) throw new Error("not created");
  const issue = await read(page, found);
  expect(issue.dueDate ?? null).toBeNull();
  expect(issue.startDate ?? null).toBeNull();
  expect(issue.priority).toBe("low");
  expect(JSON.stringify(issue.customFields)).toContain("\"integer\":6");
});

test("a title typed while an earlier title is being saved is kept and saved too", async ({ page, browser }) => {
  await signIn(page, browser);
  const item = await make(page, `Title ${run}`);
  await go(page, `project=${id}&tab=issues&issue=${item.key}`);
  const title = page.getByRole("region", { name: new RegExp(item.key, "u") }).getByRole("textbox", { name: "Title" });
  let answer = () => {};
  const held = new Promise<void>((resolve) => { answer = resolve; });
  await page.route(`**/issues/${item.id}`, async (route) => { if (route.request().method() === "PATCH") await held; await route.continue(); });
  await title.fill(`First ${run}`);
  await title.press("Enter");
  await expect(title).toHaveAttribute("aria-busy", "true");
  await title.press("End");
  await page.keyboard.type(" and more");
  await title.blur();
  answer();
  await expect.poll(async () => (await read(page, item)).title).toBe(`First ${run} and more`);
  await expect(title).toHaveValue(`First ${run} and more`);
});
