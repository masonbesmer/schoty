import { createHash, randomBytes } from "node:crypto";
import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Page } from "@playwright/test";
import { base, login, ownerEmail, ownerPassword, post, requiredEnv, rowAction, signOut } from "./helpers.ts";

const secondary = "second browser fixture only";
let workspace: string;

test.describe.configure({ mode: "serial" });

// WCAG 2.2 AA (docs/18 E05) on the pages only this spec reaches: first-run setup and native consent.
async function noViolations(page: Page) {
  const result = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"]).analyze();
  expect(result.violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(" ")).join(", ")}`)).toEqual([]);
}

test("guarded setup, workspace switch, and password sign-in", async ({ page }) => {
  await page.goto("/");
  await expect(page).toHaveURL(/\/setup$/);
  await expect(page.getByLabel("Setup token")).toBeVisible();
  await expect(page.getByLabel("Setup token")).toBeFocused(); // typing starts at once (A01-6)
  await noViolations(page);
  await page.getByLabel("Setup token").fill(requiredEnv("SCHOTY_E2E_SETUP_TOKEN"));
  await page.getByLabel("Display name").fill("Workspace Owner");
  await page.getByLabel("Email").fill(ownerEmail);
  await page.getByLabel("Password", { exact: true }).fill(ownerPassword);
  await page.getByRole("button", { name: "Create administrator" }).click();
  // Setup ends on a designed last screen with the one next step (Laws of UX: peak-end rule).
  await expect(page.getByRole("heading", { name: "Schoty is set up" })).toBeFocused();
  await page.getByRole("link", { name: "Open Schoty" }).click();
  await expect(page.getByRole("heading", { level: 1, name: "Projects", exact: true })).toBeVisible();
  await expect(page.getByRole("link", { name: "START Starter" })).toBeVisible();
  const secondWorkspace = await (await post(page, "/workspaces", { slug: "east", name: "East" })).json() as { id: string };
  workspace = secondWorkspace.id;
  await post(page, `/workspaces/${workspace}/projects`, { slug: "east-project", key: "EAST", name: "East project" });
  await page.reload();
  await page.getByRole("button", { name: /^Workspace: /u }).click();
  await page.getByRole("menu", { name: "Workspaces" }).getByRole("menuitemradio", { name: "East", exact: true }).click();
  await expect(page.getByRole("button", { name: "Workspace: East", exact: true })).toBeVisible();
  await expect(page.getByRole("link", { name: "EAST East project" })).toBeVisible();
  await expect(page.getByText("Starter", { exact: true })).toHaveCount(0);
  await signOut(page);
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
  await expect(page.getByRole("button", { name: "Account: Workspace Owner" })).toBeVisible();
  await page.goto("/account");
  await page.getByLabel("Passkey name").fill("Test passkey");
  await page.getByRole("button", { name: "Add passkey" }).click();
  await expect(page.getByRole("status")).toContainText("Passkey added");
  await page.getByRole("link", { name: "← Workspace" }).click();
  await signOut(page);
  await page.getByRole("button", { name: "Use a passkey" }).click();
  await expect(page.getByRole("heading", { level: 1, name: "Projects", exact: true })).toBeVisible();
  // The passkey session may remove the factor (ADR 0066); the owner is left without one, so totp.spec enrolls the first.
  await page.goto("/account");
  await rowAction(page, "Test passkey", "Remove passkey…");
  // Removing a way to sign in always asks first (P01-009).
  await page.getByRole("dialog", { name: "Remove Test passkey?" }).getByRole("button", { name: "Remove passkey" }).click();
  await expect(page.getByRole("status")).toContainText("Passkey removed");
  await expect(page.getByText("No passkeys registered.")).toBeVisible();
});

test("redeems a workspace invitation and resets a password without URL secrets", async ({ page, browser }) => {
  await page.goto("/login");
  await login(page);
  await expect(page.getByRole("heading", { level: 1, name: "Projects", exact: true })).toBeVisible();
  const email = "invited@example.test";
  const invite = await (await post(page, `/workspaces/${workspace}/invites`, { email, role: "member" })).json() as { token: string };
  const guest = await browser.newPage({ baseURL: base, viewport: { width: 390, height: 844 }, colorScheme: "dark" });
  try {
    await guest.goto("/invite");
    await guest.getByLabel("Workspace invitation").check();
    await guest.getByLabel("Workspace ID").fill(workspace);
    await guest.getByLabel("Invitation token").fill(invite.token);
    await guest.getByLabel("Display name").fill("Invited Account");
    await guest.getByLabel("Password", { exact: true }).fill(secondary);
    await guest.getByRole("button", { name: "Accept invitation" }).click();
    // The flow ends on a designed last step that says where the person now is, then goes on by itself (Laws of UX: peak-end rule).
    await expect(guest.getByRole("heading", { name: "You joined East" })).toBeFocused();
    // Someone without projects lands on the workspace's Projects page (its heading since ADR 0171).
    await expect(guest.getByRole("heading", { level: 1, name: "Projects", exact: true })).toBeVisible({ timeout: 10_000 });
    await expect(guest).toHaveURL(new RegExp(`workspace=${workspace}`, "u"));
    await expect(guest.getByText("Starter", { exact: true })).toHaveCount(0);
    const me = await (await guest.request.get("/api/v4/me")).json() as { id: string };
    const reset = await (await post(page, `/admin/users/${me.id}/password-reset`, {})).json() as { token: string };
    await guest.goto("/reset");
    await guest.getByLabel("Recovery token").fill(reset.token);
    await guest.getByLabel("New password").fill(secondary + " changed");
    await guest.getByRole("button", { name: "Reset password" }).click();
    await expect(guest).toHaveURL(/\/login\?reset=1$/);
    await login(guest, email, secondary + " changed");
    await expect(guest.getByRole("button", { name: "Account: Invited Account" })).toBeVisible();
    expect(await guest.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  } finally { await guest.close(); }
});

test("native consent issues a product PKCE grant only after approval", async ({ page }) => {
  const verifier = randomBytes(32).toString("base64url");
  const state = randomBytes(16).toString("base64url");
  const params = new URLSearchParams({
    client_id: "schoty-ios", redirect_uri: "schoty://auth/callback", code_challenge: createHash("sha256").update(verifier).digest("base64url"),
    code_challenge_method: "S256", state,
  });
  await page.goto("/api/v4/auth/authorize?" + params.toString());
  await login(page);
  await expect(page.getByRole("heading", { name: "Connect Schoty for iOS" })).toBeVisible();
  await expect(page.getByText(ownerEmail, { exact: false })).toBeVisible();
  await noViolations(page);
  const response = page.waitForResponse((r) => r.request().method() === "POST" && r.url().endsWith("/api/v4/auth/authorize"));
  await page.getByRole("button", { name: "Allow sign-in" }).click();
  const { redirectTo } = await (await response).json() as { redirectTo: string };
  const callback = new URL(redirectTo);
  expect(callback.searchParams.get("state") === state).toBe(true);
  const tokens = await (await post(page, "/auth/token", {
    grantType: "authorization_code", code: callback.searchParams.get("code"), codeVerifier: verifier,
    clientId: "schoty-ios", redirectUri: "schoty://auth/callback",
  }, 200)).json() as { accessToken: string };
  const me = await page.request.get("/api/v4/me", { headers: { Authorization: `Bearer ${tokens.accessToken}` } });
  expect(me.status()).toBe(200);
  await post(page, "/auth/token", {
    grantType: "authorization_code", code: callback.searchParams.get("code"), codeVerifier: verifier,
    clientId: "schoty-ios", redirectUri: "schoty://auth/callback",
  }, 400);

  await page.goto("/account");
  const native = page.getByRole("listitem").filter({ hasText: "Schoty for iOS" });
  await native.getByRole("button", { name: "Revoke session" }).click();
  await expect(page.getByRole("status")).toContainText("Session revoked");
  const revoked = await page.request.get("/api/v4/me", { headers: { Authorization: `Bearer ${tokens.accessToken}` } });
  expect(revoked.status()).toBe(401);
});

test("offers configured SSO and explains an unavailable provider", async ({ page }) => {
  // Exercise the advertised capability and the real server's failure redirect.
  // IdP exchanges are covered by the server's separate OIDC integration tests.
  await page.route("**/api/v4/instance", async (route) => {
    const response = await route.fetch();
    const caps = await response.json() as Record<string, unknown>;
    await route.fulfill({ response, json: { ...caps, oidcProvider: "Fixture SSO" } });
  });
  await page.goto("/login?next=%2Faccount");
  const start = page.waitForRequest((request) => request.url().includes("/api/v4/auth/oidc/start"));
  await page.getByRole("button", { name: "Continue with Fixture SSO" }).click();
  const params = new URL((await start).url()).searchParams;
  expect(params.get("mode")).toBe("login");
  expect(params.get("next")).toBe("/account");
  await expect(page.getByRole("alert")).toContainText("Single sign-on is currently unavailable");
});
