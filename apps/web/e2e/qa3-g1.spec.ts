import { expect, test, type Page } from "@playwright/test";
import { base, login } from "./helpers.ts";

// Fixes from the 2026-12-15 afternoon QA run, batch G1: the Move to project dialog tells workflow versions apart and
// explains a refusal behind an approval (A04-1, A07-3, ADR 0121); a published workflow shows its versions and the
// publication preview names what blocks it (A07b-3, A07b-4); an inactive field is read-only with Clear and field names
// are unique (A07b-1, A07b-2, ADR 0122).
test.describe.configure({ mode: "serial", timeout: 120_000 });

const run = Date.now().toString(36).slice(-6);
const upper = run.toUpperCase();

async function call<T>(page: Page, method: "GET" | "POST" | "PUT", path: string, body?: object, headers: Record<string, string> = {}, status = 200): Promise<T> {
  const response = await page.request.fetch(`/api/v4${path}`, { method, headers: { Origin: base, ...headers }, ...(body && { data: body }) });
  expect(response.status(), `${method} ${path}: ${await response.text()}`).toBe(status);
  return await response.json() as T;
}
const once = () => ({ "Idempotency-Key": crypto.randomUUID() });
const statuses = [["backlog", "Backlog"], ["todo", "To do"], ["active", "In progress"], ["done", "Done"], ["canceled", "Canceled"]]
  .map(([id = "", name]) => ({ id, name, category: id, color: "#456789" }));
type Issue = { id: string; key: string; version: number };

async function setup(page: Page) {
  await page.goto("/login");
  await login(page);
  await expect(page.getByRole("button", { name: /^Account: / }).first()).toBeAttached();
  const workspaces = (await call<{ items: { id: string; slug: string }[] }>(page, "GET", "/workspaces")).items;
  return workspaces.find((item) => item.slug === "workspace")?.id ?? workspaces[0]?.id ?? "";
}

async function project(page: Page, workspace: string, slug: string, key: string, name: string) {
  return (await call<{ id: string }>(page, "POST", `/workspaces/${workspace}/projects`, { slug: `${slug}-${run}`, key, name, visibility: "private" }, {}, 201)).id;
}

const etag = async (page: Page, workspace: string, id: string) => (await page.request.get(`/api/v4/workspaces/${workspace}/projects/${id}`)).headers().etag ?? "";

async function bind(page: Page, workspace: string, id: string, flow: string, version: number) {
  await call(page, "PUT", `/workspaces/${workspace}/projects/${id}/issue-types/task/workflow`, { workflowId: flow, version }, { "If-Match": await etag(page, workspace, id) });
}

async function revision(page: Page, workspace: string, flow: string) {
  return `"${String((await call<{ revision: number }>(page, "GET", `/workspaces/${workspace}/workflows/${flow}`)).revision)}"`;
}

async function publish(page: Page, workspace: string, flow: string) {
  const path = `/workspaces/${workspace}/workflows/${flow}`;
  const { previewToken } = await call<{ previewToken: string }>(page, "POST", `${path}/preview`, { mappings: [] }, { "If-Match": await revision(page, workspace, flow) });
  await call(page, "POST", `${path}/publish`, { mappings: [], previewToken }, { "If-Match": await revision(page, workspace, flow), ...once() });
}

/** "Gated": Start (To do → In progress) needs an approval; published as versions 1 and 2 with the same definition. */
async function gated(page: Page, workspace: string, label: string) {
  const transitions = [
    { id: crypto.randomUUID(), name: "Plan", from: "backlog", to: "todo" },
    { id: crypto.randomUUID(), name: "Start", from: "todo", to: "active", validator: { kind: "approvals", count: 1 } },
    { id: crypto.randomUUID(), name: "Complete", from: "active", to: "done" },
  ];
  const flow = (await call<{ id: string }>(page, "POST", `/workspaces/${workspace}/workflows`, { name: `${label} ${run}`, definition: { initialStatus: "backlog", statuses, transitions } }, once(), 201)).id;
  await publish(page, workspace, flow);
  await call(page, "POST", `/workspaces/${workspace}/workflows/${flow}/draft`, {}, { "If-Match": await revision(page, workspace, flow), ...once() });
  await publish(page, workspace, flow);
  return { flow, transitions, name: `${label} ${run}` };
}

