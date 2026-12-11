import { expect, type Page } from "@playwright/test";

export function requiredEnv(name: string) {
  const value = process.env[name];
  if (!value) throw new Error("Use task test-e2e to start the Schoty browser test instance.");
  return value;
}

export const base = requiredEnv("SCHOTY_E2E_URL");
export const ownerEmail = "owner@example.test";
export const ownerPassword = "owner keyboard fixture only";

export async function login(page: Page, email = ownerEmail, password = ownerPassword) {
  await page.getByLabel("Email", { exact: true }).fill(email);
  await page.getByLabel("Password", { exact: true }).fill(password);
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
}

/** Opens the account menu on the person's initials and name in the top bar (ADR 0084). */
export async function accountMenu(page: Page) {
  await page.getByRole("button", { name: /^Account: /u }).click();
  return page.getByRole("menu", { name: /^Account: /u });
}

export async function signOut(page: Page) {
  await (await accountMenu(page)).getByRole("menuitem", { name: "Sign out" }).click();
}

export async function post(page: Page, path: string, body: object, status = 201) {
  const response = await page.request.post("/api/v2" + path, { headers: { Origin: base }, data: body });
  expect(response.status(), path).toBe(status);
  return response;
}
