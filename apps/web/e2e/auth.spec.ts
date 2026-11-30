import { createHash, createHmac, randomBytes } from "node:crypto";
import { expect, test, type Page } from "@playwright/test";

function requiredEnv(name: string) {
  const value = process.env[name];
  if (!value) throw new Error("Use make test-e2e to start the Atlas browser test instance.");
  return value;
}

const base = requiredEnv("ATLAS_E2E_URL");
const ownerEmail = "owner@example.test";
const ownerPassword = "owner keyboard fixture only";
const secondary = "second browser fixture only";
let org: string;

test.describe.configure({ mode: "serial" });

async function login(page: Page, email = ownerEmail, password = ownerPassword) {
  await page.getByLabel("Email", { exact: true }).fill(email);
  await page.getByLabel("Password", { exact: true }).fill(password);
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
}

async function post(page: Page, path: string, body: object, status = 201) {
  const response = await page.request.post("/api/v1" + path, { headers: { Origin: base }, data: body });
  expect(response.status(), path).toBe(status);
  return response;
}

test("guarded setup, organization switch, and password sign-in", async ({ page }) => {
  await page.goto("/");
  await expect(page).toHaveURL(/\/setup$/);
  await page.getByLabel("Setup token").fill(requiredEnv("ATLAS_E2E_SETUP_TOKEN"));
  await page.getByLabel("Display name").fill("Workspace Owner");
  await page.getByLabel("Email").fill(ownerEmail);
  await page.getByLabel("Password", { exact: true }).fill(ownerPassword);
  await page.getByRole("button", { name: "Create workspace" }).click();
  await expect(page.getByRole("heading", { name: "Workspace" })).toBeVisible();
  await expect(page.getByRole("button", { name: "START Starter" }).first()).toBeVisible();
  const secondOrg = await (await post(page, "/orgs", { slug: "east", name: "East" })).json() as { id: string };
  org = secondOrg.id;
  const team = await (await post(page, `/orgs/${org}/teams`, { slug: "engineering", name: "Engineering" })).json() as { id: string };
  await post(page, `/orgs/${org}/projects`, { slug: "east-project", key: "EAST", name: "East project", owningTeamId: team.id });
  await page.reload();
  await page.getByRole("combobox", { name: "Organization", exact: true }).selectOption(org);
  await expect(page.getByRole("heading", { name: "East", exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: "EAST East project" }).first()).toBeVisible();
  await expect(page.getByText("Starter", { exact: true })).toHaveCount(0);
  await page.getByRole("button", { name: "Sign out" }).click();
  await expect(page.getByRole("heading", { name: "Sign in" })).toBeVisible();
  await login(page, ownerEmail, "an incorrect password");
  await expect(page.getByRole("alert")).toContainText("Incorrect email or password");
  await page.goto("/login?next=https://other.example.test");
  await login(page);
  await expect(page).toHaveURL(base + "/");
});

test("registers and uses a discoverable passkey", async ({ page }) => {
  const devtools = await page.context().newCDPSession(page);
  await devtools.send("WebAuthn.enable");
  await devtools.send("WebAuthn.addVirtualAuthenticator", { options: {
    protocol: "ctap2", transport: "internal", hasResidentKey: true, hasUserVerification: true,
    isUserVerified: true, automaticPresenceSimulation: true,
  } });
  await page.goto("/login");
  await login(page);
  await expect(page.getByRole("link", { name: "Workspace Owner" })).toBeVisible();
  await page.goto("/account");
  await page.getByLabel("Passkey name").fill("Test passkey");
  await page.getByLabel("Password to add a passkey").fill(ownerPassword);
  await page.getByRole("button", { name: "Add passkey" }).click();
  await expect(page.getByRole("status")).toContainText("Passkey added");
  await page.getByRole("link", { name: "Workspace" }).click();
  await page.getByRole("button", { name: "Sign out" }).click();
  await page.getByRole("button", { name: "Use a passkey" }).click();
  await expect(page.getByRole("heading", { name: "Workspace" })).toBeVisible();
});

