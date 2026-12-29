import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Browser, type Page } from "@playwright/test";
import { base, confirmIfAsked, login } from "./helpers.ts";

// Pre-release QA of f275947, fix agent admin (ADR 0180): the account page, invitations and leaving, the audit log, people and
// workspaces of the instance, plugin refusals and notification settings.
test.describe.configure({ mode: "serial", timeout: 180_000 });

const run = Date.now().toString(36).slice(-6);
const password = "qa5 admin fixture password";

async function call<T>(page: Page, method: "GET" | "POST" | "PATCH" | "DELETE", path: string, body?: object, status = 200): Promise<T> {
  const response = await page.request.fetch(`/api/v4${path}`, { method, headers: { Origin: base }, ...(body && { data: body }) });
  expect(response.status(), `${method} ${path}: ${await response.text()}`).toBe(status);
  return (status === 204 ? undefined : await response.json()) as T;
}

let owner: Page;
let workspace = "";
const name = `Staff ${run}`;

/** Somebody with an account and a session in a browser of their own; a member of the workspace when a role is given. */
async function person(browser: Browser, label: string, role?: string) {
  const email = `${label}-${run}@example.test`, displayName = `${label} ${run}`;
  const page = await (await browser.newContext({ baseURL: base, viewport: { width: 1280, height: 900 } })).newPage();
  if (role) {
    const { token } = await call<{ token: string }>(owner, "POST", `/workspaces/${workspace}/invites`, { email, role }, 201);
    await call(page, "POST", `/workspaces/${workspace}/invites/redeem`, { token, displayName, password }, 201);
  } else {
    const { token } = await call<{ token: string }>(owner, "POST", "/admin/invites", { email }, 201);
    await call(page, "POST", "/invites/redeem", { token, displayName, password }, 201);
  }
  const { id } = await call<{ id: string }>(page, "GET", "/me");
  return { page, id, email, name: displayName };
}

test.beforeAll(async ({ browser }) => {
  owner = await (await browser.newContext({ baseURL: base, viewport: { width: 1280, height: 900 } })).newPage();
  await owner.goto("/login");
  await login(owner);
  await expect(owner.getByRole("button", { name: /^Account: / }).first()).toBeAttached();
  workspace = (await call<{ id: string }>(owner, "POST", "/workspaces", { slug: `staff-${run}`, name }, 201)).id;
});
test.afterAll(async () => {
  await call(owner, "DELETE", `/workspaces/${workspace}`, undefined, 204).catch(() => undefined);
  await owner.context().close();
});

test("P01-002, P01-007, P01-010, P01-011, P01-021: a new password is measured, shown on request and not left on the page", async ({ browser }) => {
  const who = await person(browser, "pass");
  const other = await browser.newPage({ baseURL: base });
  await call(other, "POST", "/auth/login", { email: who.email, password });
  await who.page.goto("/account");
  await expect(who.page.getByText("You are in no workspace yet.")).toBeVisible();
  const form = who.page.locator("section", { has: who.page.getByRole("heading", { name: "Password", exact: true }) });
  const sessions = who.page.getByRole("region", { name: "Sessions" }).getByRole("listitem");
  await expect(sessions).toHaveCount(2);
  const [current, next, again] = [form.getByLabel("Current password"), form.getByLabel("New password", { exact: true }), form.getByLabel("Confirm new password")];
  await current.fill(password);
  for (const [value, reason] of [["🔑".repeat(6), "Use at least 12 characters. This has 6."], ["a".repeat(300), "Use at most 256 characters. This has 300."]] as const) {
    await next.fill(value);
    await again.fill(value);
    await form.getByRole("button", { name: "Change password" }).click();
    await expect(form.getByRole("alert")).toHaveText(reason);
    await expect(next).toBeFocused();
    await expect(next).toHaveValue(value);
  }
  await next.fill(`${password} 2`);
  await again.fill(`${password} 2`);
  await form.getByRole("button", { name: "Show password" }).nth(1).click();
  await expect(next).toHaveAttribute("type", "text");
  await form.getByRole("button", { name: "Change password" }).click();
  await expect(form.getByText("Password changed.")).toBeVisible();
  for (const field of [current, next, again]) await expect(field).toHaveValue("");
  await expect(sessions).toHaveCount(1);
  await who.page.getByRole("button", { name: "Sign out", exact: true }).click();
  await expect(who.page).toHaveURL(/\/login$/u);
  await other.close();
  await who.page.context().close();
});

