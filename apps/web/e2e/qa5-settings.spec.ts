import { expect, test, type Page } from "@playwright/test";
import { base, login } from "./helpers.ts";

// QA run f275947 (2026-12-22), fix agent settings (ADR 0179): what a transition still needs is said and can be filled in
// (P18-001 to P18-004, P18-014 to P18-016, P18-020), workflow drafts (P18-012), fields that are turned off (P18-007 to P18-009),
// project settings, rules and pipelines (P19-*), and controls that only show to people who may use them (P05-007, P07-007,
// P07-008, P08-003, P09-006, P09-007, P12-014, P17-003). "Reader" can view the project and nothing more.
test.describe.configure({ mode: "serial", timeout: 120_000 });

const run = Date.now().toString(36).slice(-5);
const name = `Rules ${run}`;
type Row = { id: string; key: string; version: number; status: string };

let page: Page;
let reader: Page;
let ws = "";
let id = "";
let points = "";
let flow = "";
const tag = (version: number) => ({ "If-Match": `"${String(version)}"` });

async function call<T>(at: Page, method: "GET" | "POST" | "PUT" | "DELETE", path: string, body?: object, headers: Record<string, string> = {}): Promise<T> {
  const response = await at.request.fetch(`/api/v4${path}`, {
    method, headers: { Origin: base, ...(method !== "GET" && { "Idempotency-Key": crypto.randomUUID() }), ...headers }, ...(body && { data: body }),
  });
  expect(response.ok(), `${method} ${path}: ${String(response.status())} ${await response.text()}`).toBe(true);
  return (response.status() === 204 ? undefined : await response.json()) as T;
}
const projectTag = async () => tag((await call<Row>(page, "GET", `${ws}/projects/${id}`)).version);
const go = (at: Page, query: string) => at.goto(`/?workspace=${ws.split("/")[2] ?? ""}&${query}`);
const settings = () => go(page, `settings=projects&item=${id}`);
/** A project's settings show one group at a time (Laws of UX: Hick's law, chunking); a part's link opens its group and goes there. */
const part = (label: string) => page.getByRole("navigation", { name: "Project settings" }).getByRole("link", { name: label, exact: true }).click();
const said = (words: string | RegExp) => expect(page.locator("#announcer")).toHaveText(words);

/** An issue brought along `steps` of the workflow. */
async function issue(title: string, ...steps: string[]) {
  let row = await call<Row>(page, "POST", `${ws}/issues`, { projectId: id, title });
  for (const step of steps) {
    const { items } = await call<{ items: { id: string; name: string }[] }>(page, "GET", `${ws}/issues/${row.id}/transitions`);
    row = await call<Row>(page, "POST", `${ws}/issues/${row.id}/transition`, { transitionId: items.find((item) => item.name === step)?.id,
      ...(step === "Send to review" && { fields: [{ fieldId: points, value: { integer: 3 } }] }) }, tag(row.version));
  }
  return row;
}

