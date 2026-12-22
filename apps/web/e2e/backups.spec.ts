import { readFile } from "node:fs/promises";
import { expect, test } from "@playwright/test";
import { login, requiredEnv } from "./helpers.ts";

requiredEnv("SCHOTY_E2E_URL");

test("instance admin schedules and runs a backup from settings", async ({ page }) => {
  test.setTimeout(180_000);
  await page.goto("/login");
  await login(page);
  await expect(page.getByRole("button", { name: "Account: Workspace Owner" })).toBeVisible();
  const workspaces = await (await page.request.get("/api/v2/workspaces")).json() as { items: { id: string }[] };
  await page.goto(`/?workspace=${workspaces.items[0]?.id ?? ""}`);
  await page.getByRole("link", { name: "Settings" }).click();
  await page.getByRole("link", { name: "Backups" }).click();
  await expect(page.getByRole("heading", { name: "Backups", level: 2 })).toBeVisible();

  // Compose enables the backup volume by default, so backups are available.
  await page.getByLabel("Time (UTC)").fill("03:15");
  await page.getByLabel("Daily backups to keep").fill("5");
  await page.getByRole("button", { name: "Save schedule" }).click();
  await expect(page.getByText("Set by an administrator.")).toBeVisible();
  await expect(page.getByLabel("Daily backups to keep")).toHaveValue("5");

  await page.getByRole("button", { name: "Back up now" }).click();
  await expect(page.getByRole("button", { name: "Backup in progress…" })).toBeDisabled();
  const runs = page.getByRole("table");
  await expect(runs.getByRole("row").nth(1)).toContainText("Succeeded", { timeout: 150_000 });
  await expect(page.getByRole("button", { name: "Back up now" })).toBeEnabled();
  await expect(page.getByText("None yet")).toHaveCount(0);
});

test("workspace admin downloads a complete export", async ({ page }) => {
  await page.goto("/login");
  await login(page);
  await expect(page.getByRole("button", { name: "Account: Workspace Owner" })).toBeVisible();
  await page.getByRole("link", { name: "Settings" }).click();
  await page.getByRole("link", { name: "Data" }).click();
  await expect(page.getByText(/^Attachments: .* of 2 GiB \(.*%\)$/u)).toBeVisible();
  const download = page.waitForEvent("download");
  await page.getByRole("button", { name: "Download data only" }).click();
  const file = await (await download).path();
  const lines = (await readFile(file, "utf8")).trim().split("\n").map((line) => JSON.parse(line) as { kind: string; table?: string });
  expect(lines[0]).toMatchObject({ kind: "header", format: "schoty-workspace-export", version: 2 });
  expect(lines.at(-1)?.kind).toBe("footer");
  expect(lines.some((line) => line.table === "issues")).toBe(true);
});
