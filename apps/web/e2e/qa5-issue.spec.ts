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
  const response = await page.request.fetch(`/api/v4${path}`, {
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
  await expect(dialog.getByRole("combobox", { name: "Board background" })).toHaveAttribute("data-value", "sage");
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

test("P12-006: a property's popup saves over a change of another field, and says what the same field is now", async ({ page, browser }) => {
  await signIn(page, browser);
  const item = await make(page, `Menu ${run}`);
  await go(page, `issue=${item.key}`);
  const popup = page.getByRole("dialog", { name: `Priority: ${item.key}` });
  const open = async (action: string) => {
    await page.getByRole("button", { name: `Actions for ${item.key}`, exact: true }).click();
    // Opening an issue that is open already would only add a history entry (P12-019).
    await expect(page.getByRole("menuitem", { name: "Open", exact: true })).toHaveCount(0);
    await page.getByRole("menuitem", { name: action, exact: true }).click();
  };
  await open("Priority…");
  await expect(popup).toBeVisible();
  await mateEdits(item, { title: `Menu again ${run}` });
  await popup.getByRole("option", { name: "High" }).click();
  await expect(popup).toHaveCount(0);
  await said(page, `Set the priority of ${item.key} to High.`);
  await open("Priority…");
  await expect(popup).toBeVisible();
  await mateEdits(item, { priority: "low" });
  await popup.getByRole("option", { name: "Urgent" }).click();
  // Not over their choice: it says what they set, and choosing again replaces it.
  await said(page, `Someone changed the priority of ${item.key} meanwhile. It is now: Low. Choose again to replace it.`);
  expect((await read(page, item)).priority).toBe("low");
  await open("Priority…");
  await popup.getByRole("option", { name: "Urgent" }).click();
  await said(page, `Set the priority of ${item.key} to Urgent.`);
  expect((await read(page, item))).toMatchObject({ priority: "urgent", title: `Menu again ${run}` });

  // The dialogs that stay, for several values in one Save, keep the choice open instead.
  const label = async (name: string) => (await call<{ id: string }>(page, "POST", `${ws}/labels`, { name, projectId: id })).id;
  const theirs = await label(`other-${run}`), mine = await label(`own-${run}`);
  const dialog = page.locator("dialog[open]");
  await open("Labels…");
  await mateEdits(item, { labelIds: [theirs] });
  await dialog.getByRole("combobox", { name: "Labels" }).click();
  await dialog.getByRole("option", { name: `own-${run}` }).click();
  await dialog.getByRole("button", { name: "Save" }).click();
  await expect(dialog.getByRole("alert")).toContainText(`It is now: other-${run}.`);
  await dialog.getByRole("button", { name: "Save" }).click();
  await expect(dialog).toHaveCount(0);
  expect((await call<{ labelIds: string[] }>(page, "GET", `${ws}/issues/${item.id}`)).labelIds).toEqual([mine]);
});

test("P19-001, P18-005: project settings keep what is typed while the project changes under them", async ({ page, browser }) => {
  await signIn(page, browser);
  const rule = await call<{ id: string }>(page, "POST", `${ws}/projects/${id}/automations`, { name: `Rule ${run}`, draft: { schemaVersion: 1, trigger: { type: "issue.created" }, nodes: [], edges: [] } });
  await call(page, "POST", `${ws}/fields`, { name: `Extra ${run}`, kind: "short-text", active: true });
  await go(page, `settings=projects&item=${id}`);
  // A project's settings show one group at a time; a part's link opens its group, and the others keep what is typed in them.
  const part = (label: string) => page.getByRole("navigation", { name: "Project settings" }).getByRole("link", { name: label, exact: true }).click();
  await part("Automations");
  await page.getByRole("button", { name: `Open Rule ${run}` }).click();
  const name = page.getByLabel("Rule name", { exact: true });
  await name.fill(`Unsaved ${run}`);
  await part("Issue types");
  await page.getByRole("button", { name: "Edit Bug", exact: true }).click();
  await page.getByLabel(`Required: Extra ${run} on Bug`).check();
  // A required field is a used one.
  await expect(page.getByLabel(`Use Extra ${run} on Bug`)).toBeChecked();
  await page.getByRole("button", { name: "Edit Task", exact: true }).click();
  await page.getByLabel(`Use Extra ${run} on Task`).check();
  await page.getByRole("button", { name: "Save Task", exact: true }).click();
  await said(page, "Task saved.");
  const now = await call<{ version: number }>(mate, "GET", `${ws}/projects/${id}`);
  await call(mate, "PATCH", `${ws}/projects/${id}`, { name: `${project} renamed` }, at(now.version));
  await part("General");
  await expect(page.getByLabel("Project name", { exact: true })).toHaveValue(`${project} renamed`);
  await part("Issue types");
  await expect(name).toHaveValue(`Unsaved ${run}`);
  await expect(page.getByLabel(`Required: Extra ${run} on Bug`)).toBeChecked();
  await page.getByRole("button", { name: "Edit Task", exact: true }).click();
  await expect(page.getByLabel(`Use Extra ${run} on Task`)).toBeChecked();
  await page.getByRole("button", { name: "Cancel Task", exact: true }).click();
  await page.getByRole("button", { name: "Save Bug", exact: true }).click();
  await said(page, "Bug saved.");
  // Someone's change to the same rule: saving asks.
  const rules = (await call<{ items: { id: string; version: number; draft: object }[] }>(mate, "GET", `${ws}/projects/${id}/automations`)).items;
  const theirs = rules.find((item) => item.id === rule.id);
  await call(mate, "PUT", `${ws}/projects/${id}/automations/${rule.id}`, { name: `Theirs ${run}`, draft: theirs?.draft }, at(theirs?.version ?? 0));
  await part("Automations");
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
  await page.locator(".empty-state").getByRole("button", { name: "Edit dashboard" }).click();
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
  // Edit is in the row's "…" (Laws of UX: Hick's law).
  await page.getByRole("button", { name: `More actions for Stone ${run}` }).click();
  await page.getByRole("menuitem", { name: "Edit…" }).click();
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
  // The most used formats come first (Laws of UX: serial position); the rare ones wait behind "More formats".
  await expect(format.getByRole("button", { name: "Bold" })).toBeFocused();
  await page.keyboard.press("ArrowRight");
  await expect(format.getByRole("button", { name: "Italic" })).toBeFocused();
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
  const statuses = page.getByRole("dialog", { name: `Status: ${parent.key}` });
  await expect(statuses.getByRole("option")).toHaveCount(5);
  await statuses.getByRole("option", { name: "In progress" }).click();
  await expect(statuses).toHaveCount(0);
  const dialog = page.locator("dialog[open]");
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

// Review of the fixes: what is typed around a save, a failed save or a closed view is neither lost nor overwritten.
/** Holds the first matching change until the returned function is called; the ones after it go through. */
async function hold(page: Page, url: string, method: string) {
  let release = () => {};
  const held = new Promise<void>((resolve) => { release = resolve; });
  let first = true;
  await page.route(url, async (route) => {
    if (route.request().method() === method && first) { first = false; await held; }
    await route.continue();
  });
  return () => { release(); };
}
const commentsOf = async (page: Page, issue: Issue) => (await call<{ items: { body: object }[] }>(page, "GET", `${ws}/issues/${issue.id}/comments`)).items.map((item) => JSON.stringify(item.body));
const view = (page: Page, issue: Issue) => page.getByRole("region", { name: new RegExp(issue.key, "u") });
const openIssue = async (page: Page, issue: Issue) => { await go(page, `project=${id}&tab=issues&mode=backlog&issue=${issue.key}`); await expect(view(page, issue).getByRole("textbox", { name: "Description" })).toBeVisible(); };
const words = async (page: Page, issue: Issue) => JSON.stringify((await read(page, issue)).description);

test("a link applied in the comment box or the New issue dialog does not send it", async ({ page, browser }) => {
  await signIn(page, browser);
  const item = await make(page, `Link ${run}`);
  await openIssue(page, item);
  const link = async () => {
    await page.keyboard.type("the docs");
    await page.keyboard.press("Shift+Home");
    await page.keyboard.press("Control+k");
    await page.getByLabel("Link address").fill("https://example.com/docs");
    await page.keyboard.press("Enter");
    await expect(page.getByLabel("Link address")).toHaveCount(0);
  };
  const box = view(page, item).getByRole("textbox", { name: "Add a comment" });
  await box.click();
  await link();
  await expect(box.locator("a")).toHaveText("the docs");
  expect(await commentsOf(page, item)).toHaveLength(0);
  await page.getByRole("button", { name: "Send comment" }).click();
  await expect.poll(async () => (await commentsOf(page, item)).join()).toContain("https://example.com/docs");

  await go(page, `project=${id}`);
  await page.locator(".view-head").getByRole("button", { name: "New issue" }).click();
  const form = page.locator(".new-issue-form");
  await form.getByLabel("Title").fill(`Linked ${run}`);
  await form.getByRole("textbox", { name: "Description" }).click();
  await link();
  await expect(form.getByRole("textbox", { name: "Description" }).locator("a")).toHaveText("the docs");
  await form.getByRole("button", { name: "Create issue" }).click();
  await expect(page.locator(".issue-view .title-input")).toHaveValue(`Linked ${run}`);
  await expect(page.locator(".issue-view .description-field a")).toHaveText("the docs");
});

test("text put back while its replacement is being saved is saved after it, and a failure before a good save is not left standing", async ({ page, browser }) => {
  await signIn(page, browser);
  const item = await make(page, `Undo ${run}`, { description: text("Original") });
  await openIssue(page, item);
  const field = view(page, item).locator(".description-field");
  const editor = field.getByRole("textbox", { name: "Description" });
  let release = await hold(page, `**/issues/${item.id}`, "PATCH");
  await editor.click();
  await page.keyboard.press("End");
  await page.keyboard.type(" wrong");
  await expect(field).toContainText("Saving…");
  for (let at = 0; at < 6; at++) await page.keyboard.press("Backspace");
  release();
  await expect.poll(async () => (await read(page, item)).version).toBeGreaterThan(item.version + 1);
  expect(await words(page, item)).toContain('"Original"');
  await expect(editor).toHaveText("Original");
  await expect(field).toContainText("Saved");
  await page.unroute(`**/issues/${item.id}`);

  // The same for the title.
  const title = view(page, item).getByRole("textbox", { name: "Title" });
  release = await hold(page, `**/issues/${item.id}`, "PATCH");
  await title.fill("Wrong title");
  await title.press("Enter");
  await expect(title).toHaveAttribute("aria-busy", "true");
  await title.fill(item.title);
  await title.blur();
  release();
  await expect(title).toHaveAttribute("aria-busy", "false");
  await expect.poll(async () => (await read(page, item)).title).toBe(item.title);
  await expect(title).toHaveValue(item.title);
  await page.unroute(`**/issues/${item.id}`);

  // The first save fails after typing went on; the second one, already waiting, brings everything.
  let fail = () => {};
  const failing = new Promise<void>((resolve) => { fail = resolve; });
  let first = true;
  await page.route(`**/issues/${item.id}`, async (route) => {
    if (route.request().method() !== "PATCH" || !first) { await route.continue(); return; }
    first = false;
    await failing;
    await route.abort();
  });
  await editor.click();
  await page.keyboard.press("End");
  await page.keyboard.type(" one");
  await expect(field).toContainText("Saving…");
  await page.keyboard.type(" two");
  await expect(field).toContainText("Saving…");
  fail();
  await expect.poll(() => words(page, item)).toContain("Original one two");
  await expect(field).toContainText("Saved");
  await expect(field.getByRole("alert")).toHaveCount(0);
});

test("a comment takes no typing while it is sent, and waits for a file still uploading", async ({ page, browser }) => {
  await signIn(page, browser);
  const item = await make(page, `Send ${run}`);
  await openIssue(page, item);
  const box = view(page, item).getByRole("textbox", { name: "Add a comment" });
  const answer = await hold(page, `**/issues/${item.id}/comments`, "POST");
  await box.click();
  await page.keyboard.type("First");
  await page.keyboard.press("Enter");
  await expect(box).toHaveAttribute("contenteditable", "false");
  await page.keyboard.type("lost?");
  await expect(box).toHaveText("First");
  answer();
  await expect(box).toHaveText("");
  await expect(box).toBeFocused();
  await page.keyboard.type("Second");
  await expect(box).toHaveText("Second");
  // A refused comment leaves the box ready to go on where the caret was.
  await page.unroute(`**/issues/${item.id}/comments`);
  await page.route(`**/issues/${item.id}/comments`, (route) => route.request().method() === "POST" ? route.abort() : route.continue());
  await page.keyboard.press("Enter");
  await expect(view(page, item).locator(".composer [role=alert]")).toBeVisible();
  await expect(box).toBeFocused();
  await page.keyboard.type(" try");
  await expect(box).toHaveText("Second try");
  await page.unroute(`**/issues/${item.id}/comments`);

  const uploaded = await hold(page, "**/attachments/*/content", "PUT");
  await view(page, item).locator(".composer input[type=file]").setInputFiles({ name: "log.txt", mimeType: "text/plain", buffer: Buffer.from("log") });
  await expect(view(page, item).locator(".composer")).toContainText("Uploading.");
  await expect(page.getByRole("button", { name: "Send comment" })).toBeDisabled();
  await box.click();
  await page.keyboard.press("End");
  await page.keyboard.press("Enter");
  await expect(box).toHaveText("Second try");
  uploaded();
  await expect(box.locator("a")).toHaveText("log.txt");
  await page.keyboard.press("Enter");
  await expect(box).toHaveText("");
  const sent = await commentsOf(page, item);
  expect(sent).toHaveLength(2);
  expect(sent.join()).toContain("log.txt");
});

test("a title not saved yet outlives the view, and leaving the page asks", async ({ page, browser }) => {
  await signIn(page, browser);
  const item = await make(page, `Kept ${run}`);
  await openIssue(page, item);
  const title = view(page, item).getByRole("textbox", { name: "Title" });
  const close = () => page.getByRole("button", { name: "Close issue" }).click();
  const reopen = () => page.locator(`[data-issue="${item.id}"] a`).click();
  // Closed while the save fails: opened again, the title is there and is saved.
  await page.route(`**/issues/${item.id}`, (route) => route.request().method() === "PATCH" ? route.abort() : route.continue());
  await title.fill(`Mine ${run}`);
  await close();
  await expect(title).toHaveCount(0);
  await page.unroute(`**/issues/${item.id}`);
  await reopen();
  await expect(title).toHaveValue(`Mine ${run}`);
  await expect.poll(async () => (await read(page, item)).title).toBe(`Mine ${run}`);
  // Typed on while a save runs, then closed and opened again before the answer: saved whole, and no conflict with itself.
  const release = await hold(page, `**/issues/${item.id}`, "PATCH");
  await title.press("End");
  await page.keyboard.type(" and");
  await title.press("Enter");
  await expect(title).toHaveAttribute("aria-busy", "true");
  await page.keyboard.type(" more");
  await close();
  await expect(title).toHaveCount(0);
  await reopen();
  await expect(title).toHaveValue(`Mine ${run} and more`);
  release();
  await expect.poll(async () => (await read(page, item)).title).toBe(`Mine ${run} and more`);
  await expect(title).toHaveAttribute("aria-busy", "false");
  await expect(view(page, item).locator(".title-field .notice")).toHaveCount(0);
  let asked = 0;
  page.on("dialog", (dialog) => { asked++; void dialog.accept(); });
  await page.reload();
  expect(asked, "nothing is left unsaved").toBe(0);
  await title.press("End");
  await page.keyboard.type(" typed");
  await page.reload();
  expect(asked, "a typed title asks").toBe(1);
});

test("custom field values typed during a save, or before the properties were hidden, are kept", async ({ page, browser }) => {
  await signIn(page, browser);
  const field = (name: string) => call<{ id: string }>(page, "POST", `${ws}/fields`, { name: `${name} ${run}`, kind: "short-text", active: true });
  const [one, two] = [await field("One"), await field("Two")];
  const p = await call<{ version: number }>(page, "GET", `${ws}/projects/${id}`);
  await call(page, "PUT", `${ws}/projects/${id}/issue-types/bug`, { active: true, fields: [one, two].map((item) => ({ fieldId: item.id, required: false })) }, at(p.version));
  const item = await make(page, `Fields ${run}`, { type: "bug" });
  await openIssue(page, item);
  const release = await hold(page, `**/issues/${item.id}`, "PATCH");
  await page.locator(".issue-aside").getByRole("button", { name: new RegExp(`^One ${run}`, "u") }).click();
  await page.getByRole("textbox", { name: `One ${run}` }).fill("first");
  await page.getByRole("button", { name: "Save fields" }).click();
  await page.getByRole("textbox", { name: `Two ${run}` }).fill("second");
  release();
  await expect.poll(async () => JSON.stringify((await read(page, item)).customFields)).toContain("first");
  await expect(page.locator(".prop-unsaved")).toHaveCount(1);
  await expect(page.getByRole("textbox", { name: `Two ${run}` })).toHaveValue("second");
  await page.keyboard.press("Escape");
  await page.getByRole("button", { name: "Properties", exact: true }).click();
  await expect(page.locator(".issue-aside")).toHaveCount(0);
  await page.getByRole("button", { name: "Properties", exact: true }).click();
  await page.locator(".issue-aside").getByRole("button", { name: new RegExp(`^Two ${run}`, "u") }).click();
  await page.getByRole("button", { name: "Save fields" }).click();
  await expect.poll(async () => JSON.stringify((await read(page, item)).customFields)).toContain("second");
  await expect(page.locator(".prop-unsaved")).toHaveCount(0);
});

test("trying a failed property save again keeps what someone else did meanwhile", async ({ page, browser }) => {
  await signIn(page, browser);
  const label = async (name: string) => (await call<{ id: string }>(page, "POST", `${ws}/labels`, { name: `${name}-${run}`, projectId: id })).id;
  const [mine, theirs] = [await label("mine"), await label("theirs")];
  const item = await make(page, `Retry ${run}`);
  await openIssue(page, item);
  let failing = true;
  await page.route(`**/issues/${item.id}`, (route) => failing && route.request().method() === "PATCH" ? route.abort() : route.continue());
  const aside = page.locator(".issue-aside");
  await aside.locator("[data-prop=Labels]").click();
  await page.getByRole("option", { name: `mine-${run}` }).click();
  await page.keyboard.press("Escape");
  await expect(aside).toContainText("Your labels edit is still here.");
  await aside.locator("[data-prop=Priority]").click();
  await page.getByRole("option", { name: "Low" }).click();
  await expect(aside).toContainText("Your priority edit is still here.");
  await mateEdits(item, { labelIds: [theirs], priority: "urgent" });
  await expect(aside.locator("[data-prop=Labels]")).toContainText(`theirs-${run}`);
  failing = false;
  // A list takes both; one value asks.
  await aside.getByRole("button", { name: "Try again" }).last().click();
  await expect.poll(async () => (await call<{ labelIds: string[] }>(page, "GET", `${ws}/issues/${item.id}`)).labelIds.sort()).toEqual([mine, theirs].sort());
  await aside.getByRole("button", { name: "Try again" }).click();
  await expect(aside).toContainText("This issue changed since you started editing");
  expect((await read(page, item)).priority).toBe("urgent");
  await aside.getByRole("button", { name: "Save my edits over the newer version" }).click();
  await expect.poll(async () => (await read(page, item)).priority).toBe("low");
});

test("Edit comment asks before it drops what was typed", async ({ page, browser }) => {
  await signIn(page, browser);
  const item = await make(page, `Edit ${run}`);
  await call(page, "POST", `${ws}/issues/${item.id}/comments`, { body: text("As posted") }, at(item.version));
  await openIssue(page, item);
  const edit = async () => {
    await page.getByRole("button", { name: "More actions for the comment by You" }).click();
    await page.getByRole("menuitem", { name: "Edit" }).click();
  };
  const dialog = page.getByRole("dialog", { name: "Edit comment" });
  const field = dialog.getByRole("textbox", { name: "Comment" });
  const question = page.getByRole("dialog", { name: "Discard your changes?" });
  await edit();
  await expect(field).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(dialog).toHaveCount(0);
  await edit();
  await expect(field).toBeFocused();
  await page.keyboard.type(" and rewritten");
  await page.keyboard.press("Escape");
  await question.getByRole("button", { name: "Cancel" }).click();
  await expect(field).toHaveText("As posted and rewritten");
  await dialog.getByRole("button", { name: "Cancel" }).click();
  await question.getByRole("button", { name: "Discard" }).click();
  await expect(dialog).toHaveCount(0);
  await edit();
  await expect(field).toHaveText("As posted");
  await page.keyboard.type(" again");
  await dialog.getByRole("button", { name: "Save comment" }).click();
  await expect(dialog).toHaveCount(0);
  await expect.poll(async () => (await commentsOf(page, item)).join()).toContain("As posted again");
});

test("a long description is saved when its tab is hidden", async ({ page, browser }) => {
  await signIn(page, browser);
  const item = await make(page, `Long ${run}`, { description: { ...text(""), content: Array.from({ length: 70 }, () => text("x".repeat(990)).content[0]) } });
  await openIssue(page, item);
  const editor = view(page, item).getByRole("textbox", { name: "Description" });
  await editor.click();
  await page.keyboard.press("Control+End");
  await page.keyboard.type(" the end");
  await page.evaluate(() => {
    Object.defineProperty(document, "visibilityState", { value: "hidden", configurable: true });
    document.dispatchEvent(new Event("visibilitychange"));
  });
  await expect.poll(() => words(page, item)).toContain(" the end");
  await expect(view(page, item).locator(".description-field [role=alert]")).toHaveCount(0);
});

test("a description meets no conflict over a mentioned issue's new name or its own save, and follows the project's archive", async ({ page, browser }) => {
  await signIn(page, browser);
  const target = await make(page, `Target ${run}`);
  const mention = { type: "issueRef", attrs: { id: target.id, key: target.key } };
  const item = await make(page, `Mentions ${run}`, { description: { schemaVersion: 1, type: "doc", content: [{ type: "paragraph", content: [mention, { type: "text", text: " start" }] }] } });
  await openIssue(page, item);
  const field = view(page, item).locator(".description-field");
  const editor = field.getByRole("textbox", { name: "Description" });
  await expect(editor).toContainText(`Target ${run}`);
  await mateEdits(target, { title: `Renamed target ${run}` });
  await editor.click();
  await page.keyboard.press("Control+End");
  await page.keyboard.type(" mine");
  await mateEdits(item, { priority: "high" });
  await expect.poll(() => words(page, item)).toContain(" start mine");
  await expect(field.getByRole("alert")).toHaveCount(0);

  // Closed and opened again before the closing save is answered.
  const release = await hold(page, `**/issues/${item.id}`, "PATCH");
  await page.keyboard.type(" again");
  await page.getByRole("button", { name: "Close issue" }).click();
  await expect(editor).toHaveCount(0);
  await page.locator(`[data-issue="${item.id}"] a`).click();
  await expect(editor).toContainText("mine again");
  release();
  await expect(field).toContainText("Saved");
  await expect(field.getByRole("alert")).toHaveCount(0);
  expect(await words(page, item)).toContain("mine again");

  // A project of its own, archived and back while the issue is open.
  const other = await call<{ id: string; version: number }>(page, "POST", `${ws}/projects`, { slug: `closing-${run}`, key: `C${run.toUpperCase()}`, name: `Closing ${run}`, visibility: "workspace" });
  const last = await call<Issue>(page, "POST", `${ws}/issues`, { projectId: other.id, title: `Last ${run}`, description: text("Words") });
  await go(page, `project=${other.id}&issue=${last.key}`);
  await expect(editor).toHaveCount(0);
  const words2 = view(page, last).getByRole("textbox", { name: "Description" });
  await expect(words2).toHaveAttribute("contenteditable", "true");
  const version = async () => at((await call<{ version: number }>(page, "GET", `${ws}/projects/${other.id}`)).version);
  await call(page, "POST", `${ws}/projects/${other.id}/archive`, undefined, await version());
  await expect(words2).toHaveAttribute("contenteditable", "false");
  await call(page, "POST", `${ws}/projects/${other.id}/restore`, undefined, await version());
  await expect(words2).toHaveAttribute("contenteditable", "true");
});

test("another project keeps the priority, due date and files of a new issue", async ({ page, browser }) => {
  await signIn(page, browser);
  await go(page, "page=home");
  await page.getByRole("button", { name: "New issue" }).first().click();
  const form = page.locator(".new-issue-form");
  const chip = (name: RegExp) => form.getByRole("button", { name });
  await form.getByLabel("Title").fill(`Moved ${run}`);
  await chip(/^Priority/u).click();
  await page.getByRole("option", { name: "High" }).click();
  await chip(/^Due date/u).click();
  await page.getByLabel("Needs to be completed by this date").fill("2027-03-01");
  await page.keyboard.press("Enter");
  await form.locator("input[type=file]").setInputFiles({ name: "kept.txt", mimeType: "text/plain", buffer: Buffer.from("kept") });
  const before = await chip(/^Project/u).textContent();
  await chip(/^Project/u).click();
  await page.locator("[role=option][aria-selected=false]:visible").first().click();
  await expect(chip(/^Project/u)).not.toHaveText(before ?? "");
  await expect(chip(/^Priority/u)).toContainText("High");
  await expect(chip(/^Due date/u)).toContainText("2027");
  await expect(form.getByRole("list", { name: "Files to attach" })).toContainText("kept.txt");
});

/** Records from now on, once a frame, which parts of an open issue can really be seen, and whether the board can. */
const watchParts = (page: Page) => page.evaluate(() => {
  const parts: Record<string, string> = { title: ".title-input", description: ".description-field .ProseMirror", "sub-issues": ".subissue-row", activity: ".activity-head",
    composer: ".activity > .composer", comments: ".entry.comment", status: '.issue-aside [data-prop="Status"]', priority: '.issue-aside [data-prop="Priority"]', "status history": ".status-history li", path: ".crumb-key" };
  const seen = (selector: string) => [...document.querySelectorAll(selector)].some((element) => element.checkVisibility({ visibilityProperty: true, opacityProperty: true }) && element.getBoundingClientRect().height > 1);
  const stages: string[] = [];
  Object.assign(window, { stages });
  const paint = new MessageChannel();
  const next = () => { requestAnimationFrame(() => { paint.port2.postMessage(0); }); };
  // After the frame is painted, so that what is read is what was shown.
  paint.port1.onmessage = () => {
    const here = Object.keys(parts).filter((part) => seen(`.issue-view ${parts[part] ?? ""}`));
    const stage = here.length === Object.keys(parts).length ? "issue" : here.length > 0 ? `only ${here.join(", ")}` : seen(".board .card") ? "board" : "loader";
    if (stage !== stages.at(-1)) stages.push(stage);
    next();
  };
  next();
});

test("an issue is painted whole: from the board to the issue in one step, or over one loader when it is slow", async ({ page, browser }) => {
  await signIn(page, browser);
  const parent = await make(page, `Whole ${run}`, { description: text("Seen together with everything else.") });
  await call(page, "POST", `${ws}/issues/${parent.id}/transition`, { toStatus: "todo" }, at(parent.version));
  const child = await make(page, `Part ${run}`, { parentId: parent.id });
  await call(page, "POST", `${ws}/issues/${parent.id}/comments`, { body: text("A comment.") }, at((await read(page, parent)).version));
  // What people have to wait for: every read a little, and each of the issue's own a different time.
  let slow = 0;
  await page.route(/\/api\/v4\/workspaces\/[^/]+\/issues\//u, async (route) => {
    const part = new URL(route.request().url()).pathname.split("/").at(-1) ?? "";
    await new Promise((resolve) => { setTimeout(resolve, slow * (1 + part.length % 5)); });
    await route.continue().catch(() => undefined);
  });
  const card = page.locator(`.board [data-issue="${parent.id}"] .card-title`);
  const stages = () => page.evaluate(() => (window as unknown as { stages: string[] }).stages);
  const press = async () => {
    await expect(card).toBeVisible();
    await watchParts(page);
    await card.click();
    await expect(page.locator(".issue-view .status-history li").first()).toBeVisible();
    await expect(page.locator(".issue-view").getByText(child.title, { exact: true })).toBeVisible();
    // Anything late would come now.
    await page.waitForTimeout(500);
  };
  for (const wait of [0, 15, 300]) {
    slow = wait;
    await go(page, `project=${id}`);
    await press();
    // Whether the loader came depends on the machine; a part of an issue never may.
    expect((await stages()).filter((stage) => stage !== "loader"), `reads delayed by ${String(wait)} ms and more`).toEqual(["board", "issue"]);
  }
  // Known already: no loader either.
  slow = 0;
  await page.goBack();
  await press();
  expect(await stages()).toEqual(["board", "issue"]);
  // The page behind did not lose its place in the history, and Back leads straight to it.
  await page.goBack();
  await expect(card).toBeVisible();
});
