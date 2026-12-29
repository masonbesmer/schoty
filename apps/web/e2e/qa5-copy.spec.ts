import { expect, test, type Page } from "@playwright/test";
import { base, login } from "./helpers.ts";

// QA run f275947 (2026-12-22), fix agent copy: one of something is singular (P09-008), dates and periods read as "Dec 7"
// (P09-003, P09-013), names stand where ids stood (P10-004, P12-004, P19-013), and a public page that shares nothing does
// not say it does (P27-012).
test.describe.configure({ mode: "serial", timeout: 120_000 });

const run = Date.now().toString(36).slice(-5);
const name = `Words ${run}`;
type Row = { id: string; key: string; version: number };

let page: Page;
let ws = "";
let id = "";
let issue: Row;

async function call<T>(method: "GET" | "POST" | "PUT", path: string, body?: object, version?: number): Promise<T> {
  const response = await page.request.fetch(`/api/v4${path}`, {
    method, headers: { Origin: base, ...(method !== "GET" && { "Idempotency-Key": crypto.randomUUID() }), ...(version && { "If-Match": `"${String(version)}"` }) }, ...(body && { data: body }),
  });
  expect(response.ok(), `${method} ${path}: ${String(response.status())} ${await response.text()}`).toBe(true);
  return await response.json() as T;
}
const go = (query: string) => page.goto(`/?workspace=${ws.split("/")[2] ?? ""}&${query}`);
const year = new Date().getFullYear();

test.beforeAll(async ({ browser }) => {
  page = await (await browser.newContext({ baseURL: base, viewport: { width: 1440, height: 900 } })).newPage();
  await page.goto("/login");
  await login(page);
  await expect(page.getByRole("button", { name: /^Account: /u })).toBeVisible();
  const list = (await call<{ items: { id: string; slug: string }[] }>("GET", "/workspaces")).items;
  ws = `/workspaces/${list.find((item) => item.slug === "workspace")?.id ?? list[0]?.id ?? ""}`;
  id = (await call<Row>("POST", `${ws}/projects`, { slug: `words-${run}`, key: `W${run.toUpperCase()}`, name, visibility: "workspace" })).id;
  issue = await call<Row>("POST", `${ws}/issues`, { projectId: id, title: `Only one ${run}`, startDate: `${String(year)}-06-09`, dueDate: `${String(year)}-06-11` });
});
test.afterAll(async () => { await page.context().close(); });

test("P09-003, P09-008, P09-013: a view of one issue, its week and its dates", async () => {
  const view = await call<Row>("POST", `${ws}/views`, { name: `One ${run}`, scope: "project", scopeId: id, query: { filter: { kind: "project", id } }, display: { layout: "list", grouping: "none", columns: [] } });
  await go(`view=${view.id}`);
  await expect(page.locator(".view-count")).toHaveText("1 issue");
  await page.clock.setFixedTime(new Date(`${String(year)}-06-10T12:00:00Z`));
  await go(`view=${view.id}&as=calendar`);
  await page.getByRole("combobox", { name: "Show", exact: true }).selectOption("week");
  const calendar = page.getByRole("region", { name: new RegExp(`One ${run} · Calendar`, "u") });
  // The frame stands before its days do.
  await expect(calendar.locator("[data-day]").first()).toBeVisible();
  const [monday = "", sunday = ""] = await calendar.locator("[data-day]").evaluateAll((days) => [days[0], days.at(-1)].map((day) => day?.getAttribute("data-day") ?? ""));
  const day = (value: string) => String(Number(value.slice(8)));
  await expect(calendar).toContainText(new RegExp(`Jun ${day(monday)} – (?:Jun )?${day(sunday)}, ${String(year)}`, "u"));
  await expect(calendar.getByRole("region").filter({ hasText: issue.key })).toContainText("Jun 9 → Jun 11");
  await page.clock.setFixedTime(new Date());
});

test("P10-004, P10-009: release notes are named after the release, and an empty milestone says so", async () => {
  const milestone = await call<Row>("POST", `${ws}/projects/${id}/milestones`, { name: `Spring ${run}` });
  await call("POST", `${ws}/projects/${id}/milestones`, { name: `Someday ${run}` });
  await call("POST", `${ws}/projects/${id}/milestones/${milestone.id}/release`, { releaseName: `v${run}` }, milestone.version);
  await go(`project=${id}&tab=milestones`);
  const someday = page.getByRole("listitem", { name: `Someday ${run}` });
  await expect(someday).toContainText("No dates");
  await expect(someday).toContainText("No issues");
  await page.getByRole("button", { name: `Release notes of Spring ${run}` }).click();
  await expect(page.getByRole("dialog", { name: `Release notes: v${run} (Spring ${run})` })).toBeVisible();
  await page.keyboard.press("Escape");
});