test.beforeAll(async ({ browser }) => {
  page = await (await browser.newContext({ baseURL: base, viewport: { width: 1440, height: 900 } })).newPage();
  await page.goto("/login");
  await login(page);
  await expect(page.getByRole("button", { name: /^Account: /u })).toBeVisible();
  const list = (await call<{ items: { id: string; slug: string }[] }>(page, "GET", "/workspaces")).items;
  ws = `/workspaces/${list.find((item) => item.slug === "workspace")?.id ?? list[0]?.id ?? ""}`;
  id = (await call<Row>(page, "POST", `${ws}/projects`, { slug: `rules-${run}`, key: `R${run.toUpperCase()}`, name, visibility: "workspace" })).id;
  points = (await call<Row>(page, "POST", `${ws}/fields`, { name: `Points ${run}`, kind: "integer", active: true, maximum: "13" })).id;
  await call(page, "PUT", `${ws}/projects/${id}/issue-types/task`, { active: true, fields: [{ fieldId: points, required: false }] }, await projectTag());
  const status = (key: string, label: string, category: string) => ({ id: key, name: label, category, color: "#456789" });
  const edge = (label: string, from: string, to: string, more: object = {}) => ({ id: crypto.randomUUID(), name: label, from, to, ...more });
  const made = await call<{ id: string; revision: number }>(page, "POST", `${ws}/workflows`, { name: `Flow ${run}`, definition: { initialStatus: "backlog",
    statuses: [status("backlog", "Backlog", "backlog"), status("todo", "To do", "todo"), status("active", "In progress", "active"), status("done", "Done", "done"),
      status("canceled", "Canceled", "canceled"), status("review", "In review", "active"), status("legacy", "Legacy", "todo")],
    transitions: [edge("Plan", "backlog", "todo"), edge("Start", "todo", "active"), edge("Park", "todo", "legacy"),
      edge("Send to review", "active", "review", { validator: { kind: "field-required", fieldId: points } }),
      edge("Approve and ship", "review", "done", { validator: { kind: "approvals", count: 1 } }), edge("Ship", "review", "done", { validator: { kind: "children-complete" } })] } });
  flow = made.id;
  const preview = await call<{ previewToken: string }>(page, "POST", `${ws}/workflows/${flow}/preview`, { mappings: [] }, tag(made.revision));
  await call(page, "POST", `${ws}/workflows/${flow}/publish`, { mappings: [], previewToken: preview.previewToken }, tag(made.revision));
  const invite = await call<{ token: string }>(page, "POST", `${ws}/invites`, { email: `reader-${run}@example.test`, role: "member" });
  reader = await (await browser.newContext({ baseURL: base, viewport: { width: 1440, height: 900 } })).newPage();
  await call(reader, "POST", `${ws}/invites/redeem`, { token: invite.token, displayName: `Reader ${run}`, password: "a reader who only looks" });
});
test.afterAll(async () => { await reader.context().close(); await page.context().close(); });

test("P18-014, P19-018: a workflow's new statuses get board columns; the settings page has links to its parts", async () => {
  await settings();
  const parts = page.getByRole("navigation", { name: "Project settings" });
  await parts.getByRole("link", { name: "Pipelines" }).click();
  await expect(page.getByRole("heading", { name: "Pipelines", level: 3 })).toBeFocused();
  await expect(page.getByRole("heading", { name: "Pipelines", level: 3 })).toBeInViewport();
  await part("Issue types");
  // The workflow is picked from a searchable list that applies on Enter or a click, and can be undone (BUG-10, SET-06).
  await page.getByRole("combobox", { name: "Workflow for Task" }).click();
  await page.getByRole("listbox").getByRole("option", { name: `Flow ${run} (version 1)` }).click();
  // The built-in default cannot be chosen again, so leaving it asks first.
  await page.getByRole("dialog", { name: `Use Flow ${run} for Task?` }).getByRole("button", { name: `Use Flow ${run}` }).click();
  await page.getByRole("button", { name: "Add columns for Legacy and In review" }).click();
  await said("Added columns for Legacy and In review to the board.");
  await go(page, `project=${id}`);
  await expect(page.locator(".board .column-name")).toHaveText(["To do", "Legacy", "In progress", "In review", "Done", "Canceled"]);
});

test("P18-001 to P18-003: the Status popup says what a transition needs and asks for the missing field", async () => {
  const row = await issue(`Popup ${run}`, "Plan", "Start");
  await go(page, `issue=${row.key}`);
  const chip = page.getByRole("button", { name: /^Status/u });
  await chip.click();
  await page.getByRole("option", { name: `In review Needs Points ${run}` }).click();
  // The form takes the list's place, inside the window and with the focus.
  // A number field takes what people type ("1,000") and reads it (Postel's law): a text field with a numeric keyboard.
  const field = page.getByRole("textbox", { name: `Points ${run}` });
  await expect(field).toBeFocused();
  const box = await page.getByRole("dialog", { name: "Status" }).boundingBox();
  expect((box?.x ?? 0) + (box?.width ?? 0)).toBeLessThanOrEqual(1440);
  await field.fill("5");
  await page.getByRole("button", { name: "Move to In review" }).click();
  await expect(chip).toContainText("In review");
  await chip.click();
  // Every row names the status first; one that would be refused says why and cannot be picked.
  const refused = page.getByRole("option", { name: "Done Approve and ship Not available: it needs 1 approval from other people and has 0" });
  await expect(refused).toHaveAttribute("aria-disabled", "true");
  await expect(page.getByRole("option", { name: "Done Ship" })).not.toHaveAttribute("aria-disabled", "true");
  await page.keyboard.press("Escape");
});

