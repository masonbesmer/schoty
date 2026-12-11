// Webhook signatures, payloads and replay protection (docs/18 V6-2, ADR 0053).
import { createHmac, timingSafeEqual } from "node:crypto";
import type { EventType } from "./manifest.ts";

export const ID_HEADER = "schoty-webhook-id";
export const TIMESTAMP_HEADER = "schoty-webhook-timestamp";
export const SIGNATURE_HEADER = "schoty-webhook-signature";

/** Deliveries whose timestamp is further than this from the receiver's clock are refused. */
export const DEFAULT_TOLERANCE_SECONDS = 300;

type Body = Uint8Array | string;

function hmac(secret: string, id: string, timestamp: string, body: Body): Buffer {
  return createHmac("sha256", secret).update(`${id}.${timestamp}.`).update(body).digest();
}

/** The Schoty-Webhook-Signature value: "v1=" + base64(HMAC-SHA256(secret, id.timestamp.body)). */
export function signWebhook(secret: string, id: string, timestamp: string, body: Body): string {
  return "v1=" + hmac(secret, id, timestamp, body).toString("base64");
}

export class WebhookVerificationError extends Error {
  readonly reason: "missing_headers" | "invalid_timestamp" | "stale_timestamp" | "invalid_signature";
  constructor(reason: WebhookVerificationError["reason"]) {
    super(`webhook refused: ${reason}`);
    this.name = "WebhookVerificationError";
    this.reason = reason;
  }
}

export type WebhookHeaders = Headers | Record<string, string | string[] | undefined>;

function header(headers: WebhookHeaders, name: string): string | undefined {
  if (headers instanceof Headers) return headers.get(name) ?? undefined;
  const entry = Object.entries(headers).find(([k]) => k.toLowerCase() === name)?.[1];
  return Array.isArray(entry) ? entry.join(" ") : entry;
}

export interface VerifyOptions {
  /** The install's webhook secret (schoty_whs_…); the HMAC key is its UTF-8 bytes. */
  secret: string;
  headers: WebhookHeaders;
  /** The exact raw request body. Re-serialized JSON will not verify. */
  body: Body;
  /** Current time in milliseconds; defaults to Date.now(). */
  now?: number;
  toleranceSeconds?: number;
}

/**
 * Verifies a delivery's signature and timestamp. The signature header may carry several
 * space- or comma-separated values; any "v1=" value that matches is accepted (compared
 * in constant time). Throws WebhookVerificationError; returns the delivery id and time.
 */
export function verifyWebhook(options: VerifyOptions): { id: string; timestamp: number } {
  const id = header(options.headers, ID_HEADER);
  const timestamp = header(options.headers, TIMESTAMP_HEADER);
  const signature = header(options.headers, SIGNATURE_HEADER);
  if (!id || !timestamp || !signature) throw new WebhookVerificationError("missing_headers");
  if (!/^\d{1,15}$/.test(timestamp)) throw new WebhookVerificationError("invalid_timestamp");
  const seconds = Number(timestamp);
  const now = (options.now ?? Date.now()) / 1000;
  const tolerance = options.toleranceSeconds ?? DEFAULT_TOLERANCE_SECONDS;
  if (!Number.isFinite(now) || !Number.isFinite(tolerance) || tolerance < 0) throw new RangeError("now and toleranceSeconds must be finite, tolerance >= 0");
  if (Math.abs(now - seconds) > tolerance) {
    throw new WebhookVerificationError("stale_timestamp");
  }
  // Compared as base64 text, so only the canonical encoding matches.
  const expected = Buffer.from(signWebhook(options.secret, id, timestamp, options.body));
  const matched = signature
    .split(/[\s,]+/)
    .map((v) => Buffer.from(v))
    .some((given) => given.length === expected.length && timingSafeEqual(given, expected));
  if (!matched) throw new WebhookVerificationError("invalid_signature");
  return { id, timestamp: seconds };
}

interface EventBase<T extends EventType> {
  /** The delivery id, equal to the Schoty-Webhook-Id header and the same on every attempt. */
  id: string;
  type: T;
  occurredAt: string;
  workspace: string;
}
export type IssueEvent = EventBase<"issue.created" | "issue.updated" | "issue.transitioned" | "issue.deleted"> & {
  project: string;
  issue: string;
  comment: null;
};
export type CommentEvent = EventBase<"comment.created"> & { project: string; issue: string; comment: string };
export type PingEvent = EventBase<"plugin.ping"> & { project: null; issue: null; comment: null };
/** A webhook body. It carries IDs only: read anything else through the API with the install token. */
export type WebhookEvent = IssueEvent | CommentEvent | PingEvent;

/** Parses a verified body into a typed event; throws TypeError when the shape is wrong. */
export function parseWebhookEvent(body: Body): WebhookEvent {
  const v: unknown = JSON.parse(typeof body === "string" ? body : new TextDecoder().decode(body));
  if (typeof v !== "object" || v === null) throw new TypeError("webhook body is not an object");
  const e = v as Record<string, unknown>;
  const str = (k: string) => typeof e[k] === "string";
  const nil = (k: string) => e[k] === null;
  const base = str("id") && str("occurredAt") && str("workspace");
  const shaped =
    e.type === "plugin.ping"
      ? nil("project") && nil("issue") && nil("comment")
      : e.type === "comment.created"
        ? str("project") && str("issue") && str("comment")
        : ["issue.created", "issue.updated", "issue.transitioned", "issue.deleted"].includes(e.type as string) && str("project") && str("issue") && nil("comment");
  if (!base || !shaped) throw new TypeError("unexpected webhook body");
  return v as WebhookEvent;
}

/**
 * Tracks delivery ids so a captured delivery cannot be replayed and a delivery is handled
 * once. `begin` answers "new" (now in progress), "in_progress" (answer 503 so the server
 * retries later) or "done" (refuse). Keep the TTL at least twice the timestamp tolerance
 * (a delivery verifies for that long on either side of its timestamp). In-memory: one
 * process; share state (e.g. a database unique key) when running several.
 */
export class ReplayGuard {
  readonly #entries = new Map<string, { done: boolean; expires: number }>();
  readonly #ttlMs: number;
  constructor(ttlMs = 2 * DEFAULT_TOLERANCE_SECONDS * 1000) {
    this.#ttlMs = ttlMs;
  }
  begin(id: string, now = Date.now()): "new" | "in_progress" | "done" {
    for (const [k, entry] of this.#entries) {
      if (entry.expires > now) break; // insertion order is expiry order
      this.#entries.delete(k);
    }
    const entry = this.#entries.get(id);
    if (entry) return entry.done ? "done" : "in_progress";
    this.#entries.set(id, { done: false, expires: now + this.#ttlMs });
    return "new";
  }
  /** Marks id handled; later deliveries with it are "done" for the TTL. */
  complete(id: string, now = Date.now()): void {
    this.#entries.delete(id);
    this.#entries.set(id, { done: true, expires: now + this.#ttlMs });
  }
  /** Forgets id, so the server's retry of a delivery that failed here is accepted. */
  forget(id: string): void {
    this.#entries.delete(id);
  }
}
