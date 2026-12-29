import { readFile } from "node:fs/promises";
import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Page } from "@playwright/test";
import { base, login, requiredEnv } from "./helpers.ts";

// v0.3 journeys (docs/15-v0.3.md). Runs after the v0.2 journeys.
test.describe.configure({ mode: "serial" });

const fakegit = requiredEnv("SCHOTY_E2E_FAKEGIT");
const sha = "b".repeat(40);

async function starter(page: Page) {
  const workspaces = await (await page.request.get("/api/v4/workspaces")).json() as { items: { id: string }[] };
  for (const workspace of workspaces.items) {
    const projects = await (await page.request.get(`/api/v4/workspaces/${workspace.id}/projects`)).json() as { items: { id: string; key: string }[] };
    const project = projects.items.find((item) => item.key === "START");
    if (project) return { workspace: workspace.id, project: project.id };
  }
  throw new Error("starter workspace not found");
}

async function createIssue(page: Page, workspace: string, project: string, title: string, priority?: string) {
  const response = await page.request.post(`/api/v4/workspaces/${workspace}/issues`, {
    headers: { Origin: base, "Idempotency-Key": crypto.randomUUID() }, data: { projectId: project, title, ...(priority && { priority }) } });
  expect(response.status()).toBe(201);
  return await response.json() as { id: string; key: string; version: number };
}

async function signIn(page: Page) {
  await page.goto("/login");
  await login(page);
  await expect(page.getByRole("button", { name: "Account: Workspace Owner" })).toBeVisible();
  return starter(page);
}

