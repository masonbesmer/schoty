import { createHmac } from "node:crypto";
import { expect, test, type Browser, type Page } from "@playwright/test";
import { base, login, ownerPassword } from "./helpers.ts";

// QA run 3 of 2026-12-15, batch G4 (account, passwords, sessions, two-step verification, passkeys, sign-in): invisible
// and long passwords (A01-13, A02-16, A01-14), what Account says about sessions when a factor is turned on (A01-15,
// A02-12, A02-13), the sign-out count (A02-14), blank passkey names (A02-15), keyboard focus in two-step setup and at
// the sign-in code (A15-17, A15-18). The owner signs in with a password only, so this runs before totp.spec.ts; the
// accounts it changes are its own invited ones.
test.describe.configure({ mode: "serial", timeout: 180_000 });

const run = Date.now().toString(36).slice(-6);
const memberPassword = "qa3 g4 member fixture password only";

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
  const response = await page.request.fetch(`/api/v2${path}`, { method, headers: { Origin: base }, ...(body && { data: body }) });
  expect(response.status(), `${method} ${path}: ${await response.text()}`).toBe(status);
  return (status === 204 ? undefined : await response.json()) as T;
}

/** Confirms the password (recent authentication), waiting out the per-address limit the suite can reach. */
async function reauthenticate(page: Page, password: string) {
  for (let attempt = 0; attempt < 4; attempt += 1) {
    const response = await page.request.post("/api/v2/auth/reauthenticate", { headers: { Origin: base }, data: { password } });
    if (response.status() !== 429) {
      expect(response.status(), `POST /auth/reauthenticate: ${await response.text()}`).toBe(204);
      return;
    }
    await page.waitForTimeout(20_000);
  }
  throw new Error("POST /auth/reauthenticate: still rate limited");
}