async function openMove(page: Page, workspace: string, from: string, issue: Issue, to: string) {
  await page.goto(`/?workspace=${workspace}&project=${from}&tab=issues&issue=${issue.key}`);
  await page.locator(".issue-head").getByRole("button", { name: `Actions for ${issue.key}` }).click();
  await page.getByRole("menuitem", { name: "Move to project…" }).click();
  const move = page.getByRole("dialog", { name: `Move to project: ${issue.key}` });
  await move.getByRole("combobox", { name: "Project" }).click();
  await page.getByRole("listbox", { name: "Project" }).getByRole("option", { name: to }).click();
  return move;
}

test("A04-1, A07-3: the Move to project dialog tells versions apart and explains a refusal behind an approval", async ({ page }) => {
  const workspace = await setup(page);
  const { flow } = await gated(page, workspace, "G1 versions");
  const one = await project(page, workspace, "vone", `VA${upper}`, `G1 vone ${run}`);
  const two = await project(page, workspace, "vtwo", `VB${upper}`, `G1 vtwo ${run}`);
  const free = await project(page, workspace, "free", `VF${upper}`, `G1 builtin ${run}`);
  await bind(page, workspace, one, flow, 1);
  await bind(page, workspace, two, flow, 2);

  const backlog = await call<Issue>(page, "POST", `/workspaces/${workspace}/issues`, { projectId: one, title: `Versions ${run}` }, once(), 201);
  const versions = await openMove(page, workspace, one, backlog, `G1 vtwo ${run}`);
  await expect(versions.getByRole("status")).toContainText(`It follows VB${upper}’s Task workflow (version 2 of the same workflow) and keeps the status Backlog if that workflow’s rules let you put it there.`);
  await page.keyboard.press("Escape");

  const done = await call<Issue>(page, "POST", `/workspaces/${workspace}/issues`, { projectId: free, title: `Finished ${run}` }, once(), 201);
  await call(page, "POST", `/workspaces/${workspace}/issues/${done.id}/transition`, { toStatus: "done" }, { "If-Match": `"${String(done.version)}"`, ...once() });
  const refused = await openMove(page, workspace, free, done, `G1 vtwo ${run}`);
  await expect(refused.getByRole("status")).toContainText("(a different workflow) and keeps the status Done if that workflow’s rules let you put it there.");
  await refused.getByRole("button", { name: `Move to VB${upper}` }).click();
  await expect(refused.getByRole("alert")).toHaveText(`VB${upper}’s Task workflow doesn’t let ${done.key} arrive in Done: a transition on the way there needs approvals, `
    + `which do not move with an issue. Change its status here first, then move it and continue with VB${upper}’s transitions.`);
});

