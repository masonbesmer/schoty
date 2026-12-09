import { expect, test, type Page } from "@playwright/test";
import { requiredEnv } from "./helpers.ts";

const password = requiredEnv("SCHOTY_OIDC_SCHOTY_PASSWORD");
const idpUser = requiredEnv("SCHOTY_OIDC_USERNAME");
const idpPassword = requiredEnv("SCHOTY_OIDC_PASSWORD");

/** Completes Authentik's default authentication flow: username, then password. */
async function authentik(page: Page) {
  await page.waitForURL(/authentik\.localhost/u);
  await page.getByRole("textbox", { name: /username/iu }).fill(idpUser);
  await page.getByRole("button", { name: /^log in$/iu }).click();
  await page.getByRole("textbox", { name: "Password" }).fill(idpPassword);
  await page.getByRole("button", { name: /^(continue|log in)$/iu }).click();
}

test("Authentik sign-in provisions an account that can then set a password", async ({ page }) => {
  // 1. No Schoty account matches: the first sign-in creates one (ADR 0081).
  await page.goto("/login");
  await page.getByRole("button", { name: "Continue with Authentik" }).click();
  await authentik(page);
  await expect(page.getByRole("button", { name: "Sign out" })).toBeVisible();
  const me = await (await page.request.get("/api/v1/me")).json() as { email: string; hasPassword: boolean };
  expect(me.email).toBe("oidc-tester@example.test");
  expect(me.hasPassword).toBe(false);

  // 2. The fresh single sign-on counts as recent sign-in: a password can be set without email.
  await page.goto("/account");
  await page.getByLabel("New password", { exact: true }).fill(password);
  await page.getByLabel("Confirm new password").fill(password);
  await page.getByRole("button", { name: "Set password" }).click();
  await expect(page.getByRole("status").filter({ hasText: "Password set" })).toBeVisible();

  // 3. Sign out and sign in with Authentik again: the same account.
  await page.goto("/");
  await page.getByRole("button", { name: "Sign out" }).click();
  await page.waitForURL(/\/login/u);
  await page.getByRole("button", { name: "Continue with Authentik" }).click();
  await expect(page.getByRole("button", { name: "Sign out" })).toBeVisible();
  const again = await (await page.request.get("/api/v1/me")).json() as { email: string; hasPassword: boolean };
  expect(again.email).toBe("oidc-tester@example.test");
  expect(again.hasPassword).toBe(true);
});

test("a new browser signs in through the Authentik login form", async ({ browser, baseURL }) => {
  const context = await browser.newContext({ baseURL: baseURL ?? "" });
  const page = await context.newPage();
  await page.goto("/login?next=%2Faccount");
  await page.getByRole("button", { name: "Continue with Authentik" }).click();
  await authentik(page);
  await page.waitForURL(/\/account$/u);
  await expect(page.getByRole("heading", { name: "Account" })).toBeVisible();
  await context.close();
});
