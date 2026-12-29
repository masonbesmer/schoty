import { expect, test, type Page } from "@playwright/test";
import { base, login, projectAction } from "./helpers.ts";

// QA proposals batch 3 (ADR 0105, ADR 0106): CSV parents and milestones, the same-file notice, "Don't follow imported
// issues", the release-notes introduction, the sub-issue milestone default and done hint, and a recurring rule's history.
test.describe.configure({ mode: "serial", timeout: 120_000 });

const run = Date.now().toString(36).slice(-6);
const key = `P${run.toUpperCase()}`.slice(0, 10);

async function call<T>(page: Page, method: "GET" | "POST" | "PUT", path: string, body?: object, status = 200, headers: Record<string, string> = {}): Promise<T> {
  const response = await page.request.fetch(`/api/v4${path}`, {
    method, headers: { Origin: base, ...(method === "POST" && { "Idempotency-Key": crypto.randomUUID() }), ...headers }, ...(body && { data: body }),
  });
  expect(response.status(), `${method} ${path}: ${await response.text()}`).toBe(status);
  return await response.json() as T;
}

type Issue = { id: string; key: string; parentId?: string; milestoneId?: string; version: number };
let workspace = "";
let project = "";
let milestone = "";

test.beforeEach(async ({ page }) => {
  await page.goto("/login");
  await login(page);
  await expect(page.getByRole("button", { name: /^Account: / }).first()).toBeAttached();
  if (project) return;
  const workspaces = (await call<{ items: { id: string; slug: string }[] }>(page, "GET", "/workspaces")).items;
  workspace = workspaces.find((item) => item.slug === "workspace")?.id ?? workspaces[0]?.id ?? "";
  project = (await call<{ id: string }>(page, "POST", `/workspaces/${workspace}/projects`,
    { slug: `plan-${run}`, key, name: `Planning ${run}`, visibility: "private" }, 201)).id;
  milestone = (await call<{ id: string }>(page, "POST", `/workspaces/${workspace}/projects/${project}/milestones`, { name: `Spring ${run}` }, 201)).id;
});

test("A08-1, A08-4, A17-10: CSV rows link parents and milestones; the same file is noticed; importer does not follow", async ({ page }) => {
  const csv = ["Title,Key,Parent,Milestone", `Child ${run},OLD-2,OLD-1,spring ${run}`, `Epic ${run},OLD-1,,Spring ${run}`].join("\r\n") + "\r\n";
  await page.goto(`/?workspace=${workspace}&project=${project}&tab=issues`);
  await projectAction(page, "Import CSV");
  const section = page.getByRole("region", { name: "Import CSV" });
  await section.getByLabel("CSV file").setInputFiles({ name: "plan.csv", mimeType: "text/csv", buffer: Buffer.from(csv) });
  await expect(section.getByRole("combobox", { name: "Import column Parent as" })).toHaveAttribute("data-value", "parent");
  await expect(section.getByRole("combobox", { name: "Import column Milestone as" })).toHaveAttribute("data-value", "milestone");
  await section.getByRole("combobox", { name: "Import column Key as" }).click();
  await page.getByRole("listbox", { name: "Import column Key as" }).getByRole("option", { name: "External key" }).click();
  await section.getByRole("checkbox", { name: /Don’t follow imported issues/u }).check();
  await section.getByRole("button", { name: "Preview" }).click();
  const preview = section.getByRole("table", { name: "Preview" });
  await expect(preview.getByRole("row", { name: new RegExp(`Child ${run}`, "u") })).toContainText("Ready");
  await section.getByRole("button", { name: "Import 2 issues" }).click();
  await expect(section.getByRole("list", { name: "Imported issues" }).getByRole("listitem")).toHaveCount(2);
  const issues = await call<{ items: Issue[] }>(page, "POST", `/workspaces/${workspace}/issues/query`, { filter: { kind: "project", id: project } });
  const epic = issues.items.find((item) => item.key === `${key}-2`);
  const child = issues.items.find((item) => item.key === `${key}-1`);
  expect(child?.parentId).toBe(epic?.id);
  expect(child?.milestoneId).toBe(milestone);

  // The same file again: the preview says when it was imported.
  // The form is disabled until the import's refresh has finished.
  await expect(section.getByLabel("CSV file")).toBeEnabled();
  await section.getByLabel("CSV file").setInputFiles({ name: "plan.csv", mimeType: "text/csv", buffer: Buffer.from(csv) });
  await section.getByRole("combobox", { name: "Import column Key as" }).click();
  await page.getByRole("listbox", { name: "Import column Key as" }).getByRole("option", { name: "External key" }).click();
  await section.getByRole("button", { name: "Preview" }).click();
  await expect(section.getByRole("alert").filter({ hasText: "This file was already imported" })).toBeVisible();
});

