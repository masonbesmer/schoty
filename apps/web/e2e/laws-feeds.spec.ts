import { expect, test, type Page } from "@playwright/test";
import { base, login } from "./helpers.ts";

// Laws of UX in the personal and agent surfaces: My work leads with what needs the person (Pareto, Zeigarnik), the inbox marks
// at once and can undo (Doherty threshold, Tesler's law, Flow), a run shows its progress and ends on a designed result
// (goal-gradient, uniform connectedness, peak-end rule), an approval states what each answer does (cognitive bias), and a new
// dashboard starts from a recommended set (Hick's law, choice overload).
test.describe.configure({ mode: "serial", timeout: 120_000 });

const run = Date.now().toString(36).slice(-6);

async function call<T>(page: Page, method: "GET" | "POST" | "PUT", path: string, body?: object, headers: Record<string, string> = {}): Promise<T> {
  const response = await page.request.fetch(`/api/v4${path}`, {
    method, headers: { Origin: base, ...(method !== "GET" && { "Idempotency-Key": crypto.randomUUID() }), ...headers }, ...(body && { data: body }),
  });
  expect(response.ok(), `${method} ${path}: ${String(response.status())} ${await response.text()}`).toBe(true);
  return (response.status() === 204 ? undefined : await response.json()) as T;
}
const tag = (version: number) => ({ "If-Match": `"${String(version)}"` });

let ws = "";
let project = "";
let me = "";
let secret = "";
let profile = "";
let pipeline = "";

const go = (page: Page, query: string) => page.goto(`/?workspace=${ws.split("/")[2] ?? ""}&${query}`);

test.beforeEach(async ({ page }) => {
  await page.goto("/login");
  await login(page);
  await expect(page.getByRole("button", { name: /^Account: / }).first()).toBeAttached();
  if (project) return;
  me = (await call<{ id: string }>(page, "GET", "/me")).id;
  const workspaces = (await call<{ items: { id: string; slug: string }[] }>(page, "GET", "/workspaces")).items;
  ws = `/workspaces/${workspaces.find((item) => item.slug === "workspace")?.id ?? workspaces[0]?.id ?? ""}`;
  const made = await call<{ id: string; version: number }>(page, "POST", `${ws}/projects`, { slug: `laws-${run}`, key: `L${run.toUpperCase()}`, name: `Laws ${run}`, visibility: "workspace" });
  const identity = (await call<{ id: string }>(page, "POST", `${ws}/service-identities`, { name: `Laws robot ${run}` })).id;
  secret = (await call<{ secret: string }>(page, "POST", `${ws}/service-identities/${identity}/tokens`, { name: "adapter", scopes: ["agent"] })).secret;
  await call(page, "POST", `${ws}/projects/${made.id}/grants`, { userId: identity, role: "contributor" }, tag(made.version));
  profile = (await call<{ id: string }>(page, "POST", `${ws}/agent-profiles`, { serviceIdentityId: identity, displayName: `Laws robot ${run}`, avatarColor: "#336699",
    capabilities: ["coding"], concurrency: 10, startApproval: true, enabled: true })).id;
  const stage = (id: string, needs: string[]) => ({ id, name: id, capability: "coding", needs, timeoutSeconds: 600, approval: false, retries: 0, inputs: [], outputs: [], workspace: "none" });
  const draft = await call<{ id: string; version: number }>(page, "POST", `${ws}/projects/${made.id}/pipelines`, { name: `Laws ${run}`, draft: { schemaVersion: 1, stages: [stage("act", []), stage("check", ["act"]), stage("report", ["check"])] } });
  await call(page, "POST", `${ws}/projects/${made.id}/pipelines/${draft.id}/publish`, undefined, tag(draft.version));
  pipeline = draft.id;
  project = made.id;
});

/** An issue with a queued run (waiting for its start approval); `start` approves it and has the agent claim it and begin its first stage. */
async function queue(page: Page, title: string, start = false) {
  const issue = await call<{ id: string; key: string }>(page, "POST", `${ws}/issues`, { projectId: project, title });
  const queued = await call<{ id: string; approvals: { id: string }[] }>(page, "POST", `${ws}/issues/${issue.id}/agent-runs`, { agentProfileId: profile, pipelineId: pipeline });
  // The adapter is another client, without the person's session.
  const agent = async (path: string, body: object) => {
    const response = await fetch(`${base}/api/v4${ws}/agent-runs/${queued.id}/${path}`, { method: "POST", headers: { "Content-Type": "application/json", Authorization: `Bearer ${secret}` }, body: JSON.stringify(body) });
    expect(response.ok, `${path}: ${String(response.status)}`).toBe(true);
    return await response.json() as { fence: number; leaseSecret: string };
  };
  let proof = { fence: 0, leaseSecret: "" };
  if (start) {
    await call(page, "POST", `${ws}/approvals/${queued.approvals[0]?.id ?? ""}/approve`, {});
    const lease = await agent("claim", {});
    proof = { fence: lease.fence, leaseSecret: lease.leaseSecret };
    await agent("heartbeat", proof);
    await agent("events", { ...proof, seq: 1, stageId: "act", stageState: "running", message: "Tidying" });
  }
  return { ...issue, run: queued.id, agent: (path: string, body: object) => agent(path, { ...proof, ...body }) };
}