test("P01-018: one dialog asks for the password when a change needs it", async ({ browser }) => {
  const who = await person(browser, "confirm");
  await who.page.goto("/account");
  await expect(who.page.getByRole("button", { name: "Set up authenticator" })).toBeVisible();
  // Only changing the password itself has password fields.
  await expect(who.page.locator("input[type=password]")).toHaveCount(3);
  let refused = false;
  await who.page.route("**/api/v4/me/totp", async (route) => {
    if (route.request().method() !== "POST" || refused) { await route.continue(); return; }
    refused = true;
    await route.fulfill({ status: 403, contentType: "application/problem+json", body: JSON.stringify({ status: 403, code: "recent_auth_required", title: "Confirm your password." }) });
  });
  await who.page.getByRole("button", { name: "Set up authenticator" }).click();
  await confirmIfAsked(who.page, who.page.getByLabel("Verify authenticator code"), password);
  expect(refused).toBe(true);
  await expect(who.page.getByLabel("Verify authenticator code")).toBeFocused();
  await expect(who.page.getByText("Authenticator is off")).toHaveCount(0);
  await who.page.context().close();
});

test("P20-006, P20-008, P20-010, P01-016: an invitation link asks for the token only; new tokens, the wrong account and a demotion", async ({ browser }) => {
  const admin = await person(browser, "admin", "admin");
  const guest = await person(browser, "wrong");
  await admin.page.goto(`/?workspace=${workspace}&settings=members`);
  await admin.page.getByLabel("Email").fill(`new-${run}@example.test`);
  await admin.page.getByRole("button", { name: "Invite" }).click();
  const token = admin.page.locator("code.one-time");
  await expect(token).toBeVisible();
  const first = await token.innerText();
  const row = admin.page.getByRole("row", { name: new RegExp(`^new-${run}`, "u") });
  await expect(row).toContainText("by you");
  await row.getByRole("button", { name: "New token" }).click();
  await admin.page.getByRole("dialog").getByRole("button", { name: "Make new token" }).click();
  await expect(token).not.toHaveText(first);
  const second = await token.innerText();

  await guest.page.goto(`/invite?workspace=${workspace}`);
  await expect(guest.page.getByLabel("Invitation token")).toBeFocused();
  await expect(guest.page.getByLabel(/^Workspace/u)).toHaveCount(0);
  await guest.page.getByLabel("Invitation token").fill(first);
  await guest.page.getByRole("button", { name: "Accept invitation" }).click();
  await expect(guest.page.getByRole("alert")).toContainText("invalid, already used, or expired");
  await guest.page.getByLabel("Invitation token").fill(second);
  await guest.page.getByRole("button", { name: "Accept invitation" }).click();
  await expect(guest.page.getByRole("alert")).toContainText("for a different email address");

  // The owner reads what a demotion does to the invitation before it happens.
  await owner.goto(`/?workspace=${workspace}&settings=members`);
  // The role is picked from a list that commits on Enter or a click, never on an arrow key (BUG-10).
  await owner.getByRole("combobox", { name: `Role for ${admin.name}` }).click();
  await owner.getByRole("listbox").getByRole("option", { name: "Member", exact: true }).click();
  const sure = owner.getByRole("dialog", { name: `Make ${admin.name} Member?` });
  await expect(sure).toContainText("1 open invitation they sent will be revoked.");
  await sure.getByRole("button", { name: "Make Member" }).click();
  await expect(owner.getByRole("row", { name: new RegExp(`^new-${run}`, "u") })).toHaveCount(0);
  for (const who of [admin, guest]) await who.page.context().close();
});

test("P20-012: everybody can leave; the only owner is told why not", async ({ browser }) => {
  const member = await person(browser, "leaver", "member");
  await member.page.goto("/account");
  const mine = member.page.getByRole("region", { name: "Your workspaces" });
  await mine.getByRole("button", { name: `Leave ${name}` }).click();
  await member.page.getByRole("dialog", { name: `Leave ${name}?` }).getByRole("button", { name: "Leave workspace" }).click();
  await expect(mine.getByRole("status")).toHaveText(`You left ${name}.`);
  await call(member.page, "GET", `/workspaces/${workspace}`, undefined, 404);

  await owner.goto(`/?workspace=${workspace}&settings=members`);
  await owner.getByRole("button", { name: "Leave workspace" }).click();
  await owner.getByRole("dialog", { name: `Leave ${name}?` }).getByRole("button", { name: "Leave workspace" }).click();
  await expect(owner.getByRole("alert")).toContainText("You are the only active owner");
  await member.page.context().close();
});

