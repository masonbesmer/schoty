import { expect, test, type Page } from "@playwright/test";
import { requiredEnv } from "./helpers.ts";

const email = requiredEnv("SCHOTY_OIDC_SCHOTY_EMAIL");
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

test("Authentik sign-in requires an explicit link, then signs in", async ({ page }) => {
  // 1. Not linked: no account is created or matched by email.
  await page.goto("/login");
  await page.getByRole("button", { name: "Continue with Authentik" }).click();
  await authentik(page);
  await page.waitForURL(/\/login\?error=sso_not_linked/u);
  await expect(page.getByRole("alert")).toContainText("link your single sign-on account in Account settings");

  // 2. Password sign-in, then link from Account with a fresh password confirmation.
  await page.getByLabel("Email").fill(email);
  await page.getByLabel("Password", { exact: true }).fill(password);
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  await expect(page.getByRole("button", { name: "Sign out" })).toBeVisible();
  await page.goto("/account");
  await page.getByLabel("Password to link single sign-on").fill(password);
  await page.getByRole("button", { name: "Link Authentik" }).click();
  // Authentik still has the session from step 1, so it returns straight away.
  await page.waitForURL(/\/account\?sso=linked/u);
  await expect(page.getByRole("status")).toContainText("Authentik is linked");

  // 3. Sign out of Schoty and sign in with Authentik only.
  await page.goto("/");
  await page.getByRole("button", { name: "Sign out" }).click();
  await page.waitForURL(/\/login/u);
  await page.getByRole("button", { name: "Continue with Authentik" }).click();
  await expect(page.getByRole("button", { name: "Sign out" })).toBeVisible();
  const me = await (await page.request.get("/api/v1/me")).json() as { email: string };
  expect(me.email).toBe(email);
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
