import { readFile } from "node:fs/promises";
import AxeBuilder from "@axe-core/playwright";
import { expect, test } from "@playwright/test";
import { login, requiredEnv } from "./helpers.ts";

// Opt-in (task test-e2e-github): real GitHub, fine-grained read-only token for the
// fixture repository, whose pull request #1 has a successful commit status.
const tokenFile = requiredEnv("SCHOTY_E2E_GITHUB_TOKEN_FILE");
const repo = requiredEnv("SCHOTY_E2E_GITHUB_REPO");

test("admin connects GitHub and an issue shows and refreshes a linked pull request", async ({ page }) => {
  test.setTimeout(120_000);
  const token = (await readFile(tokenFile, "utf8")).trim();
  await page.goto("/login");
  await login(page);
  await expect(page.getByRole("button", { name: "Account: Workspace Owner" })).toBeVisible();
  await page.getByRole("link", { name: "Settings" }).click();
  await page.getByRole("link", { name: "Git", exact: true }).click();

  await page.getByLabel(/^Token/u).fill(token);
  await page.getByRole("button", { name: "Create connection" }).click();
  await expect(page.getByText("Secret (shown once):")).toBeVisible();
  await expect(page.getByRole("cell", { name: /^OK, last checked/u })).toBeVisible();
  await page.getByRole("button", { name: "Done" }).click();

  await page.getByLabel("Repository (owner/name)").fill(repo);
  await page.getByRole("button", { name: "Add repository" }).click();
  const starter = page.getByRole("checkbox", { name: `Link ${repo} to Starter` });
  await starter.click();
  await expect(starter).toBeChecked();

  // START-1 exists from the issues journey; link PR #1 explicitly, then refresh.
  const workspaces = await (await page.request.get("/api/v4/workspaces")).json() as { items: { id: string }[] };
  await page.goto(`/?workspace=${workspaces.items[0]?.id ?? ""}&issue=START-1`);
  const git = page.getByRole("region", { name: "Git" });
  await expect(git).toBeVisible();
  const linked = git.getByRole("link", { name: /^#1 START-1 Fixture pull request/u });
  if (!(await linked.isVisible())) {
    await git.getByRole("button", { name: "Link pull request or commit" }).click();
    await git.getByLabel("Pull request number or commit SHA").fill("1");
    await git.getByRole("button", { name: "Link", exact: true }).click();
  }
  await expect(linked).toBeVisible();
  await expect(linked).toHaveAttribute("href", `https://github.com/${repo}/pull/1`);
  await git.getByRole("button", { name: "Refresh" }).click();
  await expect(git.getByText("✓ CI passed")).toBeVisible();
  await expect(git.getByText(/checked just now/u)).toBeVisible();
  await expect(git.getByText(`${repo} · Open`)).toBeVisible();
  const axe = await new AxeBuilder({ page }).include(".issue-view").withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"]).analyze();
  expect(axe.violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(" ")).join(", ")}`)).toEqual([]);
});