test("connect a private Git host, see checks, and create a branch (B02, B03, B05)", async ({ page }) => {
  const { workspace, project } = await signIn(page);
  await page.goto(`/?workspace=${workspace}&settings=github`);
  const form = page.getByRole("group", { name: "New connection" });
  await form.getByLabel("Token (read-only Contents, Pull requests, Commit statuses)").fill("fakegit-token");
  await form.getByLabel("API URL (GitHub Enterprise Server only)").fill("https://fakegit:8443");
  await form.getByRole("button", { name: "Create connection" }).click();
  await expect(page.getByRole("region", { name: "Settings" }).getByRole("status")).toContainText("Connection created");
  await page.getByRole("button", { name: "Done" }).click();
  await page.getByLabel("Repository (owner/name, or group/subgroup/project on GitLab)").fill("acme/widgets");
  await page.getByRole("button", { name: "Add repository" }).click();
  await page.getByRole("button", { name: "Choose projects… for acme/widgets" }).click();
  await page.getByRole("checkbox", { name: "Link acme/widgets to Starter" }).click();
  await expect(page.getByRole("checkbox", { name: "Link acme/widgets to Starter" })).toBeChecked();
  await page.keyboard.press("Escape");

  await page.getByRole("button", { name: "Allow branches…" }).click();
  await page.getByRole("checkbox", { name: "Contributors can create branches from an issue" }).check();
  await page.getByLabel("Branch name template").fill("{type}/{key}-{title}");
  await page.getByRole("button", { name: "Save branch settings" }).click();
  await expect(page.getByText("Creates branches as {type}/{key}-{title}")).toBeVisible();

  const issue = await createIssue(page, workspace, project, "Checkout: retry payments");
  for (const [context, state] of [["unit", "success"], ["e2e", "failure"]]) {
    expect((await page.request.post(`${fakegit}/statuses`, { data: { sha, context, state } })).status()).toBe(204);
  }
  expect((await page.request.post(`${fakegit}/pulls`, { data: { number: 5, title: `${issue.key} retry payments`, ref: "retry", sha } })).status()).toBe(204);
  await page.goto(`/?workspace=${workspace}&project=${project}&tab=issues&issue=${issue.id}`);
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
  const { workspace, project } = await signIn(page);
  await page.goto(`/?workspace=${workspace}&settings=projects&item=${project}`);
  await page.getByRole("navigation", { name: "Project settings" }).getByRole("link", { name: "Milestones", exact: true }).click();
  const panel = page.getByRole("region", { name: "Milestones" });
  await panel.getByRole("button", { name: "New milestone" }).click();
  const dialog = page.getByRole("dialog", { name: "New milestone" });
  await dialog.getByLabel("Milestone name").fill("Release 1");
  await dialog.getByLabel("Target date").fill("2027-03-31");
  await dialog.getByRole("button", { name: "Create milestone" }).click();
  const item = panel.getByRole("listitem", { name: "Release 1" });
  await expect(item).toContainText("Due Mar 31, 2027");
  // Refused values name the field in the form's words; names are unique in any letter case (QA A08-5, A08-6).
  await panel.getByRole("button", { name: "New milestone" }).click();
  await dialog.getByLabel("Milestone name").fill("release 1");
  await dialog.getByRole("button", { name: "Create milestone" }).click();
  await expect(dialog.getByRole("alert")).toHaveText("This project already has a milestone with that name.");
  await dialog.getByLabel("Milestone name").fill("Backwards");
  await dialog.getByLabel("Start date").fill("2027-02-01");
  await dialog.getByLabel("Target date").fill("2027-01-01");
  await dialog.getByRole("button", { name: "Create milestone" }).click();
  await expect(dialog.getByRole("alert")).toHaveText("Target date is before the start date.");
  await dialog.getByRole("button", { name: "Close" }).click();

  const issue = await createIssue(page, workspace, project, "Milestone *journey*");
  await page.goto(`/?workspace=${workspace}&project=${project}&tab=issues&issue=${issue.id}`);
  const detail = page.getByRole("region", { name: /Milestone \*journey\*/u });
  // The milestone saves when it is picked.
  await detail.getByRole("button", { name: /^Milestone / }).click();
  await page.getByRole("dialog", { name: "Milestone" }).getByRole("option", { name: "Release 1" }).click();
  await expect(detail.getByRole("button", { name: "Milestone Release 1" })).toBeVisible();
  await expect.poll(async () => (await (await page.request.get(`/api/v4/workspaces/${workspace}/issues/${issue.id}`)).json() as { milestoneId?: string }).milestoneId)
    .toBeTruthy();

  await page.goto(`/?workspace=${workspace}&project=${project}&tab=issues`);
  // The milestone filter is a chip of the filter bar (V12-2).
  await page.getByRole("region", { name: "Issues" }).getByRole("button", { name: "Filter", exact: true }).click();
  await page.getByRole("dialog", { name: "Add a filter" }).getByRole("button", { name: "Milestone", exact: true }).click();
  await page.getByRole("dialog", { name: "Filter by Milestone" }).getByRole("option", { name: "Release 1", exact: true }).click();
  await expect(page.getByText("1 issue", { exact: true })).toBeVisible();

  await page.goto(`/?workspace=${workspace}&settings=projects&item=${project}`);
  await page.getByRole("navigation", { name: "Project settings" }).getByRole("link", { name: "Milestones", exact: true }).click();
  await expect(item).toContainText("0 of 1 done");
  await item.getByRole("button", { name: "Release…" }).click();
  const release = page.getByRole("dialog", { name: "Release Release 1" });
  await expect(release).toContainText("1 issue is not done");
  await release.getByLabel("Release name (optional, for example a version)").fill("v1.0.0");
  await release.getByRole("button", { name: "Release" }).click();
  const released = panel.getByRole("listitem", { name: "Release 1" });
  await expect(released).toContainText("Released");
  await released.getByRole("button", { name: "Release notes" }).click();
  const notes = page.getByRole("dialog", { name: "Release notes: v1.0.0 (Release 1)" });
  await expect(notes.getByLabel("Release notes in Markdown")).toContainText("# v1.0.0 (Release 1)");
  await expect(notes.getByLabel("Release notes in Markdown")).toContainText(`- ${issue.key} Milestone \\*journey\\*`);
  await page.keyboard.press("Escape");
  // The release date reads like the other dates on the page, and the milestone links to its issues (QA A08-10, A17-8).
  await expect(released).toContainText(/Released [A-Z][a-z]{2} \d{1,2}, \d{4}/u);
  // The position is on the visible text: Playwright otherwise aims at the link's one-pixel hidden words, which can lie above its line.
  await released.getByRole("link", { name: "Issues in v1.0.0", exact: true }).click({ position: { x: 8, y: 8 } });
  await expect(page.getByRole("group", { name: "Filters" })).toContainText("Milestone: Release 1");
  await expect(page.getByText("1 issue", { exact: true })).toBeVisible();
});