/** A password sign-in through the API, waiting out the per-address limit of 20 a minute as login() does. */
async function signInByAPI<T>(page: Page, email: string, password: string): Promise<T> {
  for (let attempt = 0; attempt < 4; attempt += 1) {
    const response = await page.request.post("/api/v2/auth/login", { headers: { Origin: base }, data: { email, password } });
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
  await reauthenticate(owner, ownerPassword);
  const invited = await call<{ token: string }>(owner, "POST", "/admin/invites", { email }, 201);
  const page = await browser.newPage({ baseURL: base });
  const { id } = await call<{ id: string }>(page, "POST", "/invites/redeem", { token: invited.token, displayName: `G4 ${name} ${run}`, password: memberPassword }, 201);
  return { page, email, id };
}

const blankField = (body: unknown) => (body as { fieldErrors: { field: string; code: string }[] }).fieldErrors;

test("A01-13, A02-16, A01-14: invisible-only passwords are blank; the maximum counts characters", async ({ page, browser }) => {
  await signInOwner(page);
  const person = await invitedAccount(browser, page, "invisible");
  try {
    for (const invisible of ["​", "﻿", "᠎", "ㅤ", "⠀"]) {
      const change = await person.page.request.put("/api/v2/me/password", { headers: { Origin: base }, data: { currentPassword: memberPassword, newPassword: invisible.repeat(12) } });
      expect(change.status(), `U+${invisible.codePointAt(0)?.toString(16) ?? ""}`).toBe(422);
      expect(blankField(await change.json())).toEqual([expect.objectContaining({ field: "newPassword", code: "blank" })]);
      const set = await page.request.put(`/api/v2/admin/users/${person.id}/password`, { headers: { Origin: base }, data: { password: invisible.repeat(12) } });
      expect(set.status()).toBe(422);
    }
    // 200 Cyrillic letters are 400 bytes but 200 characters: allowed. 257 characters are not.
    const cyrillic = "щ".repeat(200);
    await call(person.page, "PUT", "/me/password", { currentPassword: memberPassword, newPassword: cyrillic }, 204);
    const tooLong = await person.page.request.put("/api/v2/me/password", { headers: { Origin: base }, data: { currentPassword: cyrillic, newPassword: "щ".repeat(257) } });
    expect(tooLong.status()).toBe(422);
    expect(blankField(await tooLong.json())).toEqual([expect.objectContaining({ field: "newPassword", code: "length" })]);
    await call(page, "PUT", `/admin/users/${person.id}/password`, { password: "😀".repeat(65) }, 204);
  } finally {
    await person.page.close().catch(() => undefined);
  }
});

test("A01-15, A02-12, A02-13, A02-15: Account warns before the first passkey and says the other sessions ended; a blank name is refused", async ({ page, browser }) => {
  await signInOwner(page);
  const person = await invitedAccount(browser, page, "passkey");
  const older = await browser.newPage({ baseURL: base });
  try {
    const devtools = await person.page.context().newCDPSession(person.page);
    await devtools.send("WebAuthn.enable");
    await devtools.send("WebAuthn.addVirtualAuthenticator", { options: {
      protocol: "ctap2", transport: "internal", hasResidentKey: true, hasUserVerification: true,
      isUserVerified: true, automaticPresenceSimulation: true,
    } });
    await signInByAPI(older, person.email, memberPassword);
    await person.page.goto("/account");
    const passkeyHint = person.page.getByText("Adding your first passkey signs you out of your other sessions.");
    const totpHint = person.page.getByText("Turning it on signs you out of your other sessions.");
    await expect(passkeyHint).toBeVisible();
    await expect(totpHint).toBeVisible();
    await person.page.getByLabel("Passkey name").fill(`Key ${run}`);
    await person.page.getByLabel("Password to add a passkey").fill(memberPassword);
    await person.page.getByRole("button", { name: "Add passkey" }).click();
    await expect(person.page.getByRole("status").filter({ hasText: "Passkey added. Any other sessions you had are signed out." })).toBeVisible();
    expect((await older.request.get("/api/v2/me")).status()).toBe(401);
    // With a passkey, the authenticator is not the first factor: turning it on ends nothing, so no warning.
    await expect(passkeyHint).toHaveCount(0);
    await expect(totpHint).toHaveCount(0);

    const keys = await call<{ items: { id: string; name: string }[] }>(person.page, "GET", "/me/passkeys");
    const key = keys.items[0]?.id ?? "";
    for (const name of ["   ", "\t\n ", "　　", "​"]) {
      await call(person.page, "PATCH", `/me/passkeys/${key}`, { name }, 422);
    }
    expect((await call<{ items: { name: string }[] }>(person.page, "GET", "/me/passkeys")).items[0]?.name).toBe(`Key ${run}`);
  } finally {
    for (const extra of [older, person.page]) await extra.close().catch(() => undefined);
  }
});

test("A15-17, A02-12: focus follows Verify and enable, I've saved my codes and Disable authenticator; Account says the sessions ended", async ({ page, browser }) => {
  await signInOwner(page);
  const person = await invitedAccount(browser, page, "focus");
  const older = await browser.newPage({ baseURL: base });
  try {
    await signInByAPI(older, person.email, memberPassword);
    const account = person.page;
    await account.goto("/account");
    await account.getByLabel("Password for two-step verification").fill(memberPassword);
    await account.getByLabel("Password for two-step verification").press("Enter");
    const code = account.getByLabel("Verify authenticator code");
    await expect(code).toBeFocused();
    // A wrong code keeps focus in the field.
    await code.fill("12345");
    await code.press("Enter");
    await expect(account.getByRole("alert")).toBeVisible();
    await expect(code).toBeFocused();
    const secret = (await account.locator("code.one-time").textContent()) ?? "";
    await code.fill(totp(secret));
    await code.press("Enter");
    await expect(account.getByRole("heading", { name: "Recovery codes" })).toBeFocused();
    await expect(account.getByRole("status").filter({ hasText: "Two-step verification is on. Any other sessions you had are signed out." })).toBeVisible();
    expect((await older.request.get("/api/v2/me")).status()).toBe(401);

    await account.getByRole("button", { name: "I’ve saved my codes" }).focus();
    await account.keyboard.press("Enter");
    const toggle = account.getByRole("button", { name: "Disable authenticator" });
    await expect(toggle).toBeFocused();
    await expect(account.getByText("Turning it on signs you out of your other sessions.")).toHaveCount(0);

    // The password confirmed for set-up still holds: no second prompt (A02-9).
    await expect(account.getByLabel("Password for two-step verification")).toHaveCount(0);
    await account.keyboard.press("Enter");
    // Removing a way to sign in always asks first (P01-009), with Cancel focused.
    const sure = account.getByRole("dialog", { name: "Disable two-step verification with your authenticator?" });
    await expect(sure.getByRole("button", { name: "Cancel" })).toBeFocused();
    await sure.getByRole("button", { name: "Disable authenticator" }).click();
    await expect(account.getByRole("status").filter({ hasText: "Two-step verification disabled." })).toBeVisible();
    await expect(account.getByRole("button", { name: "Set up authenticator" })).toBeFocused();
  } finally {
    for (const extra of [older, person.page]) await extra.close().catch(() => undefined);
  }
});

test("A02-14, A15-18: the sign-out count leaves out half-finished sign-ins; the code field takes focus and is marked when refused", async ({ page, browser }) => {
  await signInOwner(page);
  const person = await invitedAccount(browser, page, "count");
  const others = await Promise.all([1, 2, 3, 4].map(() => browser.newPage({ baseURL: base })));
  const fresh = await browser.newPage({ baseURL: base });
  try {
    await reauthenticate(person.page, memberPassword);
    const { secret } = await call<{ secret: string }>(person.page, "POST", "/me/totp", undefined, 201);
    const { recoveryCodes } = await call<{ recoveryCodes: string[] }>(person.page, "POST", "/me/totp/confirm", { code: totp(secret) });
    // Two finished sign-ins (recovery codes) and two that stop at the code prompt.
    for (const [index, other] of others.entries()) {
      expect((await signInByAPI<{ mfaRequired?: boolean }>(other, person.email, memberPassword)).mfaRequired).toBe(true);
      if (index < 2) await call(other, "POST", "/auth/recovery", { code: recoveryCodes[index] });
    }
    await person.page.goto("/account");
    const sessions = person.page.locator("section", { hasText: "Sessions" }).locator("ul.records > li");
    await expect(sessions).toHaveCount(3);
    await person.page.getByRole("button", { name: "Sign out all other sessions" }).click();
    await expect(person.page.getByRole("status").filter({ hasText: "Signed out of 2 other sessions." })).toBeVisible();
    for (const other of others) expect((await other.request.get("/api/v2/me")).status()).toBe(401);

    // Sign-in: the code field replaces the password field and takes focus; a refused code keeps it there, marked.
    await fresh.goto("/login");
    await login(fresh, person.email, memberPassword);
    const field = fresh.getByLabel("Authenticator code");
    await expect(field).toBeFocused();
    await expect(field).not.toHaveAttribute("aria-invalid", "true");
    const current = totp(secret);
    await field.fill(current === "000000" ? "111111" : "000000");
    await field.press("Enter");
    await expect(fresh.getByRole("alert")).toBeVisible();
    await expect(field).toBeFocused();
    await expect(field).toHaveAttribute("aria-invalid", "true");
    await expect(field).toHaveAccessibleDescription("That code is not valid.");
    await fresh.getByRole("button", { name: "Use a recovery code" }).click();
    const recovery = fresh.getByLabel("Recovery code");
    await expect(recovery).toBeFocused();
    await recovery.fill(recoveryCodes[2] ?? "");
    await recovery.press("Enter");
    await expect(fresh).not.toHaveURL(/\/login/u);
  } finally {
    for (const extra of [...others, fresh, person.page]) await extra.close().catch(() => undefined);
  }
});