test("P20-007, P20-011, P20-018: the workspace is renamed, and the audit log says who and what", async () => {
  await owner.goto(`/?workspace=${workspace}&settings=workspace`);
  await owner.getByRole("region", { name: "Workspace", exact: true }).getByLabel("Name").fill(`${name} renamed`);
  await owner.getByRole("button", { name: "Save workspace settings" }).click();
  await expect(owner.getByText("Saved.", { exact: true }).first()).toBeVisible();
  await call(owner, "PATCH", `/workspaces/${workspace}`, { name }, 428);

  await owner.goto(`/?workspace=${workspace}&settings=audit`);
  const rows = owner.locator(".audit tbody tr");
  await expect(rows.first()).toContainText(`name: ${name} → ${name} renamed`);
  await expect(rows.filter({ hasText: "workspace.member_added" }).filter({ hasText: `admin ${run}` })).toContainText("role: admin");
  // Somebody who left is not named, but can be told apart and filtered by (ADR 0054).
  await expect(rows.filter({ hasText: "workspace.member_removed" }).first()).toContainText("Former member");
  await expect(rows.getByRole("button", { name: /^Only this actor/u })).toHaveCount(1);
  await owner.setViewportSize({ width: 390, height: 844 });
  await expect(owner.getByLabel("Action starts with")).toBeHidden();
  await owner.getByRole("button", { name: "Filters", exact: true }).click();
  await owner.getByLabel("Action starts with").fill("workspace.invite_revoked");
  await owner.getByRole("button", { name: "Apply filters" }).click();
  await expect(rows).toHaveCount(2);
  await expect(rows.filter({ hasText: "issuer_role_changed" })).toHaveCount(1);
  await owner.getByRole("button", { name: "Clear filters" }).click();
  await expect(owner.getByRole("button", { name: "Filters", exact: true })).toBeFocused();
  await expect(rows.filter({ hasText: "workspace.created" })).toHaveCount(1);
  await owner.setViewportSize({ width: 1280, height: 900 });
});

test("P21-004, P21-006, P21-008, P21-013: finding and managing a person", async ({ browser }) => {
  const who = await person(browser, "managed");
  await owner.goto("/admin");
  await owner.getByLabel("Name or email").fill(who.email.toUpperCase());
  await expect(owner.locator("table.people tbody tr")).toHaveCount(1);
  await owner.getByRole("button", { name: `Manage ${who.name}` }).click();
  const panel = owner.getByRole("group", { name: `Manage ${who.name}` });
  await expect(panel.getByRole("heading", { name: who.name })).toBeFocused();
  await panel.getByLabel("Status").selectOption("disabled");
  await panel.getByRole("button", { name: "Save" }).click();
  const sure = owner.getByRole("dialog", { name: `Disable ${who.name}?` });
  await expect(sure.getByRole("button", { name: "Cancel" })).toBeFocused();
  await sure.getByRole("button", { name: "Disable" }).click();
  await expect(panel.getByText("Saved.")).toBeVisible();

  await panel.getByRole("button", { name: "Issue reset link" }).click();
  await owner.getByRole("dialog", { name: `Enable ${who.name} and issue a reset link?` }).getByRole("button", { name: "Enable and issue link" }).click();
  const token = await panel.locator("code.one-time").innerText();
  await expect(owner.locator("table.people tbody tr").first()).toContainText("Active");
  await panel.getByRole("button", { name: "Done" }).click();
  await expect(panel.getByRole("heading", { name: who.name })).toBeFocused();
  const fresh = await browser.newPage({ baseURL: base });
  await fresh.goto("/reset");
  await fresh.getByLabel("Recovery token").fill(token);
  await fresh.getByLabel("New password").fill(`${password} 3`);
  await fresh.getByRole("button", { name: "Reset password" }).click();
  await login(fresh, who.email, `${password} 3`);
  await expect(fresh.getByRole("button", { name: `Account: ${who.name}` })).toBeVisible();
  await fresh.close();

  // One's own account is managed on the account page.
  await owner.getByLabel("Name or email").fill("owner@example.test");
  await owner.getByRole("row").filter({ hasText: "(you)" }).getByRole("button", { name: /^Manage/u }).click();
  await expect(owner.getByRole("link", { name: "your account page" })).toBeVisible();
  await expect(owner.getByRole("button", { name: "Sign out everywhere" })).toHaveCount(0);
  await who.page.context().close();
});