test("My work leads with the decisions waiting for the person, marked and one press from where they are made (Pareto, Zeigarnik)", async ({ page }) => {
  const issue = await queue(page, `Decide ${run}`);
  await go(page, "page=home");
  const needs = page.getByRole("region", { name: "Needs you now" });
  await expect(needs).toBeVisible();
  // It comes before what is merely coming up.
  const coming = page.getByRole("region", { name: "Coming up" });
  if (await coming.count() > 0) {
    const [first, second] = [await needs.boundingBox(), await coming.boundingBox()];
    expect(first?.y ?? 0).toBeLessThan(second?.y ?? 0);
  }
  const decisions = needs.getByRole("list", { name: "Decisions" });
  // Seven rows at most; the rest are one press away and counted (Miller's law).
  expect(await decisions.getByRole("listitem").count()).toBeLessThanOrEqual(7);
  const more = needs.getByRole("button", { name: /^Show \d+ more decisions$/u });
  if (await more.isVisible()) await more.click();
  const row = decisions.getByRole("listitem").filter({ hasText: issue.key });
  await expect(row).toContainText("Approve the start of a run");
  await expect(row).toContainText("Waiting for you");
  await row.getByRole("link").click();
  await expect(page.getByRole("heading", { level: 1, name: new RegExp(`on ${issue.key}$`, "u") })).toBeVisible();
});

test("an agent request says what each answer does, and saying no is as plain as saying yes (cognitive bias)", async ({ page }) => {
  const issue = await queue(page, `Answer ${run}`);
  await go(page, "page=approvals");
  const card = page.getByRole("article", { name: `Start approval for ${issue.key}` });
  await expect(card).toContainText("Waiting for you");
  const effect = card.locator(".approval-effect");
  await expect(effect).toContainText("Approve");
  await expect(effect).toContainText("Reject");
  await expect(effect).toContainText("the run ends before it starts; nothing is spent.");
  // Neither answer takes focus by itself, and both are buttons of the same size side by side.
  const approve = await card.getByRole("button", { name: /^Approve/u }).boundingBox();
  const reject = await card.getByRole("button", { name: /^Reject/u }).boundingBox();
  expect(Math.abs((approve?.height ?? 0) - (reject?.height ?? 1))).toBeLessThan(2);
  await expect(card.getByRole("button", { name: /^Reject/u })).not.toBeFocused();
});

test("a run at work shows its stages done of all, joined in order with the current one marked, and its time counting (goal-gradient)", async ({ page }) => {
  const issue = await queue(page, `Progress ${run}`, true);
  await go(page, `page=agents&item=${issue.run}`);
  const bar = page.getByRole("progressbar", { name: "Stages" });
  await expect(bar).toHaveAttribute("aria-valuetext", "0 of 3 done");
  const stages = page.getByRole("list", { name: "Stages" });
  await expect(stages.locator("li[aria-current='step']")).toContainText("act: Running");
  await expect(page.locator(".run-outcome")).toContainText("At work for");
  await expect(page.locator(".run-outcome .run-pulse")).toBeAttached();

  await issue.agent("events", { seq: 2, stageId: "act", stageState: "succeeded", message: "Tidied" });
  await issue.agent("events", { seq: 3, stageId: "check", stageState: "running", message: "Checking" });
  await expect(bar).toHaveAttribute("aria-valuetext", "1 of 3 done", { timeout: 15_000 });
  await expect(stages.locator("li[aria-current='step']")).toContainText("check: Running");
  // The activity is chunked by stage.
  await expect(page.getByRole("table")).toContainText("act · 2 updates");
});

