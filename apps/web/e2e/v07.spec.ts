import { createHmac } from "node:crypto";
import { readFile } from "node:fs/promises";
import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Browser, type BrowserContext, type Page } from "@playwright/test";
import { base, emptyBoard, expectLive, login, ownerPassword, viewAction, projectAction, issueSettled } from "./helpers.ts";

// v0.7 journeys (docs/20-v0.7.md, V7-6): workflow rules and approvals, notification levels and
// watching, the two-factor policy, CSV import and export, grouping by a custom field, pickers,
// accent and live role refresh. Names carry a per-run suffix so the file can run again on one stack.
test.describe.configure({ mode: "serial", timeout: 120_000 });

const wcag = ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"];
const run = Date.now().toString(36).slice(-6);
const memberPassword = "v07 member fixture password only";

async function noViolations(page: Page, name: string) {
  await issueSettled(page);
  const result = await new AxeBuilder({ page }).withTags(wcag).analyze();
  const summary = result.violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(" ")).slice(0, 3).join(" | ")}`);
  expect(summary, `${name} accessibility violations`).toEqual([]);
}

/** Waits until the page has a heading and nothing reports that it is loading. */
async function settled(page: Page) {
  await expect(page.locator("h1").first()).toBeVisible();
  await expect(page.getByRole("status").filter({ hasText: /Loading|Connecting/u })).toHaveCount(0);
}

async function api<T>(page: Page, method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE", path: string, body?: object, headers: Record<string, string> = {}, status = 200): Promise<T> {
  const response = await page.request.fetch(`/api/v4${path}`, { method, headers: { Origin: base, ...headers }, ...(body && { data: body }) });
  expect(response.status(), `${method} ${path}: ${await response.text()}`).toBe(status);
  return (status === 204 ? undefined : await response.json()) as T;
}
const etag = async (page: Page, path: string) => (await page.request.get(`/api/v4${path}`)).headers().etag ?? "";
/** Renews recent authentication (10 minutes) before API calls that need it. */
const reauth = (page: Page, password = ownerPassword) => api(page, "POST", "/auth/reauthenticate", { password }, {}, 204);
const doc = (text: string) => ({ type: "doc", schemaVersion: 1, content: [{ type: "paragraph", content: [{ type: "text", text }] }] });

/** Answers the recent-authentication prompt if the server asks for it. */
async function reauthIfAsked(page: Page, done: ReturnType<Page["getByRole"]>, password = ownerPassword) {
  const prompt = page.getByRole("dialog", { name: "Confirm your password" });
  await expect(done.or(prompt)).toBeVisible();
  if (await prompt.isVisible()) {
    await prompt.getByLabel("Password").fill(password);
    await prompt.getByRole("button", { name: "Confirm and continue" }).click();
  }
  await expect(done).toBeVisible();
}

function totp(secret: string) {
  const bytes: number[] = [];
  let bits = 0, value = 0;
  for (const char of secret.replace(/=+$/u, "")) {
    value = (value << 5) | "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567".indexOf(char);
    bits += 5;
    if (bits >= 8) { bits -= 8; bytes.push((value >> bits) & 255); }
  }
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(Math.floor(Date.now() / 30_000)));
  const mac = createHmac("sha1", Buffer.from(bytes)).update(counter).digest();
  return String((mac.readUInt32BE((mac[19] ?? 0) & 15) & 0x7fffffff) % 1_000_000).padStart(6, "0");
}

type Issue = { id: string; key: string; version: number; assigneeIds: string[]; labelIds: string[]; status: string };
type Person = { page: Page; context: BrowserContext; id: string; name: string };

let owner: Page;
let workspace = "";
let project = "";
let projectKey = "";
const people: Record<"avery" | "blake" | "casey", Person> = {} as Record<"avery" | "blake" | "casey", Person>;

/** Invites a person into a workspace; redeeming the invitation signs them in their own context. */
async function invite(browser: Browser, inWorkspace: string, name: string, role: "member" | "admin" = "member"): Promise<Person> {
  const email = `${name.toLowerCase().replace(/\W+/gu, "-")}@example.test`;
  const { token } = await api<{ token: string }>(owner, "POST", `/workspaces/${inWorkspace}/invites`, { email, role }, {}, 201);
  const context = await browser.newContext({ baseURL: base, viewport: { width: 1280, height: 900 } });
  const page = await context.newPage();
  expect((await page.request.post(`/api/v4/workspaces/${inWorkspace}/invites/redeem`, {
    headers: { Origin: base }, data: { token, displayName: name, password: memberPassword },
  })).status()).toBe(201);
  const me = await api<{ id: string }>(page, "GET", "/me");
  return { page, context, id: me.id, name };
}

const createIssue = (page: Page, title: string, extra: object = {}) => api<Issue>(page, "POST", `/workspaces/${workspace}/issues`,
  { projectId: project, title, ...extra }, { "Idempotency-Key": crypto.randomUUID() }, 201);

async function transition(page: Page, issue: Issue, name: string) {
  const { items } = await api<{ items: { id: string; name: string }[] }>(page, "GET", `/workspaces/${workspace}/issues/${issue.id}/transitions`);
  const target = items.find((item) => item.name === name);
  if (!target) throw new Error(`no transition ${name}`);
  return api<Issue>(page, "POST", `/workspaces/${workspace}/issues/${issue.id}/transition`, { transitionId: target.id },
    { "If-Match": `"${String(issue.version)}"`, "Idempotency-Key": crypto.randomUUID() });
}

const issueURL = (key: string) => `/?workspace=${workspace}&project=${project}&tab=issues&issue=${key}`;

test.beforeAll(async ({ browser }) => {
  owner = await (await browser.newContext({ baseURL: base, viewport: { width: 1280, height: 900 } })).newPage();
  await owner.goto("/login");
  await login(owner);
  await expect(owner.getByRole("button", { name: "Account: Workspace Owner" })).toBeVisible();
  const workspaces = await api<{ items: { id: string; slug: string }[] }>(owner, "GET", "/workspaces");
  workspace = workspaces.items.find((item) => item.slug === "workspace")?.id ?? workspaces.items[0]?.id ?? "";
  projectKey = `V${run.toUpperCase()}`;
  project = (await api<{ id: string }>(owner, "POST", `/workspaces/${workspace}/projects`, { slug: `v07-${run}`, key: projectKey, name: `Release ${run}` }, {}, 201)).id;
  people.avery = await invite(browser, workspace, `Avery ${run}`);
  people.blake = await invite(browser, workspace, `Blake ${run}`);
  people.casey = await invite(browser, workspace, `Casey ${run}`, "admin");
  for (const person of [people.avery, people.blake]) {
    await api(owner, "POST", `/workspaces/${workspace}/projects/${project}/grants`, { userId: person.id, role: "contributor" },
      { "If-Match": await etag(owner, `/workspaces/${workspace}/projects/${project}`) }, 201);
  }
});

test.afterAll(async () => {
  // Later specs expect the default accent.
  await api(owner, "PATCH", "/me/preferences", { accent: "blue" });
});

test("accent: the account picks a non-default accent that every page uses, in light and dark", async () => {
  await owner.goto("/account");
  await settled(owner);
  const accent = owner.getByRole("group", { name: "Accent color" });
  await accent.getByLabel("Purple").check();
  await expect.poll(() => owner.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue("--accent").trim())).toBe("#6d28d9");
  // Shown at once, saved a moment later (arrow keys pass through several).
  await expect.poll(async () => (await api<{ accent: string }>(owner, "GET", "/me/preferences")).accent).toBe("purple");
  await noViolations(owner, "account with purple accent");
  await owner.emulateMedia({ colorScheme: "dark" });
  await expect.poll(() => owner.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue("--accent").trim())).toBe("#cdb8ff");
  await noViolations(owner, "account with purple accent, dark");
  // The accent is per account: another person keeps the default.
  expect((await api<{ accent: string }>(people.avery.page, "GET", "/me/preferences")).accent).toBe("blue");
  await owner.reload();
  await settled(owner);
  await expect.poll(() => owner.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue("--accent").trim())).toBe("#cdb8ff");
  await owner.goto(`/?workspace=${workspace}&project=${project}&tab=issues`);
  await settled(owner);
  await noViolations(owner, "project issues with purple accent, dark");
  await owner.emulateMedia({ colorScheme: "light" });
});

test("workflow editor: a transition is blocked until two others approve", async () => {
  // The owner adds an approvals rule in the workflow editor and publishes it.
  const flow = `Approval flow ${run}`;
  await owner.goto(`/?workspace=${workspace}&settings=workflows`);
  await owner.getByLabel("New workflow name").fill(flow);
  await owner.getByRole("button", { name: "Create workflow" }).click();
  await expect(owner.getByRole("heading", { name: flow })).toBeVisible();
  const start = owner.locator("li.transition", { has: owner.getByText("Rules for Start") });
  await start.getByText("Rules for Start").click();
  await start.getByLabel("Approvals needed from others").fill("2");
  await expect(start.getByLabel("Approvers")).toHaveValue("contributor");
  await start.getByRole("combobox", { name: "Linked pull request" }).selectOption("merged");
  await start.getByRole("combobox", { name: "Linked pull request" }).selectOption("");
  await noViolations(owner, "workflow editor with rules");
  await owner.getByRole("button", { name: "Save draft" }).click();
  await reauthIfAsked(owner, owner.getByText("draft revision 2"));
  const workflow = (await api<{ items: { id: string; name: string; draft?: { transitions: { name: string; validator?: object }[] } }[] }>(owner, "GET", `/workspaces/${workspace}/workflows`))
    .items.find((item) => item.name === flow);
  if (!workflow) throw new Error("workflow missing");
  const saved = await api<{ draft: { transitions: { name: string; validator?: object }[] } }>(owner, "GET", `/workspaces/${workspace}/workflows/${workflow.id}`);
  expect(saved.draft.transitions.find((edge) => edge.name === "Start")?.validator).toEqual({ kind: "approvals", count: 2, role: "contributor" });
  await owner.getByRole("button", { name: "Preview changes" }).click();
  await owner.getByRole("button", { name: "Publish version 1" }).click();
  await reauthIfAsked(owner, owner.getByText("Published version 1"));
  // Publishing the first rules turns open transitions off and says so (ADR 0097).
  await expect(owner.getByRole("status").filter({ hasText: "Open transitions were turned off" })).toBeVisible();
  await expect(owner.getByRole("checkbox", { name: /^Open transitions/u })).not.toBeChecked();
  await api(owner, "PUT", `/workspaces/${workspace}/projects/${project}/issue-types/task/workflow`, { workflowId: workflow.id, version: 1 },
    { "If-Match": await etag(owner, `/workspaces/${workspace}/projects/${project}`) });

  let issue = await createIssue(owner, "Ship the release notes");
  issue = await transition(owner, issue, "Plan");

  // Avery cannot start it: the status picker in the properties (ADR 0086) names the rule.
  const avery = people.avery.page;
  await avery.goto(issueURL(issue.key));
  const detail = avery.getByRole("region", { name: new RegExp(issue.key, "u") });
  const picker = avery.getByRole("dialog", { name: "Status" });
  // Until enough approve, the status is listed with what it still needs and cannot be picked (ADR 0179).
  const refused = async (given: number) => {
    if (!await picker.isVisible()) await detail.getByRole("button", { name: /^Status /u }).click();
    await expect(picker.getByRole("option", { name: `In progress Not available: it needs 2 approvals from other people and has ${String(given)}` })).toHaveAttribute("aria-disabled", "true");
  };
  await expect(detail.getByRole("button", { name: /^Status /u })).toBeVisible();
  await expect(detail.getByRole("list", { name: "Approved by" })).toHaveCount(0);
  await expectLive(avery);
  await refused(0);

  // The owner approves from the "…" menu; Avery sees it live.
  await owner.goto(issueURL(issue.key));
  const ownerDetail = owner.getByRole("region", { name: new RegExp(issue.key, "u") });
  const actions = ownerDetail.getByRole("button", { name: `Actions for ${issue.key}` });
  await actions.click();
  await owner.getByRole("menu", { name: `Actions for ${issue.key}` }).getByRole("menuitem", { name: "Approve" }).click();
  await expect(ownerDetail.getByRole("list", { name: "Approved by" })).toContainText("You");
  await actions.click();
  await expect(owner.getByRole("menu", { name: `Actions for ${issue.key}` }).getByRole("menuitem", { name: "Withdraw approval" })).toBeVisible();
  await noViolations(owner, "issue with approvals");
  await owner.keyboard.press("Escape");
  await expect(detail.getByRole("list", { name: "Approved by" })).toContainText("Workspace Owner");

  // One approval is not enough; Blake's makes two.
  await refused(1);
  const current = await api<Issue>(avery, "GET", `/workspaces/${workspace}/issues/${issue.id}`);
  await api(people.blake.page, "POST", `/workspaces/${workspace}/issues/${issue.id}/approvals`, undefined, { "If-Match": `"${String(current.version)}"` });
  await expect(detail.getByRole("list", { name: "Approved by" })).toContainText(`Blake ${run}`);
  if (!await picker.isVisible()) await detail.getByRole("button", { name: /^Status /u }).click();
  await picker.getByRole("option", { name: "In progress", exact: true }).click();
  await expect(detail.getByRole("button", { name: "Status In progress" })).toBeVisible();
  // The status change cleared the approvals.
  await expect(detail.getByRole("list", { name: "Approved by" })).toHaveCount(0);
  expect((await api<{ items: unknown[] }>(avery, "GET", `/workspaces/${workspace}/issues/${issue.id}/approvals`)).items).toEqual([]);
});

test("board: dragging a card into a column whose transition needs approvals names the rule", async () => {
  let issue = await createIssue(owner, "Board needs approvals");
  issue = await transition(owner, issue, "Plan");
  await emptyBoard(owner, workspace, project, `Approvals board ${run}`);
  await settled(owner);
  // A personal board's columns come from the project chosen here; the task type follows the Approval flow.
  const empty = owner.locator("form", { has: owner.getByRole("heading", { name: "This board has no columns yet" }) });
  // A searchable list of the projects (Laws of UX: choice overload).
  const named = (await api<{ name: string }>(owner, "GET", `/workspaces/${workspace}/projects/${project}`)).name;
  await empty.getByRole("combobox", { name: "Project" }).click();
  await owner.getByRole("listbox", { name: "Project" }).getByRole("option", { name: named, exact: true }).click();
  await empty.getByRole("button", { name: "Add status columns" }).click();
  const column = (name: string) => owner.getByRole("region", { name: new RegExp(`^${name} \\d+ cards?$`, "u") });
  const card = column("To do").getByRole("link", { name: new RegExp(issue.key, "u") });
  await card.dragTo(column("In progress"));
  await expect(owner.getByRole("alert")).toContainText(`${issue.key} can’t move to In progress: it needs 2 approvals from other people and has 0.`);
  // A failure also says what was kept (peak-end rule).
  await expect(owner.getByRole("alert")).toContainText("The card stays where it was.");
  await expect(card).toBeVisible();
  expect((await api<Issue>(owner, "GET", `/workspaces/${workspace}/issues/${issue.id}`)).version).toBe(issue.version);
});

test("pickers: assignee and labels chosen with the keyboard", async () => {
  for (const name of ["frontend", "backend"]) await api(owner, "POST", `/workspaces/${workspace}/labels`, { projectId: project, name: `${name}-${run}` }, {}, 201);
  const issue = await createIssue(owner, "Pick people and labels");
  await owner.goto(issueURL(issue.key));
  const detail = owner.getByRole("region", { name: new RegExp(issue.key, "u") });
  // Each value is a button that opens the select popup (ADR 0089); its search field takes focus.
  const assignees = detail.getByRole("combobox", { name: "Assignees" });
  const labels = detail.getByRole("combobox", { name: "Labels" });
  const picked = (list: string) => detail.getByRole("listbox", { name: list }).locator('[role="option"][aria-selected="true"] .select-label');
  await expect(assignees).toBeHidden();
  await detail.getByRole("button", { name: "Assignees Add assignee" }).focus();
  await owner.keyboard.press("Enter");
  await expect(assignees).toBeFocused();
  await owner.keyboard.type(`Avery ${run}`);
  await expect(detail.getByRole("option", { name: `Avery ${run}` })).toBeVisible();
  // Enter toggles the active match; the list stays open (several people can be assigned) with a check on it.
  await owner.keyboard.press("Enter");
  await expect(picked("Assignees")).toHaveText([`Avery ${run}`]);
  // Escape closes the popup; focus is back on the value, now the chosen name.
  await owner.keyboard.press("Escape");
  await expect(assignees).toBeHidden();
  await expect(detail.getByRole("button", { name: `Assignees Avery ${run}` })).toBeFocused();
  await owner.keyboard.press("Tab");
  await expect(detail.getByRole("button", { name: "Labels Add label" })).toBeFocused();
  await owner.keyboard.press("Enter");
  await expect(labels).toBeFocused();
  await owner.keyboard.type("front");
  // The labels load alongside the rest of the panel; Enter picks only a listed option.
  await expect(detail.getByRole("option", { name: `frontend-${run}` })).toBeVisible();
  await owner.keyboard.press("Enter");
  await expect(labels).toHaveAttribute("aria-activedescendant", /.+/u);
  await noViolations(owner, "issue with an open label picker");
  await labels.fill("back");
  await owner.keyboard.press("Enter");
  await labels.fill("");
  await expect(picked("Labels")).toHaveCount(2);
  await owner.keyboard.press("Escape");
  await expect(labels).toBeHidden();
  // Each pick saves on its own (V12-6), so wait for the saved issue rather than read it once.
  await expect.poll(async () => (await api<Issue>(owner, "GET", `/workspaces/${workspace}/issues/${issue.id}`)).assigneeIds).toEqual([people.avery.id]);
  await expect.poll(async () => (await api<Issue>(owner, "GET", `/workspaces/${workspace}/issues/${issue.id}`)).labelIds.length).toBe(2);
  // Picking a chosen label again removes it.
  await detail.getByRole("button", { name: /^Labels / }).click();
  await detail.getByRole("option", { name: `frontend-${run}` }).click();
  await detail.getByRole("option", { name: `backend-${run}` }).click();
  await expect.poll(async () => (await api<Issue>(owner, "GET", `/workspaces/${workspace}/issues/${issue.id}`)).labelIds).toEqual([]);
  await owner.keyboard.press("Escape");
  await expect(detail.getByRole("button", { name: "Labels Add label" })).toBeFocused();
  // Escape with a typed search closes the popup without picking or saving.
  await detail.getByRole("button", { name: `Assignees Avery ${run}` }).click();
  await expect(assignees).toBeFocused();
  await owner.keyboard.type(`Blake ${run}`);
  await owner.keyboard.press("Escape");
  await expect(assignees).toBeHidden();
  expect((await api<Issue>(owner, "GET", `/workspaces/${workspace}/issues/${issue.id}`)).assigneeIds).toEqual([people.avery.id]);
  // Keep one label, picked with the mouse.
  await detail.getByRole("button", { name: "Labels Add label" }).click();
  await detail.getByRole("option", { name: `frontend-${run}` }).click();
  await expect.poll(async () => (await api<Issue>(owner, "GET", `/workspaces/${workspace}/issues/${issue.id}`)).labelIds.length).toBe(1);
  await owner.keyboard.press("Escape");
  await expect(detail.getByRole("button", { name: `Labels frontend-${run}` })).toBeVisible();
});

test("watching: a comment on a watched issue reaches the watcher's inbox", async () => {
  const issue = await createIssue(owner, "Watched rollout plan");
  const avery = people.avery.page;
  await avery.goto(issueURL(issue.key));
  const detail = avery.getByRole("region", { name: new RegExp(issue.key, "u") });
  // Watch issue is a checkbox in the "…" menu (ADR 0086).
  const actions = detail.getByRole("button", { name: `Actions for ${issue.key}` });
  const watch = avery.getByRole("menu", { name: `Actions for ${issue.key}` }).getByRole("menuitemcheckbox", { name: "Watch issue" });
  await actions.click();
  await expect(watch).toHaveAttribute("aria-checked", "false");
  await watch.click();
  await expect(avery.locator("#announcer")).toHaveText(`Watching ${issue.key}.`);
  await actions.click();
  await expect(watch).toHaveAttribute("aria-checked", "true");
  await avery.keyboard.press("Escape");
  expect((await api<{ watching: boolean }>(avery, "GET", `/workspaces/${workspace}/issues/${issue.id}/watch`)).watching).toBe(true);
  await api(owner, "POST", `/workspaces/${workspace}/issues/${issue.id}/comments`, { body: doc("Rollout starts Monday") },
    { "If-Match": `"${String(issue.version)}"`, "Idempotency-Key": crypto.randomUUID() }, 201);
  await avery.goto(`/?workspace=${workspace}&page=inbox`);
  await expect(avery.getByRole("list", { name: "Notifications" })).toContainText(`Workspace Owner commented on ${issue.key} Watched rollout plan`);
  // The comment shows its author's name.
  await avery.goto(issueURL(issue.key));
  await expect(detail.getByRole("region", { name: "Activity" }).locator(".comment").getByText("Workspace Owner", { exact: true })).toBeVisible();
});

test("notification levels: a project set to all activity puts new issues in the inbox", async () => {
  const blake = people.blake.page;
  await blake.goto(`/?workspace=${workspace}&settings=notifications`);
  await settled(blake);
  const level = blake.getByLabel(`Notifications for Release ${run}`);
  await expect(level).toHaveValue("participating");
  await noViolations(blake, "notification settings");
  await level.selectOption("all");
  await expect.poll(async () => (await api<{ items: { projectId: string; level: string }[] }>(blake, "GET", `/workspaces/${workspace}/me/notification-rules`)).items)
    .toContainEqual({ projectId: project, level: "all" });
  const issue = await createIssue(owner, "Fresh issue for followers");
  await blake.goto(`/?workspace=${workspace}&page=inbox`);
  await expect(blake.getByRole("list", { name: "Notifications" })).toContainText(`Workspace Owner created ${issue.key} Fresh issue for followers`);
  // Back to participating removes the rule.
  await blake.goto(`/?workspace=${workspace}&settings=notifications`);
  await blake.getByLabel(`Notifications for Release ${run}`).selectOption("participating");
  await expect.poll(async () => (await api<{ items: unknown[] }>(blake, "GET", `/workspaces/${workspace}/me/notification-rules`)).items).toEqual([]);
});

test("grouping: a list view grouped by a select field", async () => {
  const field = await api<{ id: string; definition: { options: { id: string; name: string }[] } }>(owner, "POST", `/workspaces/${workspace}/fields`, {
    name: `Size ${run}`, kind: "single-select", active: true,
    options: [{ id: crypto.randomUUID(), name: "Small", active: true }, { id: crypto.randomUUID(), name: "Large", active: true }],
  }, {}, 201);
  await api(owner, "PUT", `/workspaces/${workspace}/projects/${project}/issue-types/task`, { active: true, fields: [{ fieldId: field.id, required: false }] },
    { "If-Match": await etag(owner, `/workspaces/${workspace}/projects/${project}`) });
  const [small, large] = field.definition.options;
  if (!small || !large) throw new Error("options missing");
  await createIssue(owner, "Grouped small", { customFields: [{ fieldId: field.id, value: { ids: [small.id] } }] });
  await createIssue(owner, "Grouped large", { customFields: [{ fieldId: field.id, value: { ids: [large.id] } }] });
  await createIssue(owner, "Grouped without size");
  const view = await api<{ id: string }>(owner, "POST", `/workspaces/${workspace}/views`, {
    name: `Sized ${run}`, scope: "personal", query: { filter: { kind: "project", id: project }, sort: { field: "title", direction: "asc" } },
    display: { layout: "list", grouping: "none", columns: [] },
  }, { "Idempotency-Key": crypto.randomUUID() }, 201);
  await owner.goto(`/?workspace=${workspace}&view=${view.id}`);
  await settled(owner);
  await viewAction(owner, "View settings");
  const dialog = owner.getByRole("dialog", { name: "View settings" });
  await dialog.getByRole("combobox", { name: "Group by", exact: true }).selectOption("field");
  await dialog.getByRole("combobox", { name: "Group by field" }).click();
  await owner.getByRole("listbox", { name: "Group by field" }).getByRole("option", { name: `Size ${run}`, exact: true }).click();
  await noViolations(owner, "view settings with field grouping");
  await dialog.getByRole("button", { name: "Save view" }).click();
  await expect(dialog).toHaveCount(0);
  const groups = owner.locator("section.view-group h3");
  await expect(groups).toHaveText([/^Small\s*1$/u, /^Large\s*1$/u, /^No size/u]);
  await expect(owner.getByRole("region", { name: "Small" })).toContainText("Grouped small");
  await expect(owner.getByRole("region", { name: "Large" })).toContainText("Grouped large");
  await expect(owner.getByRole("region", { name: `No size ${run}` })).toContainText("Grouped without size");
  const stored = await api<{ display: { grouping: string; groupFieldId?: string } }>(owner, "GET", `/workspaces/${workspace}/views/${view.id}`);
  expect(stored.display).toMatchObject({ grouping: "field", groupFieldId: field.id });
  await noViolations(owner, "list grouped by a field");
});

test("CSV: Jira preset preview and import, then export the view and read the file", async () => {
  const csv = [
    "Summary,Issue key,Issue Type,Status,Priority,Labels,Labels,Due Date,Description",
    `Imported alpha ${run},JRA-1,Task,To do,High,csv-${run},imported-${run},2026-12-31,"First line`,
    `second line"`,
    `Imported beta ${run},JRA-2,Task,Backlog,Lowest,csv-${run},,,`,
  ].join("\r\n") + "\r\n";
  await owner.goto(`/?workspace=${workspace}&project=${project}&tab=issues`);
  await projectAction(owner, "Import CSV");
  await expect(owner.getByRole("heading", { name: "Import CSV" })).toBeVisible();
  await owner.getByLabel("CSV file").setInputFiles({ name: "jira.csv", mimeType: "text/csv", buffer: Buffer.from(csv) });
  await expect(owner.getByRole("table", { name: "Column mapping" })).toBeVisible();
  await owner.getByLabel("Columns from").selectOption("jira");
  await owner.getByRole("button", { name: "Preview" }).click();
  const preview = owner.getByRole("table", { name: "Preview" });
  await expect(preview.getByRole("row")).toHaveCount(3);
  await expect(preview.getByRole("row", { name: new RegExp(`Imported alpha ${run}`, "u") })).toContainText("Ready");
  await expect(preview.getByRole("row", { name: new RegExp(`Imported alpha ${run}`, "u") })).toContainText("To do");
  await expect(preview.getByRole("row", { name: new RegExp(`Imported alpha ${run}`, "u") })).toContainText(`Creates labels csv-${run}, imported-${run}`);
  // The preset became an editable mapping.
  await expect(owner.getByRole("combobox", { name: "Import column Summary as" })).toHaveAttribute("data-value", "title");
  await expect(owner.getByRole("combobox", { name: "Import column Issue key as" })).toHaveAttribute("data-value", "externalKey");
  await noViolations(owner, "CSV preview");
  // Nothing was written by the preview.
  const before = await api<{ total: number }>(owner, "POST", `/workspaces/${workspace}/issues/query`, { filter: { kind: "project", id: project } });
  await owner.getByRole("button", { name: "Import 2 issues" }).click();
  const imported = owner.getByRole("list", { name: "Imported issues" });
  await expect(imported.getByRole("listitem")).toHaveCount(2);
  await expect(imported).toContainText("from JRA-1");
  await expect(imported).toContainText("from JRA-2");
  await noViolations(owner, "CSV import result");
  const after = await api<{ total: number; items: { title: string; status: string; priority: string }[] }>(owner, "POST", `/workspaces/${workspace}/issues/query`,
    { filter: { kind: "project", id: project } });
  expect(after.total).toBe(before.total + 2);

  // Choosing the same file again warns before every issue is created a second time (QA A08-4).
  await owner.getByLabel("CSV file").setInputFiles({ name: "jira.csv", mimeType: "text/csv", buffer: Buffer.from(csv) });
  await owner.getByLabel("Columns from").selectOption("jira");
  await owner.getByRole("button", { name: "Preview" }).click();
  await expect(owner.getByRole("alert").filter({ hasText: "2 rows are already here from an earlier import" })).toBeVisible();
  await expect(preview.getByRole("row", { name: new RegExp(`Imported alpha ${run}`, "u") })).toContainText("Already imported as");

  // A view of the project exported as CSV holds the imported rows.
  const view = await api<{ id: string }>(owner, "POST", `/workspaces/${workspace}/views`, {
    name: `Export ${run}`, scope: "personal", query: { filter: { kind: "project", id: project }, sort: { field: "title", direction: "asc" } },
    display: { layout: "list", grouping: "none", columns: [] },
  }, { "Idempotency-Key": crypto.randomUUID() }, 201);
  await owner.goto(`/?workspace=${workspace}&view=${view.id}`);
  await settled(owner);
  await owner.getByRole("button", { name: "Export CSV" }).click();
  const [download] = await Promise.all([owner.waitForEvent("download"), owner.getByRole("button", { name: "Download CSV" }).click()]);
  // A08-8: the file is named after the view.
  expect(download.suggestedFilename()).toBe(`Export ${run}.csv`);
  const file = await readFile(await download.path(), "utf8");
  // The web starts the file with a byte order mark for Excel (ADR 0181).
  const lines = file.replace(/^\uFEFF/u, "").split("\r\n");
  expect(lines[0]).toBe("key,title,project,type,status,priority,assignees,labels,milestones,parent,startDate,dueDate,createdAt,updatedAt,description");
  const alpha = lines.find((line) => line.includes(`Imported alpha ${run}`));
  expect(alpha).toContain(`Release ${run}`);
  expect(alpha).toContain("To do");
  expect(alpha).toContain("high");
  expect(alpha).toContain("2026-12-31");
  expect(lines.some((line) => line.includes(`Imported beta ${run}`))).toBe(true);
});

