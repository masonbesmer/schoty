import { defineConfig } from "@playwright/test";

// OIDC release check against a disposable Authentik (deploy/oidc-test.sh). The test CA
// is not installed anywhere: Chromium accepts only the Authentik certificate's public
// key (SPKI pin), and certificate checks stay on for every other host.
export default defineConfig({
  testDir: "./e2e",
  testMatch: "oidc.spec.ts",
  workers: 1,
  timeout: 90_000,
  reporter: "list",
  use: {
    baseURL: process.env.SCHOTY_E2E_URL,
    trace: "off",
    screenshot: "only-on-failure",
    launchOptions: { args: [`--ignore-certificate-errors-spki-list=${process.env.SCHOTY_OIDC_SPKI ?? ""}`] },
  },
});
