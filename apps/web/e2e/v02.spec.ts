import { readFile } from "node:fs/promises";
import { expect, test, type Page } from "@playwright/test";
import { base, login, post, viewAction, quickAdd, rowKey, openBacklogGroups } from "./helpers.ts";

// v0.2 journeys (docs/14-v0.2.md). Runs after the visual baselines so its data does not change them.
test.describe.configure({ mode: "serial" });

async function starter(page: Page) {
  const workspaces = await (await page.request.get("/api/v4/workspaces")).json() as { items: { id: string }[] };
  for (const workspace of workspaces.items) {
    const projects = await (await page.request.get(`/api/v4/workspaces/${workspace.id}/projects`)).json() as { items: { id: string; key: string }[] };
    const project = projects.items.find((item) => item.key === "START");
    if (project) return { workspace: workspace.id, project: project.id };
  }
  throw new Error("starter workspace not found");
}

test("create an issue from a template (A01)", async ({ page }) => {
  await page.goto("/login");
  await login(page);
  await expect(page.getByRole("button", { name: "Account: Workspace Owner" })).toBeVisible();
  const { workspace, project } = await starter(page);
  await page.goto(`/?workspace=${workspace}&settings=projects&item=${project}`);
  await page.getByRole("navigation", { name: "Project settings" }).getByRole("link", { name: "Templates", exact: true }).click();
  const panel = page.getByRole("region", { name: "Issue templates" });
  await panel.getByRole("button", { name: "New template" }).click();
  const dialog = page.getByRole("dialog", { name: "New template" });
  await dialog.getByLabel("Template name").fill("Bug report");
  // Types are data: a searchable list (Laws of UX: choice overload).
  await dialog.getByRole("combobox", { name: "Type" }).click();
  await page.getByRole("listbox").getByRole("option", { name: "Bug", exact: true }).click();
  await dialog.getByLabel("Priority").selectOption("high");
  await dialog.getByLabel("Issue title").fill("Bug: ");
  await dialog.getByLabel("Due date (days after creation)").fill("2");
  await dialog.getByLabel("Description").fill("Steps to reproduce");
  await dialog.getByRole("button", { name: "Create template" }).click();
  await expect(panel.getByRole("button", { name: "Edit Bug report" })).toBeVisible();

  await page.goto(`/?workspace=${workspace}&project=${project}&tab=issues`);
  await page.locator(".view-head").getByRole("button", { name: "New issue", exact: true }).click();
  const create = page.getByRole("dialog", { name: /New issue in/u });
  // The New issue dialog's chips (ADR 0088): Template and Priority are buttons that open a list.
  await create.getByRole("button", { name: /^Template/u }).click();
  await create.getByRole("option", { name: "Bug report", exact: true }).click();
  await expect(create.getByRole("button", { name: "Priority High" })).toBeVisible();
  await create.getByLabel("Title").fill("Bug: login loops");
  await create.getByRole("button", { name: "Create issue" }).click();
  const detail = page.getByRole("region", { name: /login loops/u });
  await expect(detail.getByText("Steps to reproduce")).toBeVisible();
  await expect(detail.getByRole("button", { name: "Priority High" })).toBeVisible();
});

test("schedule, pause and resume a recurring issue (A02)", async ({ page }) => {
  await page.goto("/login");
  await login(page);
  await expect(page.getByRole("button", { name: "Account: Workspace Owner" })).toBeVisible();
  const { workspace, project } = await starter(page);
  await page.goto(`/?workspace=${workspace}&settings=projects&item=${project}`);
  await page.getByRole("navigation", { name: "Project settings" }).getByRole("link", { name: "Recurring issues", exact: true }).click();
  const panel = page.getByRole("region", { name: "Recurring issues" });
  await panel.getByRole("button", { name: "New recurring issue" }).click();
  const dialog = page.getByRole("dialog", { name: "New recurring issue" });
  await dialog.getByRole("combobox", { name: "Template" }).click();
  await page.getByRole("listbox").getByRole("option", { name: "Bug report", exact: true }).click();
  await dialog.getByLabel("Every").fill("2");
  await dialog.getByRole("checkbox", { name: "Mon" }).check();
  await dialog.getByRole("checkbox", { name: "Thu" }).check();
  await dialog.getByLabel("Time", { exact: true }).fill("08:30");
  await dialog.getByLabel("Time zone").fill("Europe/Berlin");
  await dialog.getByRole("button", { name: "Create rule" }).click();
  const rule = panel.getByRole("listitem", { name: "Bug report" });
  await expect(rule).toContainText(/Every 2 weeks on Mon, Thu at 8:30\sAM \(Europe\/Berlin\)/u);
  await expect(rule).toContainText("Next:");
  await rule.getByRole("button", { name: "Pause" }).click();
  await expect(rule).toContainText("Paused");
  await rule.getByRole("button", { name: "Resume" }).click();
  await expect(rule).toContainText("Next:");
});