test("live role: demoting an admin updates their settings without a reload", async () => {
  const casey = people.casey.page;
  await casey.goto(`/?workspace=${workspace}&settings=projects`);
  await settled(casey);
  const tabs = casey.getByRole("navigation", { name: "Settings sections" });
  await expect(tabs.getByRole("link", { name: "Members" })).toBeVisible();
  await expectLive(casey);
  await casey.evaluate(() => { (window as unknown as { noReload: boolean }).noReload = true; });
  await reauth(owner);
  await api(owner, "PATCH", `/workspaces/${workspace}/members/${people.casey.id}`, { role: "member" }, { "If-Match": await etag(owner, `/workspaces/${workspace}`) });
  await expect(tabs.getByRole("link", { name: "Members" })).toHaveCount(0);
  await expect(tabs.getByRole("link", { name: "Workspace" })).toHaveCount(0);
  expect(await casey.evaluate(() => (window as unknown as { noReload?: boolean }).noReload)).toBe(true);
  // Promoted again, the admin sections return, still without a reload.
  await api(owner, "PATCH", `/workspaces/${workspace}/members/${people.casey.id}`, { role: "admin" }, { "If-Match": await etag(owner, `/workspaces/${workspace}`) });
  await expect(tabs.getByRole("link", { name: "Members" })).toBeVisible();
  expect(await casey.evaluate(() => (window as unknown as { noReload?: boolean }).noReload)).toBe(true);
});