test("a change to a person leaves alone what another administrator changed meanwhile", async ({ browser }) => {
  const who = await person(browser, "stale");
  await owner.goto("/admin");
  await owner.getByLabel("Name or email").fill(who.email);
  await owner.getByRole("button", { name: `Manage ${who.name}` }).click();
  const panel = owner.getByRole("group", { name: `Manage ${who.name}` });
  await panel.getByRole("button", { name: "Save" }).click();
  await expect(panel.getByText("Nothing to save")).toBeVisible();

  await call(owner, "PATCH", `/admin/users/${who.id}`, { status: "disabled" }, 204);
  await expect(panel.getByLabel("Status")).toHaveValue("active");
  await panel.getByLabel("Display name").fill(`${who.name} B`);
  await panel.getByRole("button", { name: "Save" }).click();
  await expect(owner.getByRole("group", { name: `Manage ${who.name} B` }).getByText("Saved.")).toBeVisible();
  await expect(owner.locator("table.people tbody tr").first()).toContainText("Disabled");
  await expect(owner.getByRole("group", { name: `Manage ${who.name} B` }).getByLabel("Status")).toHaveValue("disabled");
  const { items } = await call<{ items: { action: string; details: object }[] }>(owner, "GET", "/admin/audit-events?limit=5");
  expect(items.filter((item) => item.action === "admin.user_updated")[0]?.details).not.toHaveProperty("status");
  await who.page.context().close();
});

test("P21-014, P21-017: deleting, restoring and permanently deleting a workspace say so and keep focus", async () => {
  const doomed = `Doomed ${run}`;
  await call(owner, "POST", "/workspaces", { slug: `doomed-${run}`, name: doomed }, 201);
  await owner.goto("/admin");
  const region = owner.getByRole("region", { name: "Workspaces", exact: true });
  const row = region.getByRole("row").filter({ hasText: `doomed-${run}` });
  const heading = region.getByRole("heading", { name: "Workspaces" });
  // Restorable, so deleting happens at once and offers Undo instead of asking (Laws of UX: Tesler's law, Flow).
  await row.getByRole("button", { name: `Delete ${doomed}` }).click();
  await expect(owner.getByRole("dialog")).toHaveCount(0);
  await expect(region.getByRole("status")).toContainText(`${doomed} is deleted.`);
  await expect(heading).toBeFocused();
  await owner.locator("#toast").getByRole("button", { name: "Undo" }).click();
  await expect(region.getByRole("status")).toContainText(`${doomed} is restored.`);
  await row.getByRole("button", { name: `Delete ${doomed}` }).click();
  await row.getByRole("button", { name: `Restore ${doomed}` }).click();
  await expect(region.getByRole("status")).toContainText(`${doomed} is restored.`);
  await row.getByRole("button", { name: `Delete ${doomed}` }).click();
  await row.getByRole("button", { name: `Delete permanently ${doomed}` }).click();
  await owner.getByRole("dialog").getByRole("textbox").fill(doomed);
  await owner.getByRole("dialog").getByRole("button", { name: "Delete permanently" }).click();
  await expect(row).toHaveCount(0);
  await expect(heading).toBeFocused();
  // Its record in the instance log still names it (P21-002).
  const { items } = await call<{ items: { details: { name?: string } }[] }>(owner, "GET", "/admin/audit-events?action=workspace.purged&limit=5");
  expect(items.map((item) => item.details.name)).toContain(doomed);
});