test("ADR 0197: a field is turned on for several types at once, beside a type that is being edited, and edits are not lost", async () => {
  const extra = `Extra ${run}`;
  await call(page, "POST", `${ws}/fields`, { name: extra, kind: "short-text", active: true });
  await settings();
  await part("Issue types");
  const row = page.getByRole("table", { name: `Fields of ${name}` }).getByRole("row", { name: new RegExp(`^${extra}`, "u") });
  await expect(row).toContainText("Not used");
  await page.getByRole("button", { name: "Edit Bug", exact: true }).click();
  await expect(page.getByLabel("Bug accepts new issues")).toBeFocused();
  await page.getByLabel(`Use Points ${run} on Bug`).check();
  await page.getByRole("button", { name: `Edit ${extra}`, exact: true }).click();
  const use = page.getByRole("group", { name: `Use of ${extra}` });
  await expect(use.getByRole("checkbox").first()).toBeFocused();
  await use.getByLabel(`Use ${extra} on Bug`).check();
  await use.getByLabel(`Required: ${extra} on Epic`).check();
  // A required field is a used one.
  await expect(use.getByLabel(`Use ${extra} on Epic`)).toBeChecked();
  // Escape asks, and Cancel keeps the ticks.
  await page.keyboard.press("Escape");
  const question = page.getByRole("dialog", { name: "Discard your changes?" });
  await question.getByRole("button", { name: "Cancel" }).click();
  await page.getByRole("button", { name: `Save ${extra}`, exact: true }).click();
  await said(`${extra} saved.`);
  await expect(row).toContainText("Bug, Epic");
  await expect(page.getByRole("button", { name: `Edit ${extra}`, exact: true })).toBeFocused();
  // The open editor of Bug takes the new field in and keeps its own tick: nothing to choose between.
  await expect(page.getByRole("group", { name: "Bug settings" }).getByLabel(`Use ${extra} on Bug`)).toBeChecked();
  await expect(page.getByLabel(`Use Points ${run} on Bug`)).toBeChecked();
  await expect(page.getByRole("button", { name: "Save my edits over the newer version" })).toHaveCount(0);
  await page.getByRole("button", { name: "Save Bug", exact: true }).click();
  await said("Bug saved.");
  await expect(page.getByRole("table", { name: `Issue types of ${name}` }).getByRole("row", { name: /^Bug/u })).toContainText("2 fields");
});

test("P18-004: quick add reaches a status behind another of its category, or says what stops it", async () => {
  await go(page, `project=${id}&tab=issues`);
  const add = async (status: string) => {
    await page.getByRole("button", { name: `New issue in ${status}`, exact: true }).click();
    await page.getByRole("textbox", { name: `New issue in ${status}` }).fill(`Quick ${status} ${run}`);
    await page.keyboard.press("Enter");
  };
  await add("Legacy");
  await said(/^Created \S+ in Legacy\.$/u);
  await add("In review");
  await said(new RegExp(`^Created \\S+ in Backlog; it can’t go on to In review yet: Points ${run} is empty\\.$`, "u"));
});

test("P18-015, P18-016, P18-020: a refused board move and bulk change name the issue, the way and the reason", async () => {
  const shipping = await issue(`Ship ${run}`, "Plan", "Start", "Send to review");
  const waiting = await issue(`Wait ${run}`, "Plan");
  await go(page, `project=${id}`);
  const card = (row: Row) => page.locator(`.board [data-issue="${row.id}"] .card-link`);
  await card(shipping).focus();
  await page.keyboard.press("Alt+ArrowRight");
  const choice = page.getByRole("dialog", { name: "Choose a transition" });
  await expect(choice).toContainText(`More than one transition leads to Done for ${shipping.key}.`);
  await expect(choice.getByRole("button", { name: "Approve and ship" })).toBeDisabled();
  await choice.getByRole("button", { name: "Ship", exact: true }).click();
  await expect(choice).toHaveCount(0);
  await expect(page.locator(".column", { has: page.getByRole("heading", { name: /^Done/u }) }).locator(`[data-issue="${shipping.id}"]`)).toBeVisible();
  const before = await page.locator(".board").boundingBox();
  // One move at a time: a key press while the last move is being saved moves nothing.
  const idle = () => expect(page.locator(".board")).toHaveAttribute("aria-busy", "false");
  await idle();
  await card(waiting).focus();
  await page.keyboard.press("Alt+ArrowRight");
  await expect(page.locator(".column", { has: page.getByRole("heading", { name: /^Legacy/u }) }).locator(`[data-issue="${waiting.id}"]`)).toBeVisible();
  await idle();
  await card(waiting).focus();
  await page.keyboard.press("Alt+ArrowRight");
  await expect(page.getByRole("alert")).toContainText(`${waiting.key} can’t move from Legacy to In progress`);
  expect((await page.locator(".board").boundingBox())?.y).toBe(before?.y);
  // Its own name: the toast of the move before has a Dismiss too.
  await page.getByRole("button", { name: "Dismiss the message about the move" }).click();
  await expect(page.getByRole("alert")).toHaveCount(0);
  await go(page, `project=${id}&tab=issues`);
  await page.getByRole("checkbox", { name: `Select ${waiting.key}` }).check();
  // A searchable list of the workflow's statuses (Laws of UX: choice overload).
  await page.getByRole("combobox", { name: "Move to status" }).click();
  const statuses = page.getByRole("listbox", { name: "Move to status" }).getByRole("option");
  await expect(statuses).toHaveText(["Backlog", "To do", "Legacy", "In progress", "In review", "Done", "Canceled"]);
  await statuses.filter({ hasText: /^In review$/u }).click();
  await expect(page.getByRole("status").filter({ hasText: "Updated 0 of 1." })).toContainText("its workflow has no transition from Legacy to In review");
});