test("P12-004: moving says what the other project calls the status it keeps", async () => {
  const status = (key: string, label: string, category: string) => ({ id: key, name: label, category, color: "#456789" });
  const made = await call<{ id: string; revision: number }>("POST", `${ws}/workflows`, { name: `Words ${run}`, definition: { initialStatus: "backlog",
    statuses: [status("backlog", "Ideas", "backlog"), status("done", "Done", "done")], transitions: [{ id: crypto.randomUUID(), name: "Finish", from: "backlog", to: "done" }] } });
  const { previewToken } = await call<{ previewToken: string }>("POST", `${ws}/workflows/${made.id}/preview`, { mappings: [] }, made.revision);
  await call("POST", `${ws}/workflows/${made.id}/publish`, { mappings: [], previewToken }, made.revision);
  const target = await call<Row>("POST", `${ws}/projects`, { slug: `ideas-${run}`, key: `I${run.toUpperCase()}`, name: `Ideas ${run}`, visibility: "workspace" });
  await call("PUT", `${ws}/projects/${target.id}/issue-types/task/workflow`, { workflowId: made.id, version: 1 }, (await call<Row>("GET", `${ws}/projects/${target.id}`)).version);
  await go(`project=${id}&tab=issues&issue=${issue.key}`);
  await page.getByRole("button", { name: `Actions for ${issue.key}` }).last().click();
  await page.getByRole("menuitem", { name: /^Move to project/u }).click();
  const move = page.getByRole("dialog", { name: `Move to project: ${issue.key}` });
  await move.getByRole("combobox", { name: "Project" }).click();
  await page.getByRole("listbox", { name: "Project" }).getByRole("option", { name: `Ideas ${run}` }).click();
  await expect(move.getByRole("status")).toContainText("keeps the status Backlog, called Ideas there");
  await page.keyboard.press("Escape");
});

test("P19-013: a rule's runs name the trigger and the steps, and link the issue", async () => {
  const rules = `${ws}/projects/${id}/automations`;
  const rule = await call<Row>("POST", rules, { name: `Greet ${run}`, draft: { schemaVersion: 1, trigger: { type: "issue.created" }, layout: {},
    nodes: [{ id: "if1", type: "condition", condition: { field: "priority", op: "in", values: ["urgent"] } }, { id: "do1", type: "action", action: { type: "issue.comment", text: "Hello" } }],
    edges: [{ from: "trigger", to: "if1" }, { from: "if1", to: "do1", when: "true" }] } });
  const live = await call<Row>("POST", `${rules}/${rule.id}/publish`, undefined, rule.version);
  await call("POST", `${rules}/${rule.id}/state`, { enabled: true }, live.version);
  const urgent = await call<Row>("POST", `${ws}/issues`, { projectId: id, title: `Urgent ${run}`, priority: "urgent" });
  await go(`settings=projects&item=${id}`);
  await page.getByRole("navigation", { name: "Project settings" }).getByRole("link", { name: "Automations", exact: true }).click();
  await page.getByRole("region", { name: "Automations" }).getByRole("listitem", { name: `Greet ${run}` }).getByRole("button", { name: "Open" }).click();
  const row = page.getByRole("region", { name: "Runs" }).getByRole("row").filter({ hasText: urgent.key });
  await expect(row).toContainText("Issue created", { timeout: 30_000 });
  await expect(row).toContainText("Step 1: If Priority is one of: true", { timeout: 30_000 });
  await expect(row).toContainText("Step 2: Add comment: succeeded", { timeout: 30_000 });
  await expect(row.getByRole("link", { name: urgent.key })).toBeVisible();
});

test("P27-012: a public address without a board does not say something is shared", async ({ browser }) => {
  const visitor = await (await browser.newContext({ baseURL: base })).newPage();
  await visitor.goto("/p/no-such-board-0000000000000000");
  await expect(visitor.getByRole("heading", { name: "Board not found" })).toBeVisible();
  await expect(visitor.getByText("Shared read-only with Schoty.")).toHaveCount(0);
  await visitor.context().close();
});