test("P22-003, P22-005: a plugin manifest is refused in words, and an endpoint without an address is pointed out", async () => {
  await owner.goto(`/?workspace=${workspace}&settings=plugins`);
  const manifest = { manifestVersion: 1, id: "test.schoty.words", name: "Words", publisher: "Schoty tests", version: "1.0.0", description: "", apiVersion: 4,
    endpoint: "https://plugin.invalid/hook", scopes: ["issues:read"], events: [], configSchema: { type: "object", properties: {} }, links: [] };
  const review = async (changed: object) => {
    await owner.getByLabel("Plugin manifest (JSON)").fill(JSON.stringify({ ...manifest, ...changed }));
    await owner.getByRole("button", { name: "Review plugin" }).click();
  };
  await review({ id: "bad" });
  await expect(owner.getByRole("alert")).toContainText("Plugin id: must be a reverse domain name");
  await review({ homepage: "x" });
  await expect(owner.getByRole("alert")).toContainText("“homepage”: is not something a manifest can have");
  await review({});
  await expect(owner.getByText("Deliveries would fail.")).toBeVisible();
  await owner.getByRole("button", { name: "Cancel" }).click();
});

test("P22-008: a notification setting changes at once, keeps focus and is announced when saved", async () => {
  await owner.goto(`/?workspace=${workspace}&settings=notifications`);
  const box = owner.getByLabel("Comments by email");
  const next = owner.getByLabel("Comments in Schoty");
  const before = await box.isChecked();
  await owner.route("**/notification-preferences", async (route) => {
    if (route.request().method() === "PUT") await new Promise((done) => { setTimeout(done, 800); });
    await route.continue();
  });
  await box.focus();
  await owner.keyboard.press("Space");
  // Long before the held answer; the cache tells the page a task later, so a read in the same moment could miss it.
  await expect(box).toBeChecked({ checked: !before, timeout: 700 });
  await expect(box).toBeFocused();
  await expect(next).toBeEnabled();
  await expect(owner.locator("#announcer")).toHaveText("Saved.");
  await owner.unroute("**/notification-preferences");
  // A refusal puts the box back and says why.
  await owner.route("**/notification-preferences", (route) => route.request().method() === "PUT"
    ? route.fulfill({ status: 500, contentType: "application/problem+json", body: JSON.stringify({ status: 500, code: "internal", title: "Internal error." }) }) : route.continue());
  await box.click();
  await expect(owner.getByRole("alert")).toContainText("Internal error.");
  await expect(box).toBeChecked({ checked: !before });
  await owner.unroute("**/notification-preferences");
  await box.click();
  await expect.poll(async () => (await call<{ items: { kind: string; email: boolean }[] }>(owner, "GET", `/workspaces/${workspace}/notification-preferences`)).items.find((item) => item.kind === "commented")?.email).toBe(before);
});

test("the pages changed here pass axe and fit a phone, light and dark", async ({ browser }) => {
  const quiet = await (await browser.newContext({ baseURL: base, viewport: { width: 390, height: 844 } })).newPage();
  const consoleErrors: string[] = [];
  quiet.on("console", (entry) => { if (entry.type() === "error") consoleErrors.push(entry.text()); });
  const check = async (page: Page, path: string, ready: string) => {
    await page.goto(path);
    await expect(page.locator(ready).first()).toBeVisible();
    for (const colorScheme of ["light", "dark"] as const) {
      await page.emulateMedia({ colorScheme });
      const { violations } = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21aa", "wcag22aa"]).analyze();
      expect(violations.map((item) => `${path} ${colorScheme} ${item.id}: ${item.nodes[0]?.html ?? ""}`)).toEqual([]);
    }
    expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth), path).toBeLessThanOrEqual(0);
  };
  for (const path of ["/login", "/reset", "/invite", `/invite?workspace=${workspace}`]) await check(quiet, path, "form");
  // Being signed out is no error in the browser's console (P01-023).
  expect(consoleErrors).toEqual([]);
  await quiet.context().close();
  await owner.setViewportSize({ width: 390, height: 844 });
  await check(owner, "/admin", "table.people");
  await check(owner, "/account", "text=Accent color");
  for (const [section, ready] of [["members", "table.members"], ["audit", ".audit tbody tr"], ["workspace", "text=Save workspace settings"], ["notifications", "table.levels, text=No projects"], ["github", "text=Create connection"]] as const) {
    await check(owner, `/?workspace=${workspace}&settings=${section}`, section === "notifications" ? "#channels-title" : ready);
  }
});