test("Approvals names the status an approval counts for", async () => {
  const row = await issue(`Named ${run}`, "Plan", "Start", "Send to review");
  await go(page, "page=approvals");
  await expect(page.getByRole("list", { name: "Issues waiting for your approval" }).getByRole("listitem").filter({ hasText: row.key })).toContainText("In review");
});

test("P18-012, P18-013: open transitions ask first, and a draft can be compared and discarded", async () => {
  await go(page, `settings=workflows&item=${flow}`);
  await page.getByRole("button", { name: "Edit a new draft" }).click();
  const open = page.getByRole("checkbox", { name: /^Open transitions/u });
  // It changes at once and can be thrown back: the toast says where it applies and offers Undo (Laws of UX: Tesler's law, Flow).
  await open.click();
  await expect(open).toBeChecked();
  const toast = page.locator("#toast");
  await expect(toast).toContainText(`Task in ${name}`);
  await toast.getByRole("button", { name: "Undo" }).click();
  await expect(open).not.toBeChecked();
  await expect(page.getByText(`Rules for Send to review: Points ${run} is filled in`)).toBeVisible();
  await page.getByText("Compare with version 1, which is in use").click();
  await expect(page.getByRole("heading", { name: "Version 1 (in use)" })).toBeVisible();
  await page.getByRole("button", { name: "Discard draft" }).click();
  await page.getByRole("dialog", { name: `Discard the draft of Flow ${run}?` }).getByRole("button", { name: "Discard draft" }).click();
  await expect(page.getByRole("button", { name: "Edit a new draft" })).toBeVisible();
});

test("a workflow draft being edited is not published without its edits, nor lost to a failed refetch or another admin", async () => {
  const made = await call<{ id: string; revision: number }>(page, "POST", `${ws}/workflows`, { name: `Edited ${run}`, definition: { initialStatus: "todo", transitions: [],
    statuses: [{ id: "todo", name: "To do", category: "todo", color: "#456789" }, { id: "done", name: "Done", category: "done", color: "#456789" }] } });
  await go(page, `settings=workflows&item=${made.id}`);
  const status = page.getByLabel("Name of status 1", { exact: true });
  const preview = page.getByRole("button", { name: /^(Preview changes|Refresh preview)$/u }), publish = page.getByRole("button", { name: "Publish version 1" });
  await preview.click();
  await expect(publish).toBeEnabled();
  await status.fill("Queued");
  await expect(publish).toBeDisabled();
  await expect(preview).toBeDisabled();
  await expect(page.getByText("Save the draft first")).toBeVisible();

  // The server is away for a moment: what is typed stays. Another workflow makes the page read this one again.
  const own = (url: URL) => url.pathname.endsWith(`/workflows/${made.id}`);
  await page.route(own, (route) => route.fulfill({ status: 502, contentType: "text/html", body: "" }));
  await call(page, "POST", `${ws}/workflows`, { name: `Other ${run}`, definition: { initialStatus: "a", transitions: [], statuses: [{ id: "a", name: "A", category: "todo", color: "#456789" }] } });
  await expect(page.getByText("The server could not complete the request.")).toBeVisible();
  await expect(status).toHaveValue("Queued");
  await page.unroute(own);

  // Published elsewhere: the editor stays with the text and says so.
  const { previewToken } = await call<{ previewToken: string }>(page, "POST", `${ws}/workflows/${made.id}/preview`, { mappings: [] }, tag(made.revision));
  await call(page, "POST", `${ws}/workflows/${made.id}/publish`, { mappings: [], previewToken }, tag(made.revision));
  await expect(page.getByRole("alert").filter({ hasText: "This draft was published or discarded elsewhere while you were editing it; version 1 is in use" })).toBeVisible();
  await expect(status).toHaveValue("Queued");
  await expect(page.getByRole("button", { name: "Save draft" })).toBeDisabled();
  await page.getByRole("button", { name: "Discard my changes" }).click();
  await page.getByRole("dialog", { name: "Discard your changes?" }).getByRole("button", { name: "Discard changes" }).click();
  await expect(page.getByRole("button", { name: "Edit a new draft" })).toBeVisible();
  await expect(status).toHaveCount(0);
});

