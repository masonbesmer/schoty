import { expect, test, type Browser, type Page } from "@playwright/test";
import { base, choose, login, searchSelect } from "./helpers.ts";

// Setup, account and administration proposals from the 2026-12-14 QA run (batch P2): reset links and invitations on
// /admin, the authenticator QR code, signing out other sessions, grant roles in place, who deleted a workspace and typing
// its name before a purge.
test.describe.configure({ mode: "serial", timeout: 120_000 });

const run = Date.now().toString(36).slice(-6);
const memberPassword = "prop p2 member fixture password only";

async function call<T>(page: Page, method: "GET" | "POST" | "DELETE", path: string, body?: object, headers: Record<string, string> = {}, status = 200): Promise<T> {
  const response = await page.request.fetch(`/api/v4${path}`, { method, headers: { Origin: base, ...headers }, ...(body && { data: body }) });
  expect(response.status(), `${method} ${path}: ${await response.text()}`).toBe(status);
  return (status === 204 ? undefined : await response.json()) as T;
}

async function setup(page: Page) {
  await page.goto("/login");
  await login(page);
  await expect(page.getByRole("button", { name: "Account: Workspace Owner" })).toBeVisible();
  const workspaces = (await call<{ items: { id: string; slug: string }[] }>(page, "GET", "/workspaces")).items;
  return workspaces.find((item) => item.slug === "workspace")?.id ?? workspaces[0]?.id ?? "";
}

/** A new workspace member, signed in on its own page. */
async function member(browser: Browser, owner: Page, workspace: string, name: string) {
  const email = `${name.toLowerCase().replace(/\s+/gu, "-")}-${run}@example.test`;
  const invited = await call<{ token: string }>(owner, "POST", `/workspaces/${workspace}/invites`, { email, role: "member" }, {}, 201);
  const page = await browser.newPage({ baseURL: base });
  await call(page, "POST", `/workspaces/${workspace}/invites/redeem`, { token: invited.token, displayName: `${name} ${run}`, password: memberPassword }, {}, 201);
  const me = await call<{ id: string }>(page, "GET", "/me");
  return { page, id: me.id, name: `${name} ${run}`, email };
}

test("A01-9, A03-7: /admin issues a reset link and an instance invitation, each token shown once and apart from the link", async ({ page, browser }) => {
  const workspace = await setup(page);
  const person = await member(browser, page, workspace, "Reset Person");
  await person.page.close();
  await page.goto("/admin");
  await page.getByRole("row", { name: new RegExp(person.name, "u") }).getByRole("button", { name: "Manage" }).click();
  const manage = page.getByLabel(`Manage ${person.name}`);
  // Issuing a link changes nothing until it is used, so it is not asked about (Laws of UX: Flow).
  await manage.getByRole("button", { name: "Issue reset link" }).click();
  const link = (await manage.locator("code.command").innerText()).trim();
  const token = (await manage.locator("code.one-time").innerText()).trim();
  expect(link).toBe(`${base}/reset`);
  expect(link).not.toContain(token);
  await manage.getByRole("button", { name: "Done" }).click();
  await expect(manage.locator("code.one-time")).toHaveCount(0);

  const invitations = page.locator("section[aria-labelledby=instance-invites-title]");
  const email = `instance-${run}@example.test`;
  await invitations.getByLabel("Email").fill(email);
  await invitations.getByRole("button", { name: "Invite" }).click();
  const inviteLink = (await invitations.locator("code.command").innerText()).trim();
  expect(inviteLink).toBe(`${base}/invite`);
  expect(inviteLink).not.toContain((await invitations.locator("code.one-time").innerText()).trim());
  await invitations.getByRole("button", { name: "Done" }).click();
  await invitations.getByRole("button", { name: `Revoke ${email}` }).click();
  await page.getByRole("dialog", { name: `Revoke the invitation for ${email}?` }).getByRole("button", { name: "Revoke" }).click();
  await expect(invitations.getByRole("button", { name: `Revoke ${email}` })).toHaveCount(0);
});

