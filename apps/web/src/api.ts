import { createSchotyClient, type Problem } from "@schoty/sdk";

export const api = createSchotyClient({ cache: "no-store" });

export class APIError extends Error {
  readonly code: string | undefined;
  readonly status: number;
  readonly problem: Problem | undefined;
  constructor(response: Response, problem?: Problem) {
    // A 503 from a proxy in front of Schoty carries no problem body; it is still temporary.
    super(problem?.detail ?? problem?.title ?? (response.status === 503
      ? "Schoty is temporarily unavailable. Try again in a moment."
      : "The server could not complete the request."));
    this.code = problem?.code;
    this.status = response.status;
    this.problem = problem;
  }
}

/** Strong ETag for a resource version. */
export const versionTag = (version: number) => `"${String(version)}"`;

/** A fresh key per user action; the server deduplicates retries of the same action. */
export const requestKey = () => crypto.randomUUID();

export const problemCode = (error: unknown) => error instanceof APIError ? error.code : undefined;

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
    return "The passkey request was cancelled or timed out.";
  }
  return "Could not complete the request. Check your connection and try again.";
}

export function safeNext(value: string | null): string {
  if (!value?.startsWith("/") || /[\\\s]/u.test(value)) return "/";
  for (const char of value) { if (char.charCodeAt(0) < 32) return "/"; }
  try {
    const target = new URL(value, location.origin);
    if (target.origin === location.origin && ["/", "/authorize", "/account"].includes(target.pathname) && !target.hash) {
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