test("a failed run ends on what happened, what was kept and the way on, with Requeue first and the rest in its menu (peak-end, Hick)", async ({ page }) => {
  const issue = await queue(page, `Fails ${run}`, true);
  await issue.agent("complete", { outcome: "failed", error: `Tests failed ${run}` });
  await go(page, `page=agents&item=${issue.run}`);
  const result = page.locator(".run-detail > .ux-result.failure");
  await expect(result.getByRole("heading", { level: 2 })).toHaveText(/^The run stopped/u);
  await expect(result).toContainText(`The agent reported: Tests failed ${run}`);
  await expect(result).toContainText("Kept:");
  await expect(result.getByRole("button", { name: /^Requeue run of/u })).toBeVisible();
  const more = result.getByRole("button", { name: /^More actions for the run of/u });
  await more.click();
  await expect(page.getByRole("menuitem", { name: "Delete run…" })).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(more).toBeFocused();
});

test("the inbox marks read at once and can undo it, by button and by keyboard (Doherty threshold, Tesler's law, Flow)", async ({ page, browser }) => {
  const invite = await call<{ token: string }>(page, "POST", `${ws}/invites`, { email: `laws-writer-${run}@example.test`, role: "member" });
  const other = await browser.newContext({ baseURL: base });
  const writer = await other.newPage();
  await call(writer, "POST", `${ws}/invites/redeem`, { token: invite.token, displayName: `Laws writer ${run}`, password: "a second person, for the inbox" });
  const writerId = (await call<{ id: string }>(writer, "GET", "/me")).id;
  const { version } = await call<{ version: number }>(page, "GET", `${ws}/projects/${project}`);
  await call(page, "POST", `${ws}/projects/${project}/grants`, { userId: writerId, role: "contributor" }, tag(version));
  await call(writer, "POST", `${ws}/issues`, { projectId: project, title: `Ping ${run}`, assigneeIds: [me] });
  await other.close();

  await go(page, "page=inbox");
  const row = page.getByRole("list", { name: "For you" }).getByRole("listitem").filter({ hasText: `Ping ${run}` });
  await expect(row).toHaveCount(1, { timeout: 15_000 });
  await row.getByRole("button", { name: /^Mark read/u }).click();
  await expect(row).toHaveCount(0);
  await page.getByRole("button", { name: "Undo" }).click();
  await expect(row).toHaveCount(1, { timeout: 15_000 });
  await expect(row).toHaveClass(/unread/u);

  // The keys of a mail client: E marks the focused row, Ctrl Z takes it back while the message shows.
  await row.locator(".feed-title").focus();
  await page.keyboard.press("e");
  await expect(row).toHaveCount(0);
  await page.keyboard.press("Control+z");
  await expect(row).toHaveCount(1, { timeout: 15_000 });
  // J goes to the first row from anywhere on the page that is not a field. (A press on the page's heading: after E, focus
  // went on to the next row and is kept there for a moment, so a blur alone would be put back; a press is the person moving on.)
  await page.getByRole("heading", { level: 1, name: "Inbox" }).click();
  await page.keyboard.press("j");
  await expect(page.locator(".inbox .feed-row").first().locator(".feed-title")).toBeFocused();
});

