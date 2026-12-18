import { expect, test, type Page } from "@playwright/test";
import { base, login, quickAdd } from "./helpers.ts";

test.describe.configure({ mode: "serial" });

const memberEmail = "member@example.test"; // invited by admin.spec.ts
const memberPassword = "member fixture password only";

async function starter(page: Page) {
  const workspaces = await (await page.request.get("/api/v2/workspaces")).json() as { items: { id: string }[] };
  for (const workspace of workspaces.items) {
    const projects = await (await page.request.get(`/api/v2/workspaces/${workspace.id}/projects`)).json() as { items: { id: string; key: string }[] };
    const project = projects.items.find((item) => item.key === "START");
    if (project) return { workspace: workspace.id, project: project.id };
  }
  throw new Error("starter workspace not found");
}

async function etag(page: Page, path: string) {
  const response = await page.request.get("/api/v2" + path);
  expect(response.ok(), path).toBe(true);
  return response.headers().etag ?? "";
}

test("two browsers converge, see presence, keep drafts, and stop after revocation", async ({ page, browser }) => {
  await page.goto("/login");
  await login(page);
  await expect(page.getByRole("button", { name: "Account: Workspace Owner" })).toBeVisible();
  const { workspace, project } = await starter(page);
  const members = await (await page.request.get(`/api/v2/workspaces/${workspace}/members`)).json() as { items: { userId: string; email: string }[] };
  const member = members.items.find((item) => item.email === memberEmail);
  if (!member) throw new Error("member fixture missing");
  const grant = await page.request.post(`/api/v2/workspaces/${workspace}/projects/${project}/grants`, {
    headers: { Origin: base, "If-Match": await etag(page, `/workspaces/${workspace}/projects/${project}`) }, data: { userId: member.userId, role: "contributor" },
  });
  expect(grant.status()).toBe(201);
  const grantId = (await grant.json() as { id: string }).id;

  const other = await browser.newPage({ baseURL: base });
  try {
    await other.goto("/login");
    await login(other, memberEmail, memberPassword);
    await expect(other.getByRole("button", { name: "Account: Plain Member" })).toBeVisible();
    await other.goto(`/?workspace=${workspace}&project=${project}&tab=issues&mode=backlog`);
    await page.goto(`/?workspace=${workspace}&project=${project}&tab=issues`);
    await expect(other.getByText("Live", { exact: true })).toBeVisible();
    await expect(page.getByText("Live", { exact: true })).toBeVisible();

    // A change in one browser appears in the other without a reload.
    await quickAdd(page, "Realtime card");
    const row = other.getByRole("listitem", { name: /Realtime card/u });
    await expect(row).toBeVisible();
    const key = (await row.locator("code").innerText()).trim();

    // Both open the issue and see each other.
    await row.getByRole("link").click();
    await page.getByRole("listitem", { name: /Realtime card/u }).getByRole("link").click();
    await expect(page.getByText("Also viewing: Plain Member")).toBeVisible();
    await expect(other.getByText("Also viewing: Workspace Owner")).toBeVisible();

    // A remote save does not overwrite an unsaved local edit.
    const mine = other.getByRole("region", { name: new RegExp(key, "u") });
    const theirs = page.getByRole("region", { name: new RegExp(key, "u") });
    await mine.getByLabel("Title").fill("Realtime card from member");
    await theirs.getByRole("button", { name: /^Priority / }).click();
    await page.getByRole("dialog", { name: "Priority" }).getByRole("option", { name: "Urgent" }).click();
    await theirs.getByLabel("Title").fill("Realtime card from owner");
    await theirs.getByLabel("Title").press("Enter");
    await expect(mine.getByText("This issue changed while you were editing, in another tab or by someone else.")).toBeVisible();
    await expect(mine.getByLabel("Title")).toHaveValue("Realtime card from member");
    await expect(mine.getByRole("button", { name: "Priority Urgent" })).toBeVisible();
    await mine.getByLabel("Title").press("Enter");
    await expect(mine.getByRole("alert")).toContainText("This issue changed since you started editing");
    await mine.getByRole("button", { name: "Save my edits over the newer version" }).click();
    await expect(page.getByRole("heading", { name: `${key} Realtime card from member` })).toBeAttached();
    await expect(theirs.getByRole("button", { name: "Priority Urgent" })).toBeVisible();

    // Losing project access clears the other browser's cached issues.
    const revoke = await page.request.delete(`/api/v2/workspaces/${workspace}/projects/${project}/grants/${grantId}`, {
      headers: { Origin: base, "If-Match": await etag(page, `/workspaces/${workspace}/projects/${project}`) },
    });
    expect(revoke.status()).toBe(204);
    await expect(other.getByText("Realtime card from member")).toHaveCount(0);
    await expect(other.getByRole("button", { name: "Pages of Starter", exact: true })).toHaveCount(0);

    // Removal from the workspace ends the stream and clears the workspace.
    const workspaceTag = await etag(page, `/workspaces/${workspace}`);
    const removed = await page.request.delete(`/api/v2/workspaces/${workspace}/members/${member.userId}`, { headers: { Origin: base, "If-Match": workspaceTag } });
    expect(removed.status()).toBe(204);
    await expect(other.getByRole("alert")).toContainText("Your access to this workspace changed");
  } finally { await other.close(); }
});
