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
  if (Math.abs(now - seconds) > (options.toleranceSeconds ?? DEFAULT_TOLERANCE_SECONDS)) {
    throw new WebhookVerificationError("stale_timestamp");
  }
  const expected = hmac(options.secret, id, timestamp, options.body);
  const matched = signature
    .split(/[\s,]+/)
    .filter((v) => v.startsWith("v1="))
    .some((v) => {
      const given = Buffer.from(v.slice(3), "base64");
      return given.length === expected.length && timingSafeEqual(given, expected);
    });
  if (!matched) throw new WebhookVerificationError("invalid_signature");
  return { id, timestamp: seconds };
}

interface EventBase<T extends EventType> {
  /** The delivery id, equal to the Schoty-Webhook-Id header and the same on every attempt. */
  id: string;
  type: T;
  occurredAt: string;
  org: string;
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
  const base = str("id") && str("occurredAt") && str("org");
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
 * Remembers delivery ids for a while so a captured delivery cannot be replayed. Keep the
 * TTL at least twice the timestamp tolerance (a delivery verifies for that long on either
 * side of its timestamp). In-memory: one process; share state (e.g. a database unique key)
 * when running several.
 */
export class ReplayGuard {
  readonly #seen = new Map<string, number>();
  readonly #ttlMs: number;
  constructor(ttlMs = 2 * DEFAULT_TOLERANCE_SECONDS * 1000) {
    this.#ttlMs = ttlMs;
  }
  /** Records id; false when it was already seen within the TTL. */
  check(id: string, now = Date.now()): boolean {
    for (const [k, expires] of this.#seen) {
      if (expires > now) break; // insertion order is expiry order
      this.#seen.delete(k);
    }
    if (this.#seen.has(id)) return false;
    this.#seen.set(id, now + this.#ttlMs);
    return true;
  }
  /** Forgets id, so the server's retry of a delivery that failed here is accepted. */
  forget(id: string): void {
    this.#seen.delete(id);
  }
}
