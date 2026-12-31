import { expect, test, type Page } from "@playwright/test";
import { base, login, requiredEnv, sidebarView, viewAction, quickAdd, rowKey, openProject, moveCard } from "./helpers.ts";

test.describe.configure({ mode: "serial" });

async function starterWorkspace(page: Page) {
  const workspaces = await (await page.request.get("/api/v4/workspaces")).json() as { items: { id: string }[] };
  for (const workspace of workspaces.items) {
    const projects = await (await page.request.get(`/api/v4/workspaces/${workspace.id}/projects`)).json() as { items: { key: string }[] };
    if (projects.items.some((project) => project.key === "START")) return workspace.id;
  }
  throw new Error("starter workspace not found");
}

const column = (page: Page, name: string) => page.getByRole("region", { name: new RegExp(`^${name} \\d+ cards?$`, "u") });
requiredEnv("SCHOTY_E2E_URL");

test("admin configuration changes the board and is denied to members", async ({ page, browser }) => {
  await page.goto("/login");
  await login(page);
  await expect(page.getByRole("button", { name: "Account: Workspace Owner" })).toBeVisible();
  const workspace = await starterWorkspace(page);
  await page.goto(`/?workspace=${workspace}`);

  // Workflow: add a Review status and a second path out of To do, then publish.
  await page.getByRole("link", { name: "Settings" }).click();
  await page.getByRole("link", { name: "Workflows" }).click();
  await page.getByLabel("New workflow name").fill("Review flow");
  await page.getByRole("button", { name: "Create workflow" }).click();
  await expect(page.getByRole("heading", { name: "Review flow" })).toBeVisible();
  await page.getByLabel("New status").fill("Review");
  await page.getByRole("button", { name: "Add status" }).click();
  await page.getByRole("button", { name: "Add transition" }).click();
  await page.getByLabel("Transition name").last().fill("Send to review");
  // Statuses are data and can be many: searchable lists (Laws of UX: choice overload).
  const choose = async (name: string, option: string) => {
    await page.getByRole("combobox", { name }).click();
    await page.getByRole("listbox").getByRole("option", { name: option, exact: true }).click();
  };
  await choose("From status for Send to review", "To do");
  await choose("To status for Send to review", "Review");
  await page.getByRole("button", { name: "Save draft" }).click();
  await expect(page.getByText("draft revision 2")).toBeVisible();
  await page.getByRole("button", { name: "Preview changes" }).click();
  await page.getByRole("button", { name: "Publish version 1" }).click();
  await expect(page.getByText("Published version 1")).toBeVisible();

  // Custom field, then bind both to the project's Task type.
  await page.getByRole("link", { name: "Types and fields" }).click();
  await page.getByRole("button", { name: "New field" }).click();
  await page.getByLabel("Field name").fill("Estimate");
  await choose("Kind", "Whole number");
  await page.getByRole("button", { name: "Create field" }).click();
  await expect(page.getByRole("cell", { name: "Estimate", exact: true })).toBeVisible();
  // Settings' own section link: the navigator has a "Projects" link too (the landing page).
  await page.getByRole("main").getByRole("link", { name: "Projects", exact: true }).click();
  await page.getByRole("navigation", { name: "Managed projects" }).getByRole("link", { name: "START Starter" }).click();
  // One group of the project's settings at a time: the part's link opens it (Laws of UX: Hick's law, chunking).
  await page.getByRole("navigation", { name: "Project settings" }).getByRole("link", { name: "Issue types", exact: true }).click();
  await page.getByRole("button", { name: "Edit Task", exact: true }).click();
  await page.getByLabel("Use Estimate on Task").check();
  await page.getByRole("button", { name: "Save Task", exact: true }).click();
  // The editor closes and both tables say it (ADR 0197).
  await expect(page.getByRole("table", { name: "Issue types of Starter" }).getByRole("row", { name: /^Task (?!settings)/u })).toContainText("1 field");
  await expect(page.getByRole("table", { name: "Fields of Starter" }).getByRole("row", { name: /^Estimate/u }).getByRole("cell", { name: "Task", exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Edit Task", exact: true }).click();
  await expect(page.getByLabel("Use Estimate on Task")).toBeChecked();
  await page.getByRole("button", { name: "Cancel Task", exact: true }).click();
  // Leaving the built-in default cannot be undone, so it is asked about first (Laws of UX: Tesler's law, cognitive bias).
  await choose("Workflow for Task", "Review flow (version 1)");
  await page.getByRole("dialog", { name: "Use Review flow for Task?" }).getByRole("button", { name: "Use Review flow" }).click();
  await expect(page.getByRole("combobox", { name: "Workflow for Task" })).toHaveText("Review flow (version 1)");

  // The board maps the new status into an existing column.
  await sidebarView(page, "Starter", "Journey board");
  await viewAction(page, "Edit columns");
  await page.getByRole("combobox", { name: "Column for Starter Task Review" }).click();
  await page.getByRole("listbox", { name: "Column for Starter Task Review" }).getByRole("option", { name: "In progress", exact: true }).click();
  await page.getByRole("button", { name: "Save columns" }).click();
  await expect(page.getByRole("dialog")).toHaveCount(0);

  await openProject(page, "Starter", "Issues");
  await quickAdd(page, "Config card");
  const key = (await rowKey(page.getByRole("listitem", { name: /Config card/u })).innerText()).trim();
  await sidebarView(page, "Starter", "Journey board");
  await moveCard(page, key);
  await page.getByRole("dialog").getByRole("combobox", { name: "Column" }).click();
  await page.getByRole("listbox", { name: "Column" }).getByRole("option", { name: "To do", exact: true }).click();
  await page.getByRole("button", { name: "Move card" }).click();
  await expect(column(page, "To do").getByRole("link", { name: new RegExp(key, "u") })).toBeVisible();
  // Columns load separately; wait until Backlog has refetched too.
  await expect(column(page, "Backlog").getByRole("link", { name: new RegExp(key, "u") })).toHaveCount(0);

  // Two transitions now lead into In progress, so the board asks which one.
  await moveCard(page, key);
  await page.getByRole("dialog").getByRole("combobox", { name: "Column" }).click();
  await page.getByRole("listbox", { name: "Column" }).getByRole("option", { name: "In progress", exact: true }).click();
  await page.getByRole("button", { name: "Move card" }).click();
  await expect(page.getByRole("heading", { name: "Choose a transition" })).toBeVisible();
  const prompt = page.getByRole("dialog", { name: "Choose a transition" });
  await expect(prompt.getByRole("button", { name: "Start", exact: true })).toBeVisible();
  await prompt.getByRole("button", { name: "Send to review" }).click();
  const card = column(page, "In progress").getByRole("link", { name: new RegExp(key, "u") });
  await expect(card).toBeVisible();
  await expect(column(page, "In progress").locator(".card", { hasText: key })).toContainText("Review");

  // The bound field is editable on the issue.
  await card.click();
  const detail = page.getByRole("region", { name: new RegExp(key, "u") });
  await detail.getByRole("button", { name: /^Estimate/u }).click();
  const fields = page.getByRole("dialog", { name: "Fields" });
  await fields.getByLabel("Estimate").fill("5");
  const saved = page.waitForResponse((r) => r.request().method() === "PATCH" && /\/issues\/[^/]+$/u.test(new URL(r.url()).pathname));
  await fields.getByRole("button", { name: "Save fields" }).click();
  expect((await saved).status()).toBe(200);
  await expect(fields).toBeHidden();
  await expect(detail.getByRole("button", { name: "Estimate 5" })).toBeFocused();
  await page.reload();
  await expect(detail.getByRole("button", { name: "Estimate 5" })).toBeVisible();

  // A member sees no admin sections and the server rejects admin calls.
  await page.getByRole("link", { name: "Settings" }).click();
  await page.getByRole("link", { name: "Members" }).click();
  await expect(page).toHaveTitle("Members · Settings · Schoty");
  // The form stands under the member table; the link at its top goes there.
  await page.getByRole("link", { name: "Invite people" }).click();
  await expect(page.getByLabel("Email")).toBeFocused();
  await page.getByLabel("Email").fill("member@example.test");
  await page.getByRole("button", { name: "Invite" }).click();
  const token = (await page.locator("code.one-time").innerText()).trim();
  const member = await browser.newPage({ baseURL: base });
  try {
    await member.goto("/invite");
    await member.getByLabel("Workspace invitation").check();
    await member.getByLabel("Workspace ID").fill(workspace);
    await member.getByLabel("Invitation token").fill(token);
    await member.getByLabel("Display name").fill("Plain Member");
    await member.getByLabel("Password", { exact: true }).fill("member fixture password only");
    await member.getByRole("button", { name: "Accept invitation" }).click();
    // After the flow's designed last step ("You joined …"), which goes on by itself.
    await expect(member.getByRole("button", { name: "Account: Plain Member" })).toBeVisible({ timeout: 10_000 });
    await member.goto(`/?workspace=${workspace}&settings=projects`);
    await expect(member.getByText("You don’t manage any projects.")).toBeVisible();
    await expect(member.getByRole("link", { name: "Workflows" })).toHaveCount(0);
    await member.goto(`/?workspace=${workspace}&settings=workflows`);
    await expect(member.getByText("Only workspace owners and admins manage workflows.")).toBeVisible();
    const denied = await member.request.post(`/api/v4/workspaces/${workspace}/workflows`, {
      headers: { Origin: base, "Idempotency-Key": "member-denied" }, data: { name: "Nope", definition: { initialStatus: "a", statuses: [], transitions: [] } },
    });
    expect([403, 404]).toContain(denied.status());
    const fields = await member.request.post(`/api/v4/workspaces/${workspace}/fields`, { headers: { Origin: base }, data: { name: "Nope", kind: "boolean", active: true } });
    expect([403, 404]).toContain(fields.status());
  } finally { await member.close(); }
});