test("P18-007 to P18-009: a field change keeps its form, warns about views, and a turned-off field stops no list", async () => {
  const flag = (await call<Row>(page, "POST", `${ws}/fields`, { name: `Flag ${run}`, kind: "boolean", active: true })).id;
  await call(page, "PUT", `${ws}/projects/${id}/issue-types/task`, { active: true, fields: [{ fieldId: points, required: false }, { fieldId: flag, required: false }] }, await projectTag());
  await call(page, "POST", `${ws}/views`, { name: `By flag ${run}`, scope: "personal", query: { filter: { kind: "project", id } }, display: { layout: "list", grouping: "field", groupFieldId: flag, columns: [] } });
  await go(page, "settings=fields");
  await page.getByRole("button", { name: `Edit Points ${run}` }).click();
  await page.getByLabel("Maximum").fill("2");
  await page.getByRole("button", { name: "Review and save" }).click();
  await page.getByRole("button", { name: "Back" }).click();
  await expect(page.getByLabel("Maximum")).toHaveValue("2");
  await page.getByRole("button", { name: "Cancel", exact: true }).click();
  await page.getByRole("button", { name: `Edit Flag ${run}` }).click();
  await page.getByRole("checkbox", { name: /^Active/u }).uncheck();
  // What it does to saved views is said in the form, by the tick; turning off can be undone, so it is not asked (Laws of UX: Flow, Tesler's law).
  await expect(page.getByText(`“By flag ${run}” groups by it and will show its issues ungrouped until the field is active again.`)).toBeVisible();
  await page.getByRole("button", { name: "Review and save" }).click();
  await said(/^Flag \S+ turned off\. To undo/u);
  const filter = encodeURIComponent(JSON.stringify({ kind: "custom-field", id: flag, operator: "eq", value: "true" }));
  await go(page, `project=${id}&tab=issues&filter=${filter}&group=field:${flag}`);
  await expect(page.getByRole("status").filter({ hasText: `Not filtered by Flag ${run} (turned off).` })).toBeVisible();
  await expect(page.getByText(`Not grouped: this page groups by Flag ${run} (turned off).`)).toBeVisible();
  await expect(page.locator(".issue-row[data-issue]").first()).toBeVisible();
});

