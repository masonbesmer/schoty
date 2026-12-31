import { expect, test, type Page } from "@playwright/test";
import { base, login } from "./helpers.ts";

// QA run f275947 (2026-12-22), fix agent server: a discussion opens at its end and the comment just posted is there
// (P13-001), a title with characters that reorder text is refused in words (P25-001), typed dates and Issues counts
// (P11-016, P07-013), a guest reads no names but their own (P17-002), and the inbox counts the chosen kind (P28-002).
test.describe.configure({ mode: "serial", timeout: 120_000 });

const run = Date.now().toString(36).slice(-6);
const memberPassword = "qa5 server member fixture password";

async function call<T>(page: Page, method: "GET" | "POST" | "PATCH", path: string, body?: object, status = 200, headers: Record<string, string> = {}): Promise<T> {
  const response = await page.request.fetch(`/api/v4${path}`, {
    method, headers: { Origin: base, ...(method === "POST" && { "Idempotency-Key": crypto.randomUUID() }), ...headers }, ...(body && { data: body }),
  });
  expect(response.status(), `${method} ${path}: ${await response.text()}`).toBe(status);
  return await response.json() as T;
}

type Issue = { id: string; key: string; version: number };
const doc = (...content: object[]) => ({ type: "doc", schemaVersion: 1, content: [{ type: "paragraph", content }] });
const text = (value: string) => ({ type: "text", text: value });

let workspace = "", project = "", owner = "";

async function setup(page: Page) {
  await page.goto("/login");
  await login(page);
  await expect(page.getByRole("button", { name: /^Account: / }).first()).toBeAttached();
  if (project) return;
  const workspaces = (await call<{ items: { id: string; slug: string }[] }>(page, "GET", "/workspaces")).items;
  workspace = workspaces.find((item) => item.slug === "workspace")?.id ?? workspaces[0]?.id ?? "";
  owner = (await call<{ displayName: string }>(page, "GET", "/me")).displayName;
  project = (await call<{ id: string }>(page, "POST", `/workspaces/${workspace}/projects`,
    { slug: `s5-${run}`, key: `S${run.toUpperCase()}`, name: `S5 ${run}`, visibility: "private" }, 201)).id;
}
const issue = (page: Page, title: string, extra: object = {}) => call<Issue>(page, "POST", `/workspaces/${workspace}/issues`, { projectId: project, title, ...extra }, 201);

test("P13-001: a long discussion shows its end, a new comment appears, and older ones load back", async ({ page }) => {
  await setup(page);
  const long = await issue(page, `Long talk ${run}`);
  const ids: string[] = [];
  for (let at = 1; at <= 60; at++) {
    ids.push((await call<{ id: string }>(page, "POST", `/workspaces/${workspace}/issues/${long.id}/comments`, { body: doc(text(`Remark ${String(at)}.`)) }, 201, { "If-Match": "\"1\"" })).id);
  }
  await page.goto(`/?workspace=${workspace}&project=${project}&issue=${long.key}`);
  const list = page.locator(".activity-list");
  await expect(list.getByText("Remark 60.")).toBeVisible({ timeout: 20_000 });
  await expect(list.getByText("Remark 1.", { exact: true })).toHaveCount(0);

  const box = page.getByRole("textbox", { name: "Add a comment" });
  await box.click();
  await box.fill(`The latest word ${run}`);
  await page.keyboard.press("Enter");
  await expect(list.locator(":scope > .comment").first()).toContainText(`The latest word ${run}`);

  // The count comes from the server (ADR 0210): 61 comments and the issue's creation, 50 comments shown.
  await expect(page.locator(".activity-more")).toContainText("The latest 50 of 62 shown.");
  await page.getByRole("button", { name: "Show 12 older entries" }).click();
  await expect(list.getByText("Remark 1.", { exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: /^Show (\d+ )?older/u })).toHaveCount(0);
  // The button is gone; focus is on the first entry it loaded, not on the page.
  await expect.poll(() => page.evaluate(() => document.activeElement?.closest(".activity-list") !== null && document.activeElement !== document.body)).toBe(true);

  // A link to a comment older than the first page loads back to it.
  await page.goto(`/?workspace=${workspace}&project=${project}&issue=${long.key}#comment-${ids[1] ?? ""}`);
  await expect(page.locator(`#comment-${ids[1] ?? ""}`)).toBeVisible({ timeout: 20_000 });
});

test("P25-001, P07-013: a title that reorders its text is refused in words; the Issues page counts every issue", async ({ page }) => {
  await setup(page);
  await issue(page, `Plain ${run}`);
  await page.goto(`/?workspace=${workspace}&project=${project}&tab=issues`);
  await expect(page.locator(".view-count")).toHaveText("2 issues");
  await page.getByRole("button", { name: "New issue", exact: true }).last().click();
  const dialog = page.getByRole("dialog", { name: /New issue/u });
  await dialog.getByRole("textbox", { name: /title/iu }).fill("photo ‮gnp.exe");
  await dialog.getByRole("button", { name: /^Create/u }).last().click();
  await expect(dialog.getByRole("alert")).toContainText("hidden character that changes the direction of the text");
  // Right-to-left text and joined emoji are ordinary titles.
  const kept = "שלום 👩‍👩‍👧";
  expect((await issue(page, kept) as unknown as { title: string }).title).toBe(kept);
});

test("P17-002, P28-002: a guest reads no names but their own, and a kind's count is that kind's", async ({ page, browser }) => {
  await setup(page);
  const email = `s5-${run}@example.test`;
  const invite = await call<{ token: string }>(page, "POST", `/workspaces/${workspace}/invites`, { email, role: "guest" }, 201);
  const guest = await browser.newPage({ baseURL: base });
  try {
    await call(guest, "POST", `/workspaces/${workspace}/invites/redeem`, { token: invite.token, displayName: `Gina ${run}`, password: memberPassword }, 201);
    const id = (await call<{ id: string }>(guest, "GET", "/me")).id;
    const tag = (await page.request.get(`/api/v4/workspaces/${workspace}/projects/${project}`)).headers().etag ?? "";
    await call(page, "POST", `/workspaces/${workspace}/projects/${project}/grants`, { userId: id, role: "guest-commenter" }, 201, { "If-Match": tag });
    const shared = await issue(page, `Shared ${run}`);
    const comments = `/workspaces/${workspace}/issues/${shared.id}/comments`;
    await call(page, "POST", comments, { body: doc({ type: "mention", attrs: { id, label: "x" } }, text(" please look.")) }, 201, { "If-Match": "\"1\"" });
    await guest.goto(`/?workspace=${workspace}&project=${project}&issue=${shared.key}`);
    const activity = guest.locator(".activity");
    await expect(activity.locator(".comment")).toContainText("Name not shown");
    await expect(activity.locator(".comment")).toContainText(`@Gina ${run} please look.`);
    await expect(guest.locator("body")).not.toContainText(owner);

    await guest.goto(`/?workspace=${workspace}&page=inbox`);
    await expect(guest.locator(".plan-summary")).toContainText("1 unread");
    await guest.getByRole("combobox", { name: "Kind" }).click();
    await guest.getByRole("option", { name: "Comments" }).click();
    await expect(guest.locator(".plan-summary")).toContainText("Nothing unread");
    await expect(guest.getByText("Nothing unread in", { exact: false }).last()).toBeVisible();
    await expect(guest.getByText("You’re all caught up.")).toHaveCount(0);
  } finally {
    await guest.close().catch(() => undefined);
  }
});
