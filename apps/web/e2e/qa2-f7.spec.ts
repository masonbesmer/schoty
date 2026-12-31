import { createHmac } from "node:crypto";
import { expect, test, type Browser, type Page } from "@playwright/test";
import { base, login, ownerPassword } from "./helpers.ts";

// QA run 2026-12-15, batch F7 (account, sessions, sign-in, administration): focus in two-step setup (A15-14), the method
// of a session and half-finished sign-ins (A02-9, ADR 0120), sessions ending when a factor is turned on (A02-11), blank
// passwords (A01-10) and the change-password field name (A01-12), one open instance invitation per address (A03-16), the
// article in the demotion dialog (A03-17). Runs before totp.spec.ts: the owner is left without a second factor.
test.describe.configure({ mode: "serial", timeout: 120_000 });

const run = Date.now().toString(36).slice(-6);
const memberPassword = "qa2 f7 member fixture password only";

function totp(secret: string, offset = 0) {
  const bytes: number[] = [];
  let bits = 0, value = 0;
  for (const char of secret.replace(/=+$/u, "")) {
    value = (value << 5) | "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567".indexOf(char);
    bits += 5;
    if (bits >= 8) { bits -= 8; bytes.push((value >> bits) & 255); }
  }
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(Math.floor(Date.now() / 30_000) + offset));
  const mac = createHmac("sha1", Buffer.from(bytes)).update(counter).digest();
  return String((mac.readUInt32BE((mac[19] ?? 0) & 15) & 0x7fffffff) % 1_000_000).padStart(6, "0");
}

async function call<T>(page: Page, method: "GET" | "POST" | "PUT" | "PATCH", path: string, body?: object, status = 200): Promise<T> {
  const response = await page.request.fetch(`/api/v4${path}`, { method, headers: { Origin: base }, ...(body && { data: body }) });
  expect(response.status(), `${method} ${path}: ${await response.text()}`).toBe(status);
  return (status === 204 ? undefined : await response.json()) as T;
}

/**
 * A password sign-in through the API. Sign-ins are limited to 20 a minute per address and the suite signs in from one
 * address, so a refused attempt waits the limit out, as login() in helpers.ts does.
 */
async function signInByAPI<T>(page: Page, email: string, password: string): Promise<T> {
  for (let attempt = 0; attempt < 4; attempt += 1) {
    const response = await page.request.post("/api/v4/auth/login", { headers: { Origin: base }, data: { email, password } });
    if (response.status() !== 429) {
      expect(response.status(), `POST /auth/login: ${await response.text()}`).toBe(200);
      return await response.json() as T;
    }
    await page.waitForTimeout(20_000);
  }
  throw new Error("POST /auth/login: still rate limited");
}

async function signInOwner(page: Page) {
  await page.goto("/login");
  await login(page);
  await expect(page.getByRole("button", { name: "Account: Workspace Owner" })).toBeVisible();
}

/** A new instance account made through an instance invitation, signed in on its own page. */
async function invitedAccount(browser: Browser, owner: Page, name: string) {
  const email = `${name}-${run}@example.test`;
  await call(owner, "POST", "/auth/reauthenticate", { password: ownerPassword }, 204);
  const invited = await call<{ token: string }>(owner, "POST", "/admin/invites", { email }, 201);
  const page = await browser.newPage({ baseURL: base });
  await call(page, "POST", "/invites/redeem", { token: invited.token, displayName: `Person ${name} ${run}`, password: memberPassword }, 201);
  return { page, email, token: invited.token };
}

test("A15-14: keyboard focus follows Set up authenticator and Cancel enrollment", async ({ page }) => {
  await signInOwner(page);
  await page.goto("/account");
  await page.getByRole("button", { name: "Set up authenticator" }).focus();
  await page.keyboard.press("Enter");
  await expect(page.getByLabel("Verify authenticator code")).toBeFocused();
  await page.getByRole("button", { name: "Cancel enrollment" }).focus();
  await page.keyboard.press("Enter");
  await expect(page.getByRole("button", { name: "Set up authenticator" })).toBeFocused();
});