test("P19-004, P19-011, P19-012, P19-014, P19-022: the rule editor scrolls with the page and says what to fix", async () => {
  await settings();
  await part("Automations");
  await page.getByLabel("New rule name").fill(`Rule ${run}`);
  await page.getByRole("button", { name: "Create rule" }).click();
  await expect(page.getByText("This rule has no steps yet.")).toBeVisible();
  await expect(page.locator(".automation-editor").getByRole("alert")).toHaveCount(0);
  const canvas = page.locator(".automation-canvas");
  await canvas.scrollIntoViewIfNeeded();
  const box = await canvas.boundingBox();
  const from = await page.evaluate(() => scrollY);
  await page.mouse.move((box?.x ?? 0) + 100, (box?.y ?? 0) + 100);
  await page.mouse.wheel(0, 200);
  await expect.poll(() => page.evaluate(() => scrollY)).toBeGreaterThan(from + 100);
  await page.getByRole("button", { name: "Add delay" }).click();
  // A number typed as people write it ("1,5" too), so a text field (Laws of UX: Postel's law).
  const wait = page.getByRole("textbox", { name: "Wait" });
  await page.getByLabel("Unit").selectOption({ label: "minutes" });
  await expect(wait).toHaveValue("60");
  await wait.fill("120");
  await expect(wait).toHaveValue("120");
  await expect(page.getByLabel("Unit")).toHaveValue("60");
  await page.getByRole("button", { name: "Add action" }).click();
  const editor = page.locator(".automation-editor");
  await editor.getByLabel(/^Action/u).selectOption({ label: "Send webhook" });
  await editor.getByRole("button", { name: "Save draft" }).click();
  await expect(editor.getByRole("alert")).toContainText("Step 2: Send webhook: The webhook URL must start with https://");
  // Steps and the eight triggers are searchable lists (Laws of UX: choice overload).
  await page.getByRole("combobox", { name: "Selected step" }).click();
  await page.getByRole("listbox").getByRole("option", { name: "Trigger", exact: true }).click();
  await editor.getByRole("combobox", { name: "When" }).click();
  await page.getByRole("listbox").getByRole("option", { name: "Schedule", exact: true }).click();
  await editor.getByLabel(/^Repeats/u).selectOption({ label: "Weekly" });
  await expect(editor.getByText(/^Every week on \w{3} at 9:00\sAM \(/u)).toBeVisible();
  await editor.getByLabel("Time zone").fill("Europe/Nowhere");
  await expect(editor.getByText("Choose a time zone from the list, such as Europe/Berlin or UTC.")).toBeVisible();
  await page.getByLabel("Issue key").fill("NOPE-999");
  await page.getByRole("button", { name: "Dry run the saved draft" }).click();
  await expect(editor.getByText("There is no issue NOPE-999 in this workspace.")).toBeVisible();
});

test("P19-007, P19-020: a pipeline is published once per change, and Escape keeps a changed template", async () => {
  await settings();
  await part("Pipelines");
  await page.getByLabel("New pipeline name").fill(`Pipe ${run}`);
  await page.getByRole("button", { name: "Create pipeline" }).click();
  const publish = page.locator("section", { has: page.getByRole("heading", { name: `Edit Pipe ${run}` }) }).last().getByRole("button", { name: "Publish" });
  await publish.click();
  await expect(page.getByText("The saved draft is the same as version 1, which runs use now.")).toBeVisible();
  await expect(publish).toBeDisabled();
  await part("Templates");
  await page.getByRole("button", { name: "New template" }).click();
  const dialog = page.getByRole("dialog", { name: "New template" });
  await dialog.getByLabel("Template name").fill("Half done");
  await page.keyboard.press("Escape");
  await page.getByRole("dialog", { name: "Discard your changes?" }).getByRole("button", { name: "Cancel" }).click();
  await expect(dialog.getByLabel("Template name")).toHaveValue("Half done");
  await dialog.getByRole("button", { name: "Cancel" }).click();
  await page.getByRole("dialog", { name: "Discard your changes?" }).getByRole("button", { name: "Discard" }).click();
  await expect(dialog).toHaveCount(0);
});

test("a stage that others need can be removed or renamed, and one that is gone unticked", async () => {
  const stage = (key: string, needs: string[]) => ({ id: key, name: key, capability: "coding", needs, timeoutSeconds: 600, approval: false, retries: 0, inputs: [], outputs: [] });
  await call(page, "POST", `${ws}/projects/${id}/pipelines`, { name: `Chain ${run}`, draft: { schemaVersion: 1, stages: [stage("first", []), stage("second", ["first", "lost"]), stage("third", ["first"])] } });
  await settings();
  await part("Pipelines");
  await page.getByRole("button", { name: `Edit Chain ${run}` }).click();
  const second = page.getByRole("group", { name: "Stage 2: second" });
  await page.getByRole("group", { name: "Stage 1: first" }).getByLabel("Stage id").fill("start");
  const lost = second.getByRole("checkbox", { name: "lost (no such stage)" });
  await lost.click();
  await expect(lost).toHaveCount(0);
  await expect(second.getByRole("checkbox", { name: "first" })).toBeChecked();
  await page.getByRole("button", { name: "Remove stage 1" }).click();
  await page.locator("section", { has: page.getByRole("heading", { name: `Edit Chain ${run}` }) }).last().getByRole("button", { name: "Publish" }).click();
  await said(`Version 1 of Chain ${run} published.`);
});

test("an agent profile keeps its repositories when their list does not load", async () => {
  const identity = await call<{ id: string }>(page, "POST", `${ws}/service-identities`, { name: `Keeper ${run}` });
  const profile = await call<{ id: string }>(page, "POST", `${ws}/agent-profiles`, { serviceIdentityId: identity.id, displayName: `Keeper ${run}`, avatarColor: "#336699", capabilities: [], startApproval: true, enabled: true });
  const repositories = (url: URL) => url.pathname.endsWith("/git/repositories"), list = (url: URL) => url.pathname.endsWith("/agent-profiles");
  await page.route(repositories, (route) => route.fulfill({ status: 502, contentType: "text/html", body: "" }));
  await page.route(list, async (route) => {
    const response = await route.fetch();
    const { items } = await response.json() as { items: { id: string; repositoryIds: string[] }[] };
    await route.fulfill({ response, json: { items: items.map((item) => item.id === profile.id ? { ...item, repositoryIds: [crypto.randomUUID()] } : item) } });
  });
  await go(page, "settings=agent-profiles");
  await page.getByRole("button", { name: `Edit Keeper ${run}` }).click();
  await expect(page.getByText("this agent keeps the 1 it has")).toBeVisible();
  const [request] = await Promise.all([page.waitForRequest((item) => item.method() === "PATCH"), page.getByRole("button", { name: "Save agent profile" }).click()]);
  expect(request.postDataJSON()).not.toHaveProperty("repositoryIds");
  await page.unroute(repositories);
  await page.unroute(list);
});

test("ws 15: a reader is offered nothing the server refuses", async () => {
  const refused: string[] = [];
  reader.on("response", (response) => { if (response.status() === 403) refused.push(response.url()); });
  await go(reader, `project=${id}&tab=issues`);
  await expect(reader.locator(".issue-row[data-issue]").first()).toBeVisible();
  await expect(reader.locator(".row-check")).toHaveCount(0);
  await expect(reader.getByRole("button", { name: `Actions for project ${name}` })).toHaveCount(0);
  await go(reader, `project=${id}&csv=1`);
  await expect(reader.getByText("You can view this project. Ask a project manager for access to change issues.")).toBeVisible();
  await expect(reader.locator("input[type=file]")).toHaveCount(0);
  await go(reader, `project=${id}&trash=1`);
  await expect(reader.getByText(`Only people who can change issues in ${name} see its trash`)).toBeVisible();
  await go(reader, "page=labels");
  await expect(reader.getByText("You don’t manage a project here.")).toBeVisible();
  await expect(reader.getByRole("button", { name: "Create label" })).toHaveCount(0);
  await go(reader, `settings=projects&item=${id}`);
  await expect(reader.getByText("You don’t manage this project, so its settings are not shown.")).toBeVisible();
  const own = await call<Row>(reader, "POST", `${ws}/views`, { name: `Mine ${run}`, scope: "personal", query: { filter: { kind: "project", id } }, display: { layout: "list", grouping: "none", columns: [] } });
  await go(reader, `view=${own.id}`);
  await reader.getByRole("button", { name: "View actions" }).click();
  await reader.getByRole("menuitem", { name: "View settings" }).click();
  await expect(reader.getByLabel("Visible to").locator("option")).toHaveText(["Only me"]);
  expect(refused).toEqual([]);
});

test("ADR 0204: a project's default assignee gets the issues nobody is chosen for", async () => {
  await settings();
  // People are picked from a searchable list, "No one" first (Laws of UX: choice overload).
  const field = page.getByRole("combobox", { name: "Default assignee", exact: true });
  await expect(field).toHaveText("No one");
  await field.click();
  const options = page.getByRole("listbox").getByRole("option");
  await expect(options).not.toHaveCount(1);
  const person = (await options.filter({ hasNotText: "No one" }).first().locator(".select-label").textContent()) ?? "";
  await options.filter({ hasText: person }).first().click();
  await page.getByRole("button", { name: "Save project" }).click();
  await said(`${name} saved.`);
  await settings();
  await expect(field).toHaveText(person);

  // The dialog says who gets the issue before it is made; taking them off makes it nobody's.
  const make = async (title: string, change?: () => Promise<void>) => {
    await go(page, `project=${id}&tab=issues`);
    await page.getByRole("button", { name: "New issue", exact: true }).first().click();
    const dialog = page.getByRole("dialog", { name: /^New issue/u });
    await expect(dialog.getByRole("button", { name: /^Assignees/u })).toContainText(person);
    await change?.();
    await dialog.getByRole("textbox", { name: "Title" }).fill(title);
    const made = page.waitForResponse((response) => response.request().method() === "POST" && response.url().endsWith("/issues"));
    await dialog.getByRole("button", { name: "Create issue" }).click();
    return (await (await made).json() as { assigneeIds: string[] }).assigneeIds;
  };
  expect(await make(`Default ${run}`)).toHaveLength(1);
  expect(await make(`Nobody ${run}`, async () => {
    await page.getByRole("dialog").getByRole("button", { name: /^Assignees/u }).click();
    await page.getByRole("option", { name: person }).click();
    await page.keyboard.press("Escape");
  })).toEqual([]);

  await settings();
  await field.click();
  await page.getByRole("listbox").getByRole("option", { name: "No one", exact: true }).click();
  await page.getByRole("button", { name: "Save project" }).click();
  await said(`${name} saved.`);
  expect((await call<{ assigneeIds: string[] }>(page, "POST", `${ws}/issues`, { projectId: id, title: `After ${run}` })).assigneeIds).toEqual([]);
});

test("P19-003, P19-016: an archived project's settings are read-only, and erasing one asks for its name", async () => {
  await call(page, "POST", `${ws}/projects/${id}/archive`, undefined, await projectTag());
  await settings();
  // The notice stands where the settings start, with the way back beside it (Laws of UX: selective attention, Tesler's law).
  await expect(page.getByText(`${name} is archived. Restore it to change`)).toBeVisible();
  await expect(page.getByRole("button", { name: "Restore project" })).toBeVisible();
  for (const button of ["New template", "Create rule", "Create pipeline", "New milestone", "Save Task", "Edit Task", `Edit Points ${run}`]) await expect(page.getByRole("button", { name: button, exact: true })).toHaveCount(0);
  await part("Issue types");
  await page.getByRole("button", { name: "View Task", exact: true }).click();
  await expect(page.getByLabel(`Use Points ${run} on Task`)).toBeDisabled();
  await page.getByRole("button", { name: "Close Task", exact: true }).click();
  await part("Pipelines");
  await page.getByRole("button", { name: `View Pipe ${run}` }).click();
  await expect(page.getByLabel("Pipeline name", { exact: true })).toBeDisabled();
  await part("Danger zone");
  // Deleting can be restored, so it happens at once and offers Undo instead of asking (Laws of UX: Tesler's law, Flow).
  await page.getByRole("button", { name: "Delete project" }).click();
  await expect(page.locator("#toast").getByRole("button", { name: "Undo" })).toBeVisible();
  await page.getByRole("button", { name: `Delete permanently ${name}` }).click();
  const purge = page.getByRole("dialog", { name: "Permanently delete this project?" });
  await expect(purge.getByRole("button", { name: "Delete permanently" })).toBeDisabled();
  await purge.getByLabel(`Type ${name} to confirm`).fill(name);
  await purge.getByRole("button", { name: "Delete permanently" }).click();
  await expect(page.getByRole("button", { name: `Delete permanently ${name}` })).toHaveCount(0);
});

test("P01-024: a refused sign-in counts down before it can be tried again", async ({ browser }) => {
  const visitor = await (await browser.newContext({ baseURL: base })).newPage();
  await visitor.route("**/api/v4/auth/login", (route) => route.fulfill({ status: 429, headers: { "Retry-After": "2" }, contentType: "application/problem+json",
    body: JSON.stringify({ type: "about:blank", title: "Too many attempts. Try again in a minute.", status: 429, code: "rate_limited", requestId: "r" }) }));
  await visitor.goto("/login");
  await visitor.getByLabel("Email", { exact: true }).fill("someone@example.test");
  await visitor.getByLabel("Password", { exact: true }).fill("wrong");
  await visitor.getByRole("button", { name: "Sign in", exact: true }).click();
  await expect(visitor.getByRole("button", { name: /^Try again in \d s$/u })).toBeDisabled();
  await expect(visitor.getByRole("button", { name: "Sign in", exact: true })).toBeEnabled({ timeout: 5_000 });
  await visitor.context().close();
});