test("A07b-4, A07b-3: a published workflow shows its versions; the publication preview names the types and fields it lacks", async ({ page }) => {
  const workspace = await setup(page);
  const { flow, transitions, name } = await gated(page, workspace, "G1 published");
  const bound = await project(page, workspace, "pv", `PV${upper}`, `G1 pubcheck ${run}`);
  await bind(page, workspace, bound, flow, 2);
  await page.goto(`/?workspace=${workspace}&settings=workflows&item=${flow}`);
  const version = page.getByRole("region", { name: "Version 2 (in use)" });
  await expect(version.getByRole("listitem").filter({ hasText: "Start: To do → In progress" })).toContainText("1 approval from contributors or managers");
  // Versions only grow: a searchable list (Laws of UX: choice overload).
  await version.getByRole("combobox", { name: "Show version" }).click();
  await page.getByRole("listbox").getByRole("option", { name: "Version 1", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Version 1", exact: true })).toBeVisible();

  // A draft whose rule reads a field the bound type does not use.
  const field = await call<{ id: string }>(page, "POST", `/workspaces/${workspace}/fields`, { name: `Sign-off ${run}`, kind: "short-text", active: true }, {}, 201);
  await call(page, "POST", `/workspaces/${workspace}/workflows/${flow}/draft`, {}, { "If-Match": await revision(page, workspace, flow), ...once() });
  const ruled = transitions.map((edge) => edge.name === "Complete" ? { ...edge, validator: { kind: "field-required", fieldId: field.id } } : edge);
  await call(page, "PUT", `/workspaces/${workspace}/workflows/${flow}/draft`, { name, definition: { initialStatus: "backlog", statuses, transitions: ruled } },
    { "If-Match": await revision(page, workspace, flow) });
  await page.reload();
  await page.getByRole("button", { name: "Preview changes" }).click();
  const preview = page.getByRole("region", { name: "Publication preview" });
  await expect(preview).toContainText(`This project type doesn’t use every field these rules read (Sign-off ${run}):`);
  await expect(preview.getByRole("listitem")).toHaveText(`G1 pubcheck ${run}, type task`);
  await expect(preview).toContainText(`Required-field rules change for Sign-off ${run}.`);
});

test("A07b-1, A07b-2: an inactive field is read-only with Clear; a field name in use is refused in any case", async ({ page }) => {
  const workspace = await setup(page);
  const id = await project(page, workspace, "fld", `FD${upper}`, `G1 fieldcheck ${run}`);
  const name = `Mood ${run}`;
  const field = await call<{ id: string; version: number }>(page, "POST", `/workspaces/${workspace}/fields`, { name, kind: "boolean", active: true }, {}, 201);
  await call(page, "PUT", `/workspaces/${workspace}/projects/${id}/issue-types/task`, { active: true, fields: [{ fieldId: field.id, required: false }] }, { "If-Match": await etag(page, workspace, id) });
  const issue = await call<Issue>(page, "POST", `/workspaces/${workspace}/issues`, { projectId: id, title: `Moody ${run}`, customFields: [{ fieldId: field.id, value: { boolean: true } }] }, once(), 201);
  await call(page, "PUT", `/workspaces/${workspace}/fields/${field.id}`, { definition: { name, kind: "boolean", active: false } }, { "If-Match": `"${String(field.version)}"` });

  await page.goto(`/?workspace=${workspace}&project=${id}&tab=issues&issue=${issue.key}`);
  const view = page.getByRole("region", { name: `${issue.key} Moody ${run}` });
  await view.getByRole("button", { name: `${name} (inactive) Yes` }).click();
  await expect(page.getByRole("combobox", { name })).toHaveCount(0);
  await page.getByRole("button", { name: `Clear ${name}` }).click();
  await expect(page.getByText("Cleared when you save.")).toBeVisible();
  await page.getByRole("button", { name: "Save fields" }).click();
  await expect(view.getByRole("button", { name: new RegExp(`^${name} \\(inactive\\)`, "u") })).toHaveCount(0);
  const stored = await call<{ customFields?: { fieldId: string; value?: object }[] }>(page, "GET", `/workspaces/${workspace}/issues/${issue.id}`);
  expect(stored.customFields?.find((item) => item.fieldId === field.id)?.value).toBeUndefined();

  await page.goto(`/?workspace=${workspace}&settings=fields`);
  await expect(page.getByText("A field can’t be deleted, since issues keep its values")).toBeVisible();
  await page.getByRole("button", { name: "New field" }).click();
  const dialog = page.getByRole("dialog", { name: "New field" });
  await dialog.getByLabel("Field name").fill(name.toLowerCase());
  await dialog.getByRole("button", { name: "Create field" }).click();
  await expect(dialog.getByRole("alert")).toHaveText("Another field has this name. Field names are unique in any letter case.");
});
