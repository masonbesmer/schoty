import { expect, test, type Page } from "@playwright/test";
import { base, login, requiredEnv } from "./helpers.ts";

// v0.3 journeys (docs/15-v0.3.md). Runs after the v0.2 journeys.
test.describe.configure({ mode: "serial" });

const fakegit = requiredEnv("SCHOTY_E2E_FAKEGIT");
const sha = "b".repeat(40);

async function starter(page: Page) {
  const orgs = await (await page.request.get("/api/v1/orgs")).json() as { items: { id: string }[] };
  for (const org of orgs.items) {
    const projects = await (await page.request.get(`/api/v1/orgs/${org.id}/projects`)).json() as { items: { id: string; key: string }[] };
    const project = projects.items.find((item) => item.key === "START");
    if (project) return { org: org.id, project: project.id };
  }
  throw new Error("starter organization not found");
}

async function createIssue(page: Page, org: string, project: string, title: string) {
  const response = await page.request.post(`/api/v1/orgs/${org}/issues`, {
    headers: { Origin: base, "Idempotency-Key": crypto.randomUUID() }, data: { projectId: project, title } });
  expect(response.status()).toBe(201);
  return await response.json() as { id: string; key: string; version: number };
}

async function signIn(page: Page) {
  await page.goto("/login");
  await login(page);
  await expect(page.getByRole("link", { name: "Workspace Owner" })).toBeVisible();
  return starter(page);
}

test("connect a private Git host, see checks, and create a branch (B02, B03, B05)", async ({ page }) => {
  const { org, project } = await signIn(page);
  await page.goto(`/?org=${org}&settings=github`);
  const form = page.getByRole("group", { name: "Add a connection" });
  await form.getByLabel("Token (read-only Contents, Pull requests, Commit statuses)").fill("fakegit-token");
  await form.getByLabel("API URL (GitHub Enterprise Server only)").fill("https://fakegit:8443");
  await form.getByRole("button", { name: "Add connection" }).click();
  await expect(page.getByRole("region", { name: "Settings" }).getByRole("status")).toContainText("Connection added");
  await page.getByRole("button", { name: "Done" }).click();
  await page.getByLabel("Repository (owner/name, or group/subgroup/project on GitLab)").fill("acme/widgets");
  await page.getByRole("button", { name: "Add repository" }).click();
  await page.getByRole("checkbox", { name: "Link acme/widgets to Starter" }).click();
  await expect(page.getByRole("checkbox", { name: "Link acme/widgets to Starter" })).toBeChecked();

  page.once("dialog", (dialog) => { void dialog.accept("{type}/{key}-{title}"); });
  await page.getByRole("button", { name: "Allow branches…" }).click();
  await expect(page.getByText("Creates branches as {type}/{key}-{title}")).toBeVisible();

  const issue = await createIssue(page, org, project, "Checkout: retry payments");
  for (const [context, state] of [["unit", "success"], ["e2e", "failure"]]) {
    expect((await page.request.post(`${fakegit}/statuses`, { data: { sha, context, state } })).status()).toBe(204);
  }
  expect((await page.request.post(`${fakegit}/pulls`, { data: { number: 5, title: `${issue.key} retry payments`, ref: "retry", sha } })).status()).toBe(204);
  await page.goto(`/?org=${org}&project=${project}&issue=${issue.id}`);
  const git = page.getByRole("region", { name: "Git" });
  await git.getByRole("button", { name: "Link pull request or commit" }).click();
  await git.getByLabel("Pull request number or commit SHA").fill("5");
  await git.getByRole("button", { name: "Link", exact: true }).click();
  await expect(git.getByRole("link", { name: `#5 ${issue.key} retry payments` })).toBeVisible();
  await expect(git.getByText("✕ CI failed")).toBeVisible();
  await git.getByText("2 checks").click();
  const checks = git.getByRole("list", { name: "Checks for #5" });
  await expect(checks.getByRole("listitem")).toHaveCount(2);
  await expect(checks.getByRole("link", { name: "e2e" })).toHaveAttribute("href", "https://ci.example/e2e");

  await git.getByRole("button", { name: "Create branch" }).click();
  const branch = git.getByRole("group", { name: "Create branch" });
  const expected = `task/${issue.key}-checkout-retry-payments`;
  await expect(branch.getByLabel("Branch name")).toHaveValue(expected);
  await branch.getByRole("button", { name: "Create" }).click();
  await expect(git.getByRole("link", { name: `Branch ${expected}` })).toBeVisible();
  const branches = await (await page.request.get(`${fakegit}/branches`)).json() as Record<string, string>;
  expect(branches[expected]).toBe("a".repeat(40));
});

test("plan a milestone, assign an issue, release it and read the notes (B04)", async ({ page }) => {
  const { org, project } = await signIn(page);
  await page.goto(`/?org=${org}&settings=projects&item=${project}`);
  const panel = page.getByRole("region", { name: "Milestones" });
  await panel.getByRole("button", { name: "New milestone" }).click();
  const dialog = page.getByRole("dialog", { name: "New milestone" });
  await dialog.getByLabel("Milestone name").fill("Release 1");
  await dialog.getByLabel("Target date").fill("2027-03-31");
  await dialog.getByRole("button", { name: "Create milestone" }).click();
  const item = panel.getByRole("listitem", { name: "Release 1" });
  await expect(item).toContainText("Due 2027-03-31");

  const issue = await createIssue(page, org, project, "Milestone *journey*");
  await page.goto(`/?org=${org}&project=${project}&issue=${issue.id}`);
  const detail = page.getByRole("complementary", { name: /Milestone \*journey\*/u });
  await detail.getByLabel("Milestone").selectOption({ label: "Release 1" });
  await detail.getByRole("button", { name: "Save changes" }).click();
  await expect(detail.getByRole("button", { name: "Save changes" })).toBeDisabled();

  await page.goto(`/?org=${org}&project=${project}`);
  await page.getByRole("region", { name: "Issues" }).getByRole("combobox", { name: "Milestone", exact: true }).selectOption({ label: "Release 1" });
  await expect(page.getByText("1 issues")).toBeVisible();

  await page.goto(`/?org=${org}&settings=projects&item=${project}`);
  await expect(item).toContainText("0 of 1 done");
  await item.getByRole("button", { name: "Release…" }).click();
  const release = page.getByRole("dialog", { name: "Release Release 1" });
  await expect(release).toContainText("1 issue is not done");
  await release.getByLabel("Release name (optional, for example a version)").fill("v1.0.0");
  await release.getByRole("button", { name: "Release" }).click();
  const released = panel.getByRole("listitem", { name: "Release 1" });
  await expect(released).toContainText("Released");
  await released.getByRole("button", { name: "Release notes" }).click();
  const notes = page.getByRole("dialog", { name: "Release notes: Release 1" });
  await expect(notes.getByLabel("Release notes in Markdown")).toContainText("# v1.0.0 (Release 1)");
  await expect(notes.getByLabel("Release notes in Markdown")).toContainText(`- ${issue.key} Milestone \\*journey\\*`);
});