test("bulk edit selected issues (A03)", async ({ page }) => {
  await page.goto("/login");
  await login(page);
  await expect(page.getByRole("button", { name: "Account: Workspace Owner" })).toBeVisible();
  const { workspace, project } = await starter(page);
  await page.goto(`/?workspace=${workspace}&project=${project}&tab=issues`);
  for (const title of ["Bulk one", "Bulk two", "Bulk three"]) {
    await quickAdd(page, title);
    await expect(page.getByRole("listitem", { name: new RegExp(title, "u") })).toBeVisible();
  }
  const keys: string[] = [];
  for (const title of ["Bulk one", "Bulk two", "Bulk three"]) {
    keys.push((await rowKey(page.getByRole("listitem", { name: new RegExp(title, "u") })).innerText()).trim());
  }
  for (const key of keys) await page.getByLabel(`Select ${key}`, { exact: true }).check();
  const bar = page.getByRole("region", { name: "Bulk edit" });
  await expect(bar).toContainText("3 selected");
  await bar.getByLabel("Set priority").selectOption("urgent");
  // With several issues selected a pick waits for Apply (A17-19).
  await expect(bar).toContainText("Not applied yet: Priority: Urgent.");
  await bar.getByRole("button", { name: "Apply to 3 issues" }).click();
  await expect(page.getByRole("status").filter({ hasText: "Updated" })).toContainText("Updated 3 of 3.");
  for (const title of ["Bulk one", "Bulk two", "Bulk three"]) {
    await expect(page.getByRole("listitem", { name: new RegExp(title, "u") })).toContainText("Urgent");
  }
  // The selection stays cleared after success.
  await expect(bar).toHaveCount(0);
});

test("inbox updates live, opens the issue and marks it read; My work lists it (A04, A06)", async ({ page, browser }) => {
  await page.goto("/login");
  await login(page);
  await expect(page.getByRole("button", { name: "Account: Workspace Owner" })).toBeVisible();
  const { workspace, project } = await starter(page);
  const email = "inbox@example.test";
  const invite = await (await post(page, `/workspaces/${workspace}/invites`, { email, role: "member" })).json() as { token: string };
  const context = await browser.newContext({ baseURL: base });
  const member = await context.newPage();
  try {
    const redeemed = await member.request.post(`/api/v4/workspaces/${workspace}/invites/redeem`, {
      headers: { Origin: base }, data: { token: invite.token, displayName: "Inbox Person", password: "inbox fixture password only" },
    });
    expect(redeemed.status()).toBe(201);
    const me = await (await member.request.get("/api/v4/me")).json() as { id: string };
    const tag = (await page.request.get(`/api/v4/workspaces/${workspace}/projects/${project}`)).headers().etag ?? "";
    expect((await page.request.post(`/api/v4/workspaces/${workspace}/projects/${project}/grants`, {
      headers: { Origin: base, "If-Match": tag }, data: { userId: me.id, role: "contributor" },
    })).status()).toBe(201);

    await member.goto(`/?workspace=${workspace}&page=inbox`);
    await expect(member.getByText("You’re all caught up.")).toBeVisible();
    const response = await page.request.post(`/api/v4/workspaces/${workspace}/issues`, {
      headers: { Origin: base, "Idempotency-Key": crypto.randomUUID() }, data: { projectId: project, title: "Inbox ping", assigneeIds: [me.id] },
    });
    expect(response.status()).toBe(201);
    const created = await response.json() as { key: string };
    const item = member.getByRole("link", { name: new RegExp(`Workspace Owner assigned you to ${created.key} Inbox ping`, "u") });
    await expect(item).toBeVisible();
    await expect(member.getByRole("link", { name: "Inbox 1 unread", exact: true })).toContainText("1");
    await item.click();
    await expect(member.getByRole("region", { name: new RegExp(created.key, "u") })).toBeVisible();
    // The issue view covers the inbox; closing it shows the item was marked read.
    await member.getByRole("button", { name: "Close issue" }).click();
    await expect(member.getByText("You’re all caught up.")).toBeVisible();

    await member.getByRole("navigation", { name: "Areas" }).getByRole("link", { name: "My work" }).click();
    await expect(member.getByRole("region", { name: /Later or no due date/u })).toContainText("Inbox ping");
  } finally {
    await context.close();
  }
});