test("a notification is snoozed or marked done at once, waits under its filter and comes back with Undo (Tesler's law, Flow, Zeigarnik, ADR 0212)", async ({ page, browser }) => {
  const invite = await call<{ token: string }>(page, "POST", `${ws}/invites`, { email: `laws-snoozer-${run}@example.test`, role: "member" });
  const other = await browser.newContext({ baseURL: base });
  const writer = await other.newPage();
  await call(writer, "POST", `${ws}/invites/redeem`, { token: invite.token, displayName: `Laws snoozer ${run}`, password: "a third person, for the inbox" });
  const writerId = (await call<{ id: string }>(writer, "GET", "/me")).id;
  const { version } = await call<{ version: number }>(page, "GET", `${ws}/projects/${project}`);
  await call(page, "POST", `${ws}/projects/${project}/grants`, { userId: writerId, role: "contributor" }, tag(version));
  await call(writer, "POST", `${ws}/issues`, { projectId: project, title: `Later ${run}`, assigneeIds: [me] });
  await call(writer, "POST", `${ws}/issues`, { projectId: project, title: `Finished ${run}`, assigneeIds: [me] });
  await other.close();

  await go(page, "page=inbox");
  const rows = (title: string) => page.locator(".inbox .feed-row").filter({ hasText: `${title} ${run}` });
  const show = page.getByRole("group", { name: "Show" });
  await expect(rows("Later")).toHaveCount(1, { timeout: 15_000 });

  // Snooze from the row's "…" menu: three quick times, Tomorrow marked as recommended; the row leaves at once.
  await rows("Later").getByRole("button", { name: /^More actions for / }).click();
  await expect(page.getByRole("group", { name: "Snooze until" }).getByRole("menuitem")).toHaveCount(await page.getByRole("menuitem", { name: /^Later today/u }).count() + 3);
  await expect(page.getByRole("menuitem", { name: /^Tomorrow/u })).toHaveAttribute("data-recommended", "true");
  await page.getByRole("menuitem", { name: /^Tomorrow/u }).click();
  await expect(rows("Later")).toHaveCount(0);
  await expect(page.locator("#toast")).toContainText(/Snoozed .* until /u);
  // It waits under Snoozed, saying until when.
  await show.getByRole("button", { name: "Snoozed" }).click();
  await expect(rows("Later").locator(".ux-marker")).toContainText(/^Snoozed until /u);
  await expect(page.locator(".plan-summary")).toContainText(/snoozed; the next comes back /u);
  // Back to inbox from there, then Undo puts it back under Snoozed.
  await rows("Later").getByRole("button", { name: /^More actions for / }).click();
  await page.getByRole("menuitem", { name: "Back to inbox now" }).click();
  await expect(rows("Later")).toHaveCount(0);
  await page.locator("#toast").getByRole("button", { name: "Undo" }).click();
  await expect(rows("Later")).toHaveCount(1, { timeout: 15_000 });

  // A time typed in words, through the snooze dialog.
  await rows("Later").getByRole("button", { name: /^More actions for / }).click();
  await page.getByRole("menuitem", { name: "Choose a time…" }).click();
  const dialog = page.getByRole("dialog", { name: /^Snooze / });
  await dialog.getByRole("textbox", { name: "Until" }).fill("the day after never");
  await dialog.getByRole("button", { name: "Snooze" }).click();
  await expect(dialog.getByRole("status")).toContainText("Could not read that");
  await dialog.getByRole("textbox", { name: "Until" }).fill("+3d 8:15");
  await expect(dialog.getByRole("status")).toContainText(/^Comes back .*8:15/u);
  await dialog.getByRole("button", { name: "Snooze" }).click();
  await expect(dialog).toHaveCount(0);
  await expect(rows("Later").locator(".ux-marker")).toContainText(/8:15/u);

  // Done with D from the keyboard: out of the inbox, under Archived, and back with Undo.
  await show.getByRole("button", { name: "All" }).click();
  await expect(rows("Finished")).toHaveCount(1, { timeout: 15_000 });
  await rows("Finished").locator(".feed-title").focus();
  await page.keyboard.press("d");
  await expect(rows("Finished")).toHaveCount(0);
  await show.getByRole("button", { name: "Archived" }).click();
  await expect(rows("Finished")).toHaveCount(1, { timeout: 15_000 });
  await rows("Finished").getByRole("button", { name: /^Back to inbox/u }).click();
  await expect(rows("Finished")).toHaveCount(0);
  // Each filter says what it is when it is empty, and offers the way back.
  await page.getByRole("button", { name: "Undo" }).click();
  await expect(rows("Finished")).toHaveCount(1, { timeout: 15_000 });
  await rows("Finished").getByRole("button", { name: /^Back to inbox/u }).click();
  await expect(page.locator(".empty-state")).toContainText("Nothing is archived.");
  await page.locator(".empty-state").getByRole("button", { name: "Show the inbox" }).click();
  await expect(show.getByRole("button", { name: "Unread" })).toHaveAttribute("aria-pressed", "true");
  await expect(rows("Finished")).toHaveCount(1, { timeout: 15_000 });
});

test("a new dashboard starts from the recommended set in one press (Hick's law, Tesler's law)", async ({ page }) => {
  const board = await call<{ id: string }>(page, "POST", `${ws}/dashboards`, { name: `Laws dash ${run}`, scope: "personal", widgets: [] });
  await go(page, `page=dashboards&item=${board.id}`);
  await page.locator(".empty-state").getByRole("button", { name: "Edit dashboard" }).click();
  await expect(page.getByRole("combobox", { name: "New widget" })).toContainText("My work (recommended)");
  await page.getByRole("button", { name: "Add the recommended set" }).click();
  await expect(page.getByRole("group", { name: "Widget 1: My work" })).toBeVisible();
  await page.getByRole("button", { name: "Save dashboard" }).click();
  await expect(page.getByRole("button", { name: "Edit dashboard" })).toBeVisible();
  await expect(page.getByRole("region", { name: /^My work/u })).toBeVisible();
  // Each widget is the same card, side by side on one grid edge.
  const tops = await page.locator(".dash-grid > .widget").evaluateAll((widgets) => widgets.map((widget) => getComputedStyle(widget).borderTopLeftRadius));
  expect(new Set(tops).size).toBe(1);
});
