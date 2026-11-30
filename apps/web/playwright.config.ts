import { defineConfig } from "@playwright/test";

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
});