test("A03-16, A01-10, A01-12: one open instance invitation per address; blank passwords refused with the right field", async ({ page, browser }) => {
  await signInOwner(page);
  await call(page, "POST", "/auth/reauthenticate", { password: ownerPassword }, 204);
  const email = `dup-${run}@example.test`;
  await call(page, "POST", "/admin/invites", { email }, 201);
  const again = await page.request.post("/api/v4/admin/invites", { headers: { Origin: base }, data: { email: email.toUpperCase() } });
  expect(again.status()).toBe(409);
  expect((await again.json() as { code: string }).code).toBe("invite_exists");

  const person = await invitedAccount(browser, page, "blank");
  try {
    // The invitation of an address that has an account is not offered as open.
    const open = await call<{ items: { email: string }[] }>(page, "GET", "/admin/invites");
    expect(open.items.map((item) => item.email)).not.toContain(person.email);
    expect(open.items.map((item) => item.email)).toContain(email);

    const change = await person.page.request.put("/api/v4/me/password", { headers: { Origin: base }, data: { currentPassword: memberPassword, newPassword: " ".repeat(14) } });
    expect(change.status()).toBe(422);
    const fields = (await change.json() as { fieldErrors: { field: string; code: string }[] }).fieldErrors;
    expect(fields).toEqual([expect.objectContaining({ field: "newPassword", code: "blank" })]);
    const short = await person.page.request.put("/api/v4/me/password", { headers: { Origin: base }, data: { currentPassword: memberPassword, newPassword: "short" } });
    expect(((await short.json()) as { fieldErrors: { field: string }[] }).fieldErrors[0]?.field).toBe("newPassword");
  } finally {
    await person.page.close().catch(() => undefined);
  }
});

test("A02-9, A02-11: sessions name how they signed in, half-finished sign-ins are not listed, turning on a factor ends the others", async ({ page, browser }) => {
  await signInOwner(page);
  const person = await invitedAccount(browser, page, "factor");
  const older = await browser.newPage({ baseURL: base });
  const second = await browser.newPage({ baseURL: base });
  const half = await browser.newPage({ baseURL: base });
  try {
    // The session made by the invitation is named; a second password session exists before the factor.
    await person.page.goto("/account");
    await expect(person.page.getByText(/Signed in .* with an invitation/u)).toBeVisible();
    await signInByAPI(older, person.email, memberPassword);

    await call(person.page, "POST", "/auth/reauthenticate", { password: memberPassword }, 204);
    const enrollment = await call<{ secret: string }>(person.page, "POST", "/me/totp", undefined, 201);
    const confirmed = await call<{ recoveryCodes: string[] }>(person.page, "POST", "/me/totp/confirm", { code: totp(enrollment.secret) });
    // Turning on the factor ended the other session; the acting one stays.
    expect((await older.request.get("/api/v4/me")).status()).toBe(401);
    expect((await person.page.request.get("/api/v4/me")).status()).toBe(200);

    // One session finishes with a recovery code, one stops at the code prompt.
    expect((await signInByAPI<{ mfaRequired?: boolean }>(second, person.email, memberPassword)).mfaRequired).toBe(true);
    await call(second, "POST", "/auth/recovery", { code: confirmed.recoveryCodes[0] });
    expect((await signInByAPI<{ mfaRequired?: boolean }>(half, person.email, memberPassword)).mfaRequired).toBe(true);

    await second.goto("/account");
    await expect(second.getByText(/Signed in .* with recovery code/u)).toBeVisible();
    await expect(second.locator("section", { hasText: "Sessions" }).locator("ul.records > li")).toHaveCount(2);
    const listed = await call<{ items: { authMethod: string; current: boolean }[] }>(second, "GET", "/me/sessions");
    expect(listed.items.map((item) => item.authMethod).sort()).toEqual(["invite", "recovery_code"]);
    expect(listed.items.filter((item) => item.current).map((item) => item.authMethod)).toEqual(["recovery_code"]);
  } finally {
    for (const extra of [older, second, half, person.page]) await extra.close().catch(() => undefined);
  }
});

test("A03-17: a demotion says \"an Admin\", and Undo sets the role back", async ({ page, browser }) => {
  await signInOwner(page);
  const workspaces = (await call<{ items: { id: string; slug: string }[] }>(page, "GET", "/workspaces")).items;
  const workspace = workspaces.find((item) => item.slug === "workspace")?.id ?? workspaces[0]?.id ?? "";
  const email = `article-${run}@example.test`;
  const invited = await call<{ token: string }>(page, "POST", `/workspaces/${workspace}/invites`, { email, role: "admin" }, 201);
  const person = await browser.newPage({ baseURL: base });
  try {
    await call(person, "POST", `/workspaces/${workspace}/invites/redeem`, { token: invited.token, displayName: `Article ${run}`, password: memberPassword }, 201);
    await page.goto(`/?workspace=${workspace}&settings=members`);
    await page.getByRole("combobox", { name: `Role for Article ${run}` }).click();
    await page.getByRole("listbox").getByRole("option", { name: "Member", exact: true }).click();
    // Nothing is lost that cannot be given back (no grants dropped, no invitations revoked): it happens at once, with Undo.
    const toast = page.locator("#toast");
    await expect(toast).toContainText(`Article ${run} is now a Member. They can no longer do what an Admin can.`);
    await toast.getByRole("button", { name: "Undo" }).click();
    await expect(toast).toContainText(`Article ${run} is an Admin again.`);
    await expect(page.getByRole("combobox", { name: `Role for Article ${run}` })).toHaveText(/Admin/u);
  } finally {
    await person.close().catch(() => undefined);
  }
});
