import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { parseWebhookEvent, ReplayGuard, signWebhook, verifyWebhook, WebhookVerificationError } from "../src/index.ts";

interface Vector { name: string; secret: string; id: string; timestamp: string; body: string; signature: string }
const { vectors } = JSON.parse(readFileSync(new URL("../../api-contract/fixtures/webhook-signatures.json", import.meta.url), "utf8")) as { vectors: Vector[] };

function headers(v: Vector, signature = v.signature) {
  return { "Schoty-Webhook-Id": v.id, "Schoty-Webhook-Timestamp": v.timestamp, "Schoty-Webhook-Signature": signature };
}
const at = (v: Vector, offsetSeconds = 0) => (Number(v.timestamp) + offsetSeconds) * 1000;

function reason(f: () => unknown) {
  try {
    f();
  } catch (e) {
    if (e instanceof WebhookVerificationError) return e.reason;
    throw e;
  }
  return "accepted";
}

describe("signature vectors shared with the server", () => {
  it.each(vectors.map((v) => [v.name, v] as const))("%s", (_, v) => {
    expect(signWebhook(v.secret, v.id, v.timestamp, v.body)).toBe(v.signature);
    const bytes = new TextEncoder().encode(v.body);
    expect(verifyWebhook({ secret: v.secret, headers: headers(v), body: bytes, now: at(v) })).toEqual({ id: v.id, timestamp: Number(v.timestamp) });
    expect(verifyWebhook({ secret: v.secret, headers: new Headers(headers(v)), body: v.body, now: at(v) }).id).toBe(v.id);
  });
});

describe("verifyWebhook refusals", () => {
  const v = vectors[0] as Vector;
  const verify = (h: Record<string, string>, options: { body?: string; now?: number; secret?: string } = {}) => () =>
    verifyWebhook({ secret: options.secret ?? v.secret, headers: h, body: options.body ?? v.body, now: options.now ?? at(v) });
  it("needs all three headers", () => {
    expect(reason(verify({}))).toBe("missing_headers");
    expect(reason(verify({ ...headers(v), "Schoty-Webhook-Signature": "" }))).toBe("missing_headers");
  });
  it("refuses wrong secret, tampered body, id or timestamp", () => {
    expect(reason(verify(headers(v), { secret: "other" }))).toBe("invalid_signature");
    expect(reason(verify(headers(v), { body: v.body + " " }))).toBe("invalid_signature");
    expect(reason(verify({ ...headers(v), "Schoty-Webhook-Id": "x" }))).toBe("invalid_signature");
    expect(reason(verify({ ...headers(v), "Schoty-Webhook-Timestamp": String(Number(v.timestamp) + 1) }))).toBe("invalid_signature");
    expect(reason(verify(headers(v, "v2=" + v.signature.slice(3))))).toBe("invalid_signature");
    expect(reason(verify(headers(v, "v1=AAAA")))).toBe("invalid_signature");
  });
  it("refuses a non-canonical base64 encoding of the right MAC", () => {
    const b64 = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    const sig = v.signature;
    const last = sig.length - 2; // final data character before "="; its low 2 bits are unused
    const variant = sig.slice(0, last) + b64.charAt(b64.indexOf(sig.charAt(last)) ^ 1) + sig.slice(last + 1);
    expect(Buffer.from(variant.slice(3), "base64").equals(Buffer.from(sig.slice(3), "base64"))).toBe(true);
    expect(reason(verify(headers(v, variant)))).toBe("invalid_signature");
  });
  it("fails closed on a NaN clock or tolerance", () => {
    const call = (now: number, toleranceSeconds?: number) => () =>
      verifyWebhook({ secret: v.secret, headers: headers(v), body: v.body, now, ...(toleranceSeconds === undefined ? {} : { toleranceSeconds }) });
    expect(call(Number.NaN)).toThrow(RangeError);
    expect(call(at(v), Number.NaN)).toThrow(RangeError);
    expect(call(at(v), -1)).toThrow(RangeError);
  });
  it("accepts any matching v1 value among several", () => {
    expect(reason(verify(headers(v, `v1=AAAA ${v.signature}`)))).toBe("accepted");
    expect(reason(verify(headers(v, `${v.signature}, v1=AAAA`)))).toBe("accepted");
  });
  it("refuses timestamps outside five minutes either way, and malformed ones", () => {
    expect(reason(verify(headers(v), { now: at(v, 300) }))).toBe("accepted");
    expect(reason(verify(headers(v), { now: at(v, -300) }))).toBe("accepted");
    expect(reason(verify(headers(v), { now: at(v, 301) }))).toBe("stale_timestamp");
    expect(reason(verify(headers(v), { now: at(v, -301) }))).toBe("stale_timestamp");
    expect(reason(verify({ ...headers(v), "Schoty-Webhook-Timestamp": "1e9" }))).toBe("invalid_timestamp");
  });
});

describe("parseWebhookEvent", () => {
  it("types the shared vectors' bodies", () => {
    expect(parseWebhookEvent((vectors[0] as Vector).body)).toMatchObject({ type: "issue.created", comment: null });
    expect(parseWebhookEvent((vectors[1] as Vector).body)).toMatchObject({ type: "plugin.ping", project: null });
  });
  it("refuses unknown types and wrong shapes", () => {
    const e = { id: "i", occurredAt: "t", workspace: "o", project: "p", issue: "x", comment: null };
    expect(() => parseWebhookEvent(JSON.stringify({ ...e, type: "issue.exploded" }))).toThrow(TypeError);
    expect(() => parseWebhookEvent(JSON.stringify({ ...e, type: "comment.created" }))).toThrow(TypeError);
    expect(() => parseWebhookEvent(JSON.stringify({ ...e, type: "plugin.ping" }))).toThrow(TypeError);
    expect(() => parseWebhookEvent("null")).toThrow(TypeError);
  });
});

describe("ReplayGuard", () => {
  it("separates in-progress from done, expires after the TTL, and forgets on request", () => {
    const guard = new ReplayGuard(1000);
    expect(guard.begin("a", 0)).toBe("new");
    expect(guard.begin("a", 10)).toBe("in_progress");
    guard.complete("a", 20);
    expect(guard.begin("a", 1019)).toBe("done");
    expect(guard.begin("a", 1020)).toBe("new");
    guard.forget("a");
    expect(guard.begin("a", 1021)).toBe("new");
  });
});
