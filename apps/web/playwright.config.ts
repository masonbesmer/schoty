import { defineConfig } from "@playwright/test";

// One disposable instance is shared, so the specs run in a fixed order:
// auth performs setup, issues, admin, realtime, ux, backups, visual and v02 use the owner's password, totp then enables two-step verification
// (last, after the qa2-* journeys, which need the owner without a second factor).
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
    // Screenshot baselines (docs/06): macOS Chromium, refresh with PLAYWRIGHT_ARGS=--update-snapshots task test-e2e.
    { name: "visual", testMatch: "visual.spec.ts", dependencies: ["backups"] },
    // Real GitHub only when a fixture token is provided (task test-e2e-github).
    // v0.2 journeys run after the baselines so their data cannot change them.
    { name: "v02", testMatch: "v02.spec.ts", dependencies: ["visual"] },
    { name: "v03", testMatch: "v03.spec.ts", dependencies: ["v02"] },
    { name: "v04", testMatch: "v04.spec.ts", dependencies: ["v03"] },
    { name: "v05", testMatch: "v05.spec.ts", dependencies: ["v04"] },
    { name: "v06", testMatch: "v06.spec.ts", dependencies: ["v05"] },
    { name: "v07", testMatch: "v07.spec.ts", dependencies: ["v06"] },
    { name: "v08", testMatch: "v08.spec.ts", dependencies: ["v07"] },
    { name: "v12", testMatch: "v12.spec.ts", dependencies: ["v08"] },
    { name: "v20", testMatch: "v20.spec.ts", dependencies: ["v12"] },
    { name: "v21", testMatch: "v21.spec.ts", dependencies: ["v20"] },
    // Journeys for the 2026-12-14 QA fixes.
    { name: "issue-ui", testMatch: "issue-ui.spec.ts", dependencies: ["v21"] },
    { name: "admin-qa", testMatch: "admin-qa.spec.ts", dependencies: ["issue-ui"] },
    { name: "prop-p1", testMatch: "prop-p1.spec.ts", dependencies: ["admin-qa"] },
    { name: "prop-p2", testMatch: "prop-p2.spec.ts", dependencies: ["prop-p1"] },
    { name: "prop-p3", testMatch: "prop-p3.spec.ts", dependencies: ["prop-p2"] },
    { name: "prop-p4", testMatch: "prop-p4.spec.ts", dependencies: ["prop-p3"] },
    { name: "prop-p5", testMatch: "prop-p5.spec.ts", dependencies: ["prop-p4"] },
    // Journeys for the 2026-12-15 QA fixes (fix run 2, batches F1–F7). qa2-f7 needs the owner without a second factor,
    // so it runs before totp.
    { name: "qa2-f1", testMatch: "qa2-f1.spec.ts", dependencies: ["prop-p5"] },
    { name: "qa2-f2", testMatch: "qa2-f2.spec.ts", dependencies: ["qa2-f1"] },
    { name: "qa2-f3", testMatch: "qa2-f3.spec.ts", dependencies: ["qa2-f2"] },
    { name: "qa2-f4", testMatch: "qa2-f4.spec.ts", dependencies: ["qa2-f3"] },
    { name: "qa2-f5", testMatch: "qa2-f5.spec.ts", dependencies: ["qa2-f4"] },
    { name: "qa2-f6", testMatch: "qa2-f6.spec.ts", dependencies: ["qa2-f5"] },
    { name: "qa2-f7", testMatch: "qa2-f7.spec.ts", dependencies: ["qa2-f6"] },
    // Journeys for the third 2026-12-15 QA run's fixes (fix run 3, batches G1–G6). qa3-g4 needs the owner without a
    // second factor, so the chain runs before totp.
    { name: "qa3-g1", testMatch: "qa3-g1.spec.ts", dependencies: ["qa2-f7"] },
    { name: "qa3-g2", testMatch: "qa3-g2.spec.ts", dependencies: ["qa3-g1"] },
    { name: "qa3-g3", testMatch: "qa3-g3.spec.ts", dependencies: ["qa3-g2"] },
    { name: "qa3-g4", testMatch: "qa3-g4.spec.ts", dependencies: ["qa3-g3"] },
    { name: "qa3-g5", testMatch: "qa3-g5.spec.ts", dependencies: ["qa3-g4"] },
    { name: "qa3-g6", testMatch: "qa3-g6.spec.ts", dependencies: ["qa3-g5"] },
    // Journeys for the 419a3f8a QA run's fixes (2026-12-17), fix agent W1.
    { name: "qa4-w1", testMatch: "qa4-w1.spec.ts", dependencies: ["qa3-g6"] },
    // Journeys for the f275947 QA run's fixes (2026-12-22), one spec per fix agent.
    { name: "qa5-shell", testMatch: "qa5-shell.spec.ts", dependencies: ["qa4-w1"] },
    { name: "qa5-search", testMatch: "qa5-search.spec.ts", dependencies: ["qa5-shell"] },
    { name: "qa5-server", testMatch: "qa5-server.spec.ts", dependencies: ["qa5-search"] },
    { name: "qa5-dialogs", testMatch: "qa5-dialogs.spec.ts", dependencies: ["qa5-server"] },
    // QA f275947, agent data: CSV, workspace archives, public boards and demo data (ADR 0181).
    { name: "qa5-data", testMatch: "qa5-data.spec.ts", dependencies: ["qa5-dialogs"] },
    { name: "qa5-css", testMatch: "qa5-css.spec.ts", dependencies: ["qa5-data"] },
    { name: "qa5-issue", testMatch: "qa5-issue.spec.ts", dependencies: ["qa5-css"] },
    { name: "qa5-board", testMatch: "qa5-board.spec.ts", dependencies: ["qa5-issue"] },
    { name: "qa5-pages", testMatch: "qa5-pages.spec.ts", dependencies: ["qa5-board"] },
    { name: "qa5-settings", testMatch: "qa5-settings.spec.ts", dependencies: ["qa5-pages"] },
    { name: "qa5-agents", testMatch: "qa5-agents.spec.ts", dependencies: ["qa5-settings"] },
    { name: "qa5-admin", testMatch: "qa5-admin.spec.ts", dependencies: ["qa5-agents"] },
    { name: "qa5-copy", testMatch: "qa5-copy.spec.ts", dependencies: ["qa5-admin"] },
    { name: "qa5-visual", testMatch: "qa5-visual.spec.ts", dependencies: ["qa5-copy"] },
    // The owner's answers of 2026-12-25 (ADR 0198): lists, values changed in place, keys, Move to Done.
    { name: "qa6-lists", testMatch: "qa6-lists.spec.ts", dependencies: ["qa5-visual"] },
    // SHOT-4 (ADR 0206): quick issue creation in the Backlog.
    { name: "qa7-quick-create", testMatch: "qa7-quick-create.spec.ts", dependencies: ["qa6-lists"] },
    // The Laws of UX overhaul: one spec per area.
    { name: "laws-shell", testMatch: "laws-shell.spec.ts", dependencies: ["qa7-quick-create"] },
    { name: "laws-views", testMatch: "laws-views.spec.ts", dependencies: ["laws-shell"] },
    { name: "laws-issue", testMatch: "laws-issue.spec.ts", dependencies: ["laws-views"] },
    { name: "laws-settings", testMatch: "laws-settings.spec.ts", dependencies: ["laws-issue"] },
    { name: "laws-feeds", testMatch: "laws-feeds.spec.ts", dependencies: ["laws-settings"] },
    ...(process.env.SCHOTY_E2E_GITHUB_TOKEN_FILE ? [{ name: "github", testMatch: "github.spec.ts", dependencies: ["laws-feeds"] }] : []),
    { name: "totp", testMatch: "totp.spec.ts", dependencies: process.env.SCHOTY_E2E_GITHUB_TOKEN_FILE ? ["github"] : ["laws-feeds"] },
  ],
});