test("two-factor policy: the owner requires it, a member enrolls TOTP and gets back in", async ({ browser }) => {
  // A separate workspace, so the policy affects nobody else's journeys. Turning it on needs a session that signed in
  // with a second factor (ADR 0066), so a second owner enrolls TOTP in their session; the workspace owner keeps none for totp.spec.
  await reauth(owner);
  const secure = await api<{ id: string }>(owner, "POST", "/workspaces", { slug: `secure-${run}`, name: `Secure ${run}` }, {}, 201);
  const opened: Person[] = [];
  const join = async (name: string, role?: "admin") => { const person = await invite(browser, secure.id, name, role); opened.push(person); return person; };
  try {
    const chief = await join(`Jordan ${run}`, "admin");
    await api(owner, "PATCH", `/workspaces/${secure.id}/members/${chief.id}`, { role: "owner" }, { "If-Match": await etag(owner, `/workspaces/${secure.id}`) });
    const enrollment = await api<{ secret: string }>(chief.page, "POST", "/me/totp", undefined, {}, 201);
    await api(chief.page, "POST", "/me/totp/confirm", { code: totp(enrollment.secret) });
    const member = await join(`Morgan ${run}`);
    const leaver = await join(`Riley ${run}`);
    await api(member.page, "POST", `/workspaces/${secure.id}/me/api-tokens`, { name: "Laptop script", scopes: ["issues:read"] }, {}, 201);

    await member.page.goto(`/?workspace=${secure.id}`);
    await settled(member.page);
    await expectLive(member.page);
    await leaver.page.goto(`/?workspace=${secure.id}`);
    await settled(leaver.page);

    await chief.page.goto(`/?workspace=${secure.id}&settings=workspace`);
    const security = chief.page.getByRole("region", { name: "Security" });
    await expect(security).toContainText("is not required");
    await noViolations(chief.page, "workspace security settings");
    await security.getByRole("button", { name: "Require two-step verification" }).click();
    await reauthIfAsked(chief.page, security.getByText("Saved."), memberPassword);
    await expect(security).toContainText("is required");
    expect((await api<{ requireTwoFactor: boolean }>(chief.page, "GET", `/workspaces/${secure.id}`)).requireTwoFactor).toBe(true);

    // The member's open workspace switches to the enrollment screen without a reload.
    const page = member.page;
    await expect(page.getByRole("heading", { name: "Two-step verification required" })).toBeVisible();
    await expect(page.getByRole("button", { name: "Revoke Laptop script" })).toBeVisible();
    await noViolations(page, "two-step verification required");
    // The command palette is not offered while refused; the account menu keeps Sign out.
    await page.getByRole("button", { name: /^Account: /u }).click();
    await expect(page.getByRole("menuitem", { name: /^Commands/u })).toHaveCount(0);
    await expect(page.getByRole("menuitem", { name: "Sign out" })).toBeVisible();
    await page.keyboard.press("Escape");
    await page.getByRole("button", { name: "I’ve set it up" }).click();
    await expect(page.getByRole("status").filter({ hasText: "still has no authenticator" })).toBeVisible();
    await page.getByRole("button", { name: "Revoke Laptop script" }).click();
    // A token cannot be brought back, so the question names it (Laws of UX: cognitive bias).
    await page.getByRole("dialog", { name: "Revoke the token Laptop script?" }).getByRole("button", { name: "Revoke" }).click();
    await expect(page.getByText("You have no active API tokens in this workspace.")).toBeVisible();

    // Another refused member leaves the workspace instead.
    await expect(leaver.page.getByRole("heading", { name: "Two-step verification required" })).toBeVisible();
    await leaver.page.getByRole("button", { name: "Leave workspace" }).click();
    await leaver.page.getByRole("dialog").getByRole("button", { name: "Leave workspace" }).click();
    await reauthIfAsked(leaver.page, leaver.page.getByText("You haven’t joined a workspace."), memberPassword);

    // Enroll TOTP on the account page, then return.
    await page.getByRole("link", { name: "Set up two-step verification" }).click();
    await expect(page).toHaveURL(new RegExp(`/account\\?next=${encodeURIComponent(`/?workspace=${secure.id}`)}$`, "u"));
    await page.getByRole("button", { name: "Set up authenticator" }).click();
    await reauthIfAsked(page, page.getByLabel("Verify authenticator code"), memberPassword);
    const secret = await page.locator("code.one-time").innerText();
    await page.getByLabel("Verify authenticator code").fill(totp(secret));
    await page.getByRole("button", { name: "Verify and enable" }).click();
    await page.getByRole("button", { name: "I’ve saved my codes" }).click();
    await page.getByRole("link", { name: "← Workspace" }).click();
    await settled(page);
    await expect(page.getByRole("heading", { level: 1, name: "Projects" })).toBeVisible();
    await expect(page.getByRole("heading", { name: "Two-step verification required" })).toHaveCount(0);
    await expectLive(page);
  } finally {
    for (const person of opened) await person.context.close();
  }
});
