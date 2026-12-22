import { createHmac } from "node:crypto";
import { expect, test } from "@playwright/test";
import { login, ownerPassword, signOut } from "./helpers.ts";

// Runs last: it leaves the owner with two-step verification enabled. Precondition: the owner has no
// factor (auth.spec removes its passkey), since a password session may only enroll the first one (ADR 0066).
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

const spaced = (code: string) => `${code.slice(0, 3)} ${code.slice(3)}`;

test("enrolls TOTP and signs in with authenticator and recovery codes", async ({ page }) => {
  await page.goto("/login");
  await login(page);
  await expect(page.getByRole("button", { name: "Account: Workspace Owner" })).toBeVisible();
  await page.goto("/account");
  await expect(page.getByText("No passkeys registered.")).toBeVisible();
  await page.getByLabel("Password for two-step verification").fill(ownerPassword);
  await page.getByRole("button", { name: "Set up authenticator" }).click();
  const secret = await page.locator("code.one-time").innerText();
  // Codes typed the way authenticator apps show them, "123 456", are accepted (A02-1).
  await page.getByLabel("Verify authenticator code").fill(spaced(totp(secret)));
  await page.getByRole("button", { name: "Verify and enable" }).click();
  await expect(page.getByRole("heading", { name: "Recovery codes" })).toBeVisible();
  const recovery = await page.locator(".codes code").first().innerText();
  await page.getByRole("button", { name: "I’ve saved my codes" }).click();
  await page.getByRole("link", { name: "← Workspace" }).click();
  await signOut(page);
  await login(page);
  await page.getByLabel("Authenticator code").fill(spaced(totp(secret, 1)));
  await page.getByRole("button", { name: "Verify", exact: true }).click();
  await expect(page.getByRole("heading", { level: 1, name: "Projects", exact: true })).toBeVisible();
  await signOut(page);
  await login(page);
  await page.getByRole("button", { name: "Use a recovery code" }).click();
  await page.getByLabel("Recovery code", { exact: true }).fill(recovery);
  await page.getByRole("button", { name: "Verify", exact: true }).click();
  await expect(page.getByRole("heading", { level: 1, name: "Projects", exact: true })).toBeVisible();
});
