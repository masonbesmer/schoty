import { defineConfig } from "@playwright/test";

// One disposable instance is shared, so the specs run in a fixed order:
// auth performs setup, issues, admin, realtime, ux, backups and visual use the owner's password, totp then enables two-step verification.
export default defineConfig({
  testDir: "./e2e",
  workers: 1,
  timeout: 30_000,
  reporter: "list",
  use: {
    baseURL: process.env.SCHOTY_E2E_URL,
    trace: "off",
    video: "off",
    screenshot: "off",
  },
  projects: [
    { name: "auth", testMatch: "auth.spec.ts" },
    { name: "issues", testMatch: "issues.spec.ts", dependencies: ["auth"] },
    { name: "admin", testMatch: "admin.spec.ts", dependencies: ["issues"] },
    { name: "realtime", testMatch: "realtime.spec.ts", dependencies: ["admin"] },
    { name: "ux", testMatch: "ux.spec.ts", dependencies: ["realtime"] },
    { name: "backups", testMatch: "backups.spec.ts", dependencies: ["ux"] },
    // Screenshot baselines (docs/06): macOS Chromium, refresh with PLAYWRIGHT_ARGS=--update-snapshots make test-e2e.
    { name: "visual", testMatch: "visual.spec.ts", dependencies: ["backups"] },
    // Real GitHub only when a fixture token is provided (make test-e2e-github).
    ...(process.env.SCHOTY_E2E_GITHUB_TOKEN_FILE ? [{ name: "github", testMatch: "github.spec.ts", dependencies: ["visual"] }] : []),
    { name: "totp", testMatch: "totp.spec.ts", dependencies: process.env.SCHOTY_E2E_GITHUB_TOKEN_FILE ? ["github"] : ["visual"] },
  ],
});