test("build, publish and dry run an automation, see it run, and export it (B06, B07, B08)", async ({ page }) => {
  const { workspace, project } = await signIn(page);
  await page.goto(`/?workspace=${workspace}&settings=projects&item=${project}`);
  await page.getByRole("navigation", { name: "Project settings" }).getByRole("link", { name: "Automations", exact: true }).click();
  const panel = page.getByRole("region", { name: "Automations" });
  await panel.getByLabel("New rule name").fill("Escalate urgent");
  await panel.getByRole("button", { name: "Create rule" }).click();
  const settings = panel.getByRole("region", { name: "Step settings" });
  // Built entirely from the side panel: trigger is selected, add a condition after it,
  // then an action after the condition (its true branch).
  // Steps are data: the step picker is a searchable list (Laws of UX: choice overload); its button carries the value.
  const step = settings.getByRole("combobox", { name: "Selected step" });
  await settings.getByRole("button", { name: "Add condition" }).click();
  await expect(step).toHaveAttribute("data-value", "if1");
  await settings.getByRole("button", { name: "Add action" }).click();
  await expect(step).toHaveAttribute("data-value", "do1");
  await settings.getByRole("textbox", { name: "Comment", exact: true }).fill("Escalated by automation");
  await step.click();
  await page.getByRole("listbox").getByRole("option", { name: /^Step 1: /u }).click();
  await expect(settings.getByRole("group", { name: "Next steps" })).toContainText("If true: Step 2: Add comment");
  await panel.getByRole("button", { name: "Save draft" }).click();
  await expect(panel.getByRole("button", { name: "Publish" })).toBeEnabled();
  await panel.getByRole("button", { name: "Publish" }).click();
  await expect(panel.getByRole("listitem", { name: "Escalate urgent" })).toContainText("version 1");
  await panel.getByRole("button", { name: "Enable" }).click();
  await expect(panel.getByRole("listitem", { name: "Escalate urgent" })).toContainText("Enabled");

  const result = await new AxeBuilder({ page }).include(".automation-editor").withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"]).analyze();
  expect(result.violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(" ")).join(", ")}`)).toEqual([]);

  const urgent = await createIssue(page, workspace, project, "Database down", "urgent");
  const calm = await createIssue(page, workspace, project, "Button color");
  await panel.getByLabel("Issue key").fill(calm.key);
  await panel.getByRole("button", { name: "Dry run the saved draft" }).click();
  await expect(panel.getByRole("list", { name: "Dry run steps" })).toContainText(`The condition is false for ${calm.key}.`);
  await expect(panel.getByRole("table")).toContainText("Succeeded", { timeout: 15_000 });

  await page.goto(`/?workspace=${workspace}&project=${project}&tab=issues&issue=${urgent.id}`);
  await expect(page.getByRole("region", { name: "Activity" })).toContainText("Escalated by automation", { timeout: 15_000 });

  await page.goto(`/?workspace=${workspace}&settings=projects&item=${project}`);
  await page.getByRole("navigation", { name: "Project settings" }).getByRole("link", { name: "Automations", exact: true }).click();
  await panel.getByRole("listitem", { name: "Escalate urgent" }).getByRole("button", { name: "Open" }).click();
  const download = page.waitForEvent("download");
  // Export is rare: behind the rule's "…" (Laws of UX: Hick's law).
  await panel.getByRole("button", { name: "More actions for Escalate urgent" }).click();
  await page.getByRole("menuitem", { name: "Export" }).click();
  const file = await (await download).path();
  const exported = JSON.parse(await readFile(file, "utf8")) as { format: string; definition: { nodes: unknown[] } };
  expect(exported.format).toBe("schoty-automation/1");
  expect(exported.definition.nodes).toHaveLength(2);
  await panel.getByLabel("Import rule (JSON)").setInputFiles(file);
  await expect(panel.getByRole("listitem", { name: "Escalate urgent" })).toHaveCount(2);
});