test("redeems an organization invitation and resets a password without URL secrets", async ({ page, browser }) => {
  await page.goto("/login");
  await login(page);
  await expect(page.getByRole("heading", { name: "Workspace" })).toBeVisible();
  const email = "invited@example.test";
  const invite = await (await post(page, `/orgs/${org}/invites`, { email, role: "member" })).json() as { token: string };
  const guest = await browser.newPage({ baseURL: base, viewport: { width: 390, height: 844 }, colorScheme: "dark" });
  try {
    await guest.goto("/invite");
    await guest.getByLabel("Organization invitation").check();
    await guest.getByLabel("Organization ID").fill(org);
    await guest.getByLabel("Invitation token").fill(invite.token);
    await guest.getByLabel("Display name").fill("Invited Account");
    await guest.getByLabel("Password", { exact: true }).fill(secondary);
    await guest.getByRole("button", { name: "Accept invitation" }).click();
    await expect(guest.getByRole("heading", { name: "East" })).toBeVisible();
    await expect(guest.getByText("Starter", { exact: true })).toHaveCount(0);
    const me = await (await guest.request.get("/api/v1/me")).json() as { id: string };
    const reset = await (await post(page, `/admin/users/${me.id}/password-reset`, {})).json() as { token: string };
    await guest.goto("/reset");
    await guest.getByLabel("Recovery token").fill(reset.token);
    await guest.getByLabel("New password").fill(secondary + " changed");
    await guest.getByRole("button", { name: "Reset password" }).click();
    await expect(guest).toHaveURL(/\/login\?reset=1$/);
    await login(guest, email, secondary + " changed");
    await expect(guest.getByRole("link", { name: "Invited Account" })).toBeVisible();
    expect(await guest.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  } finally { await guest.close(); }
});

test("native consent issues a product PKCE grant only after approval", async ({ page }) => {
  const verifier = randomBytes(32).toString("base64url");
  const state = randomBytes(16).toString("base64url");
  const params = new URLSearchParams({
    client_id: "atlas-ios", redirect_uri: "atlas://auth/callback", code_challenge: createHash("sha256").update(verifier).digest("base64url"),
    code_challenge_method: "S256", state,
  });
  await page.goto("/api/v1/auth/authorize?" + params.toString());
  await login(page);
  await expect(page.getByRole("heading", { name: "Connect Atlas for iOS" })).toBeVisible();
  await expect(page.getByText(ownerEmail, { exact: false })).toBeVisible();
  const response = page.waitForResponse((r) => r.request().method() === "POST" && r.url().endsWith("/api/v1/auth/authorize"));
  await page.getByRole("button", { name: "Allow sign-in" }).click();
  const { redirectTo } = await (await response).json() as { redirectTo: string };
  const callback = new URL(redirectTo);
  expect(callback.searchParams.get("state") === state).toBe(true);
  const tokens = await (await post(page, "/auth/token", {
    grantType: "authorization_code", code: callback.searchParams.get("code"), codeVerifier: verifier,
    clientId: "atlas-ios", redirectUri: "atlas://auth/callback",
  }, 200)).json() as { accessToken: string };
  const me = await page.request.get("/api/v1/me", { headers: { Authorization: `Bearer ${tokens.accessToken}` } });
  expect(me.status()).toBe(200);
  await post(page, "/auth/token", {
    grantType: "authorization_code", code: callback.searchParams.get("code"), codeVerifier: verifier,
    clientId: "atlas-ios", redirectUri: "atlas://auth/callback",
  }, 400);

  await page.goto("/account");
  const native = page.getByRole("listitem").filter({ hasText: "Atlas for iOS" });
  await native.getByRole("button", { name: "Revoke session" }).click();
  await expect(page.getByRole("status")).toContainText("Session revoked");
  const revoked = await page.request.get("/api/v1/me", { headers: { Authorization: `Bearer ${tokens.accessToken}` } });
  expect(revoked.status()).toBe(401);
});

test("offers configured SSO and explains an unavailable provider", async ({ page }) => {
  // Exercise the advertised capability and the real server's failure redirect.
  // IdP exchanges are covered by the server's separate OIDC integration tests.
  await page.route("**/api/v1/instance", async (route) => {
    const response = await route.fetch();
    const caps = await response.json() as Record<string, unknown>;
    await route.fulfill({ response, json: { ...caps, oidcProvider: "Fixture SSO" } });
  });
  await page.goto("/login?next=%2Faccount");
  const start = page.waitForRequest((request) => request.url().includes("/api/v1/auth/oidc/start"));
  await page.getByRole("button", { name: "Continue with Fixture SSO" }).click();
  const params = new URL((await start).url()).searchParams;
  expect(params.get("mode")).toBe("login");
  expect(params.get("next")).toBe("/account");
  await expect(page.getByRole("alert")).toContainText("Single sign-on is currently unavailable");
});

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

test("enrolls TOTP and signs in with authenticator and recovery codes", async ({ page }) => {
  await page.goto("/login");
  await login(page);
  await expect(page.getByRole("link", { name: "Workspace Owner" })).toBeVisible();
  await page.goto("/account");
  await page.getByLabel("Password for two-step verification").fill(ownerPassword);
  await page.getByRole("button", { name: "Set up authenticator" }).click();
  const secret = await page.locator("code.one-time").innerText();
  await page.getByLabel("Verify authenticator code").fill(totp(secret));
  await page.getByRole("button", { name: "Verify and enable" }).click();
  await expect(page.getByRole("heading", { name: "Recovery codes" })).toBeVisible();
  const recovery = await page.locator(".codes code").first().innerText();
  await page.getByRole("button", { name: "I’ve saved my codes" }).click();
  await page.getByRole("link", { name: "Workspace" }).click();
  await page.getByRole("button", { name: "Sign out" }).click();
  await login(page);
  await page.getByLabel("Authenticator code").fill(totp(secret, 1));
  await page.getByRole("button", { name: "Verify", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Workspace" })).toBeVisible();
  await page.getByRole("button", { name: "Sign out" }).click();
  await login(page);
  await page.getByRole("button", { name: "Use a recovery code" }).click();
  await page.getByLabel("Recovery code", { exact: true }).fill(recovery);
  await page.getByRole("button", { name: "Verify", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Workspace" })).toBeVisible();
});
