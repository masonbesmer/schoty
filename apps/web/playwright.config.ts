import { defineConfig } from "@playwright/test";

// One disposable instance is shared, so the specs run in a fixed order:
// auth performs setup, issues and admin use the owner's password, totp then enables two-step verification.
export default defineConfig({
  testDir: "./e2e",
  workers: 1,
  timeout: 30_000,
  reporter: "list",
  use: {
    baseURL: process.env.ATLAS_E2E_URL,
    trace: "off",
    video: "off",
    screenshot: "off",
  },
  projects: [
    { name: "auth", testMatch: "auth.spec.ts" },
    { name: "issues", testMatch: "issues.spec.ts", dependencies: ["auth"] },
    { name: "admin", testMatch: "admin.spec.ts", dependencies: ["issues"] },
    { name: "totp", testMatch: "totp.spec.ts", dependencies: ["admin"] },
  ],
});