test("A02-4, A01-8: the authenticator setup shows a QR code; one request signs out every other session", async ({ page, browser }) => {
  const workspace = await setup(page);
  const person = await member(browser, page, workspace, "Session Person");
  const other = await browser.newPage({ baseURL: base });
  const third = await browser.newPage({ baseURL: base });
  try {
    // The button shows with more than one other session; a single one has its own Revoke session.
    for (const extra of [other, third]) {
      await extra.goto("/login");
      await login(extra, person.email, memberPassword);
      await expect(extra.getByRole("button", { name: `Account: ${person.name}` })).toBeVisible();
    }

    await person.page.goto("/account");
    await person.page.getByRole("button", { name: "Set up authenticator" }).click();
    const qr = person.page.getByRole("img", { name: "QR code for your authenticator app" });
    await expect(qr).toBeVisible();
    expect((await qr.boundingBox())?.width ?? 0).toBeGreaterThan(100);
    await person.page.getByRole("button", { name: "Cancel enrollment" }).click();

    await person.page.getByRole("button", { name: "Sign out all other sessions" }).click();
    await expect(person.page.getByRole("status").filter({ hasText: /Signed out of \d+ other sessions?\./u })).toBeVisible();
    expect((await other.request.get("/api/v4/me")).status()).toBe(401);
    expect((await third.request.get("/api/v4/me")).status()).toBe(401);
    expect((await person.page.request.get("/api/v4/me")).status()).toBe(200);
  } finally {
    // A failed close must not hide the error of the journey itself.
    await other.close().catch(() => undefined);
    await third.close().catch(() => undefined);
    await person.page.close().catch(() => undefined);
  }
});

test("A03-10: a grant's role changes in place from the project's access grants", async ({ page, browser }) => {
  const workspace = await setup(page);
  const person = await member(browser, page, workspace, "Grant Person");
  await person.page.close();
  const project = await call<{ id: string; name: string }>(page, "POST", `/workspaces/${workspace}/projects`,
    { slug: `grants-${run}`, key: `G${run.toUpperCase()}`, name: `Grants ${run}`, visibility: "private" }, {}, 201);
  await page.goto(`/?workspace=${workspace}&settings=projects&item=${project.id}`);
  const grants = page.locator("section[aria-labelledby=grants-title]");
  await choose(grants, "Grant access to", person.name);
  // The project roles stand side by side (Laws of UX: choice overload); each card is a radio.
  await grants.locator("input[type=radio][name=role][value=viewer]").check();
  await grants.getByRole("button", { name: "Grant" }).click();
  const role = searchSelect(grants, `Project role for ${person.name}`);
  await expect(role).toHaveAttribute("data-value", "viewer");
  await choose(grants, `Project role for ${person.name}`, "Contributor");
  await expect(role).toHaveAttribute("data-value", "contributor");
  // Another person's lower role can be set back, so it changes at once and the toast offers Undo (Laws of UX: Tesler's law).
  const toast = page.locator("#toast");
  await choose(grants, `Project role for ${person.name}`, "Viewer");
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect(toast).toContainText(`${person.name} is now a Viewer on Grants ${run}.`);
  await expect(role).toHaveAttribute("data-value", "viewer");
  await toast.getByRole("button", { name: "Undo" }).click();
  await expect(role).toHaveAttribute("data-value", "contributor");
  await expect(toast).toContainText(`${person.name} is now a Contributor on Grants ${run}.`);
  await choose(grants, `Project role for ${person.name}`, "Viewer");
  await expect(role).toHaveAttribute("data-value", "viewer");
  const listed = await call<{ items: { userId: string; role: string }[] }>(page, "GET", `/workspaces/${workspace}/projects/${project.id}/grants`);
  expect(listed.items.filter((item) => item.userId === person.id).map((item) => item.role)).toEqual(["viewer"]);
});

test("A03-13: /admin says who deleted a workspace and asks for its name before purging it", async ({ page }) => {
  await setup(page);
  const name = `Purge ${run}`;
  const created = await call<{ id: string }>(page, "POST", "/workspaces", { slug: `purge-${run}`, name }, {}, 201);
  await call(page, "DELETE", `/workspaces/${created.id}`, undefined, {}, 204);
  await page.goto("/admin");
  const row = page.getByRole("row").filter({ hasText: `purge-${run}` });
  await expect(row).toContainText("Deleted");
  await expect(row).toContainText("by Workspace Owner");
  await row.getByRole("button", { name: "Delete permanently" }).click();
  const dialog = page.getByRole("dialog", { name: "Permanently delete this workspace?" });
  const confirm = dialog.getByRole("button", { name: "Delete permanently" });
  await expect(confirm).toBeDisabled();
  await dialog.getByLabel(`Type ${name} to confirm`).fill(name.toLowerCase());
  await expect(confirm).toBeDisabled();
  await dialog.getByLabel(`Type ${name} to confirm`).fill(name);
  await confirm.click();
  await expect(row).toHaveCount(0);
});
