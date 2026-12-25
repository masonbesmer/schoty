import { createSchotyClient, type Problem } from "@schoty/sdk";
import { endSession, endsSession } from "./session.ts";

export const api = createSchotyClient({ cache: "no-store" });
// A data request refused because the session ended switches the tab to the "session ended" screen (A01-1).
api.use({
  async onResponse({ request, response }) {
    if (response.status !== 401) return undefined;
    const code = await response.clone().json().then((body: { code?: unknown }) => typeof body.code === "string" ? body.code : undefined, () => undefined);
    if (endsSession(new URL(request.url, location.origin).pathname, response.status, code)) endSession();
    return undefined;
  },
});

/** Field names as people read them, where turning the camelCase name into words is not enough. */
const fieldNames: Record<string, string> = {
  parentId: "Parent", issueId: "Issue", issueIds: "Issues", assigneeIds: "Assignees", labelIds: "Labels", milestoneId: "Milestone", runAs: "Run as",
  limitMinor: "Cost limit", limitTokens: "Token limit", baseUrl: "Base URL", "definition.statuses": "Statuses",
  dueOffsetDays: "Due date", startOffsetDays: "Start date", options: "Choices", expiresAt: "Expiry date", timeZone: "Time zone", toStatus: "Target status", transitionId: "Transition",
};
/** Why the server refused a field, by its code (FieldError.code), as the end of a sentence about the field. */
const fieldReasons: Record<string, string> = {
  required: "is required", too_long: "is too long", too_large: "is too large", too_many: "has too many values", too_many_values: "has too many values",
  invalid: "is not valid", invalid_date: "is not a valid date", invalid_time: "is not a valid time", invalid_title: "is not a valid title",
  invalid_time_zone: "is not a known time zone (use a name such as Europe/Berlin)", invalid_rule: "is not a valid rule",
  invalid_range: "is not a valid range", invalid_name: "is empty, too long or uses characters a name cannot have", invalid_document: "is not valid text", out_of_range: "is out of range",
  before_start_date: "is before the start date", self_relation: "cannot be the issue itself",
  parent_project_mismatch: "must be an issue in the same project", other_project: "belongs to another project", milestone_closed: "is closed",
  not_found: "was not found or is not readable", not_allowed: "is not allowed", no_project_access: "has no access to this project",
  immutable: "cannot be changed", disabled: "is turned off", empty_patch: "has no changes",
  not_applicable: "is not used on this issue’s type or is inactive",
};
/** "dueDate" as "Due date", "agentProfileId" as "Agent profile"; "customFields.<id>" as "A custom field" (A07b-1). */
const fieldName = (field: string) => fieldNames[field] ?? (field.startsWith("customFields.") ? "A custom field" : undefined) ??
  (field.replace(/Ids?$/u, "").replace(/([a-z0-9])([A-Z])/gu, "$1 $2").toLowerCase().replace(/^./u, (first) => first.toUpperCase()) || field);

/**
 * What a refusal says to people: each refused field and why ("Due date is before the start date."), or else the
 * problem's detail or title (A04-4). Every form shows errors through this, so all of them name the field.
 */
export function problemText(problem: Problem | undefined): string | undefined {
  // A message that already starts with the field's name needs no second one ("Maximum: Maximum must…", P18-019).
  const named = (name: string, text: string) => text.toLowerCase().startsWith(name.toLowerCase()) ? text : `${name}: ${text}`;
  const fields = (problem?.fieldErrors ?? []).map((item) => item.message
    ? named(fieldName(item.field), item.message.replace(/\.?$/u, "."))
    : `${fieldName(item.field)} ${fieldReasons[item.code] ?? `was refused (${item.code})`}.`);
  return fields.length > 0 ? fields.join(" ") : problem?.detail ?? problem?.title;
}

const staleText = "This changed since it was shown here, in another tab or by someone else, so nothing was saved. Copy what you typed, then close it and open it again to see the latest.";

export class APIError extends Error {
  readonly code: string | undefined;
  readonly status: number;
  readonly problem: Problem | undefined;
  /** Seconds the server asks to wait before trying again (Retry-After), when it says so. */
  readonly retryAfter: number | undefined;
  constructor(response: Response, problem?: Problem) {
    // A 503 from a proxy in front of Schoty carries no problem body; it is still temporary.
    // The server only knows that the version is stale; here typed text is at stake too (P10-008).
    super((response.status === 412 && problem?.code === "stale_version" ? staleText : problemText(problem)) ?? (response.status === 503
      ? "Schoty is temporarily unavailable. Try again in a moment."
      : "The server could not complete the request."));
    this.code = problem?.code;
    this.status = response.status;
    this.problem = problem;
    const wait = Number(response.headers.get("Retry-After") ?? NaN);
    this.retryAfter = Number.isFinite(wait) && wait > 0 ? wait : undefined;
  }
}

/** Strong ETag for a resource version. */
export const versionTag = (version: number) => `"${String(version)}"`;

/**
 * Whether a request with this body may ask to outlive its page: the browser refuses `keepalive` bodies of 64 KiB together, counted
 * in bytes, so a longer text goes as an ordinary request.
 */
export const keepaliveFits = (body: unknown) => new TextEncoder().encode(JSON.stringify(body)).length <= 60_000;

/** A fresh key per user action; the server deduplicates retries of the same action. */
export const requestKey = () => crypto.randomUUID();

export const problemCode = (error: unknown) => error instanceof APIError ? error.code : undefined;

/** Whether the server refused the request as invalid (422): sending the same thing again is refused again, so the way on is to change it, not to "try again". */
export const isRefusal = (error: unknown) => error instanceof APIError && error.status === 422;

export function check(result: { response: Response; error?: Problem | undefined }) {
  if (!result.response.ok) throw new APIError(result.response, result.error);
}

export function data<T>(result: { response: Response; data?: T | undefined; error?: Problem | undefined }): T {
  check(result);
  if (result.data === undefined) throw new Error("The server returned no data.");
  return result.data;
}

export function message(error: unknown): string {
  if (error instanceof APIError) return error.message;
  // Plain errors carry text written for people; TypeError and others are transport or program faults.
  if (error instanceof Error && Object.getPrototypeOf(error) === Error.prototype) return error.message;
  if (error instanceof DOMException && (error.name === "NotAllowedError" || error.name === "AbortError")) {
    return "The passkey request was canceled or timed out.";
  }
  return "Could not complete the request. Check your connection and try again.";
}

export function safeNext(value: string | null): string {
  if (!value?.startsWith("/") || /[\\\s]/u.test(value)) return "/";
  for (const char of value) { if (char.charCodeAt(0) < 32) return "/"; }
  try {
    const target = new URL(value, location.origin);
    if (target.origin === location.origin && ["/", "/authorize", "/account", "/admin", "/invite", "/seed"].includes(target.pathname) && !target.hash) {
      return target.pathname + target.search;
    }
  } catch { /* Invalid address. */ }
  return "/";
}

export async function pages<T>(load: (cursor?: string) => Promise<{ items: T[]; nextCursor?: string }>): Promise<T[]> {
  const items: T[] = [];
  let cursor: string | undefined;
  do {
    const page = await load(cursor);
    items.push(...page.items);
    cursor = page.nextCursor;
  } while (cursor);
  return items;
}