test("A17-8: the release-notes introduction is edited on the milestone and heads the notes", async ({ page }) => {
  await page.goto(`/?workspace=${workspace}&settings=projects&item=${project}`);
  await page.getByRole("navigation", { name: "Project settings" }).getByRole("link", { name: "Milestones", exact: true }).click();
  const panel = page.getByRole("region", { name: "Milestones" });
  const item = panel.getByRole("listitem", { name: `Spring ${run}` });
  // Edit is in the row's "…" with Delete (Laws of UX: Hick's law).
  await item.getByRole("button", { name: `More actions for Spring ${run}` }).click();
  await page.getByRole("menuitem", { name: "Edit…" }).click();
  const form = page.getByRole("dialog", { name: `Edit Spring ${run}` });
  await form.getByLabel("Release notes introduction (optional, Markdown)").fill("Highlights: faster -> smoother");
  await form.getByRole("button", { name: "Save milestone" }).click();
  await expect(form).toHaveCount(0);
  await item.getByRole("button", { name: "Release notes" }).click();
  const notes = page.getByRole("dialog", { name: `Release notes: Spring ${run}` }).getByLabel("Release notes in Markdown");
  await expect(notes).toContainText(`# Spring ${run}\n\nHighlights: faster -> smoother`);
  await expect(notes).not.toContainText("\\>");
});

test("A17-7: a sub-issue starts in the epic's milestone; with every sub-issue done the epic offers a move to done", async ({ page }) => {
  const epic = await call<Issue>(page, "POST", `/workspaces/${workspace}/issues`, { projectId: project, title: `Epic two ${run}`, type: "epic", milestoneId: milestone }, 201);
  await page.goto(`/?workspace=${workspace}&project=${project}&issue=${epic.key}`);
  await page.getByRole("button", { name: "Add sub-issue" }).click();
  const dialog = page.getByRole("dialog", { name: `New sub-issue of ${epic.key}` });
  await expect(dialog.getByRole("button", { name: `Milestone Spring ${run}` })).toBeVisible();
  await dialog.getByLabel("Title").fill(`Sub ${run}`);
  await dialog.getByRole("button", { name: "Create issue" }).click();
  await expect(dialog).toHaveCount(0);
  const children = await call<{ items: Issue[] }>(page, "GET", `/workspaces/${workspace}/issues/${epic.id}/children`);
  expect(children.items[0]?.milestoneId).toBe(milestone);
  const sub = children.items[0];
  if (!sub) throw new Error("no sub-issue");
  await call(page, "POST", `/workspaces/${workspace}/issues/${sub.id}/transition`, { toStatus: "done" }, 200, { "If-Match": `"${String(sub.version)}"` });
  await page.reload();
  const hint = page.getByRole("status").filter({ hasText: "All sub-issues are done" });
  await expect(hint).toBeVisible();
  await hint.getByRole("button", { name: `Move ${epic.key} to Done` }).click();
  await expect(hint).toHaveCount(0);
});

test("A08-11: a recurring rule's History lists its occurrences", async ({ page }) => {
  const template = await call<{ id: string }>(page, "POST", `/workspaces/${workspace}/projects/${project}/templates`, { name: `Weekly ${run}`, type: "task", title: `Weekly ${run}` }, 201);
  await call(page, "POST", `/workspaces/${workspace}/projects/${project}/recurrences`,
    { templateId: template.id, frequency: "daily", interval: 1, startDate: "2026-12-14", time: "09:00", timeZone: "UTC" }, 201);
  await page.goto(`/?workspace=${workspace}&settings=projects&item=${project}`);
  await page.getByRole("navigation", { name: "Project settings" }).getByRole("link", { name: "Recurring issues", exact: true }).click();
  const rule = page.getByRole("region", { name: "Recurring issues" }).getByRole("listitem", { name: `Weekly ${run}` });
  await rule.getByText("History").click();
  await expect(rule.getByRole("list", { name: "Occurrences" }).or(rule.getByText("No occurrences yet."))).toBeVisible();
});