test("show a saved view as a grouped list and change its columns (A07)", async ({ page }) => {
  await page.goto("/login");
  await login(page);
  await expect(page.getByRole("button", { name: "Account: Workspace Owner" })).toBeVisible();
  const { workspace, project } = await starter(page);
  const created = await page.request.post(`/api/v4/workspaces/${workspace}/views`, {
    headers: { Origin: base, "Idempotency-Key": crypto.randomUUID() },
    data: { name: "Triage list", scope: "personal", query: { filter: { kind: "project", id: project }, sort: { field: "priority", direction: "desc" } },
      display: { layout: "list", grouping: "priority", columns: ["key", "title", "priority"] } },
  });
  expect(created.status()).toBe(201);
  const view = await created.json() as { id: string };
  // One kind of list (ADR 0198): an address from when it could be a table opens it too, with the view's columns, sort and grouping.
  for (const address of ["", "&display=table"]) {
    await page.goto(`/?workspace=${workspace}&view=${view.id}${address}`);
    await expect(page.getByRole("heading", { name: "Triage list" })).toBeVisible();
    await expect(page.getByRole("region", { name: "Urgent", exact: true }).getByRole("listitem", { name: /Bulk one/u })).toBeVisible();
    await expect(page.locator(".row-table-head .row-key")).toHaveText("Key");
    await expect(page.locator(".row-table-head .row-due")).toHaveCount(0);
    await expect(page.getByRole("columnheader")).toHaveCount(0);
    await expect(page.locator(".view-head").getByText("Table", { exact: true })).toHaveCount(0);
  }
  await viewAction(page, "View settings");
  const dialog = page.getByRole("dialog", { name: "View settings" });
  await dialog.getByLabel("Group by").selectOption("status");
  await dialog.getByRole("checkbox", { name: "Due" }).check();
  await dialog.getByRole("button", { name: "Save view" }).click();
  await expect(page.getByRole("region", { name: "Backlog" })).toBeVisible();
  await expect(page.locator(".row-table-head .row-due")).toHaveText("Due");
  await viewAction(page, "Duplicate");
  await expect(page.getByRole("heading", { name: "Triage list (copy)" })).toBeVisible();
});

test("export an archive, import it as a new workspace, and download an issue as Markdown (A08)", async ({ page }) => {
  await page.goto("/login");
  await login(page);
  await expect(page.getByRole("button", { name: "Account: Workspace Owner" })).toBeVisible();
  const { workspace, project } = await starter(page);
  await page.goto(`/?workspace=${workspace}&settings=data`);
  const download = page.waitForEvent("download");
  await page.getByRole("button", { name: "Download archive" }).click();
  const archive = await (await download).path();

  await page.getByRole("link", { name: "Backups and import" }).click();
  const panel = page.getByRole("region", { name: "Import a workspace" });
  await panel.getByLabel("Archive").setInputFiles(archive);
  await panel.getByLabel("New workspace name").fill("Imported workspace");
  await panel.getByRole("button", { name: "Import" }).click();
  const status = panel.getByRole("status");
  await expect(status).toContainText("Imported Imported workspace");
  await status.getByRole("link", { name: "Imported workspace" }).click();
  await expect(page.getByRole("button", { name: "Pages of Starter", exact: true })).toBeVisible();

  // Markdown export of one issue in the original workspace.
  await openBacklogGroups(page, [project]);
  await page.goto(`/?workspace=${workspace}&project=${project}&tab=issues`);
  await page.getByRole("listitem", { name: /Bulk one/u }).getByRole("link").click();
  const md = page.waitForEvent("download");
  // Download as Markdown is in the issue's "…" menu (ADR 0089).
  await page.locator(".issue-tools").getByRole("button", { name: /^Actions for / }).click();
  await page.getByRole("menuitem", { name: "Download as Markdown" }).click();
  const text = await readFile(await (await md).path(), "utf8");
  expect(text).toMatch(/^# START-\d+: Bulk one/u);
});
