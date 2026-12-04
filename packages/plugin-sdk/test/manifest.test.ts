import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { validateConfig, validateManifest, type ConfigSchema } from "../src/index.ts";

interface Fixtures {
  valid: { name: string; manifest: unknown; normalizedEndpoint?: string }[];
  invalid: { name: string; field: string; manifest: unknown; serverOnly?: boolean }[];
  config: { schema: ConfigSchema; cases: { name: string; config: unknown; valid: boolean; field?: string }[] };
}
const fixtureText = readFileSync(new URL("../../api-contract/fixtures/plugin-manifests.json", import.meta.url), "utf8");
const fixtures = JSON.parse(fixtureText) as Fixtures;
// The same cases with every number kept as written (1.0 stays 1.0), for the raw-text path.
const json = JSON as unknown as { rawJSON(text: string): unknown };
const exact = JSON.parse(fixtureText, (_k, v: unknown, context?: { source?: string }) =>
  typeof v === "number" && context?.source !== undefined ? json.rawJSON(context.source) : v,
) as Fixtures;

// serverOnly cases (link origin, placeholders, IDNA look-alikes, required names, schema
// size) are checked here too, so none is skipped.
describe("manifest fixtures shared with the server", () => {
  it.each(fixtures.valid.map((c) => [c.name, c] as const))("valid: %s", (_, c) => {
    const result = validateManifest(c.manifest);
    expect(result).toMatchObject({ ok: true });
    if (result.ok && c.normalizedEndpoint) expect(result.value.endpoint).toBe(c.normalizedEndpoint);
    // The raw JSON text validates the same way.
    expect(validateManifest(JSON.stringify(c.manifest)).ok).toBe(true);
  });
  it.each(fixtures.invalid.map((c, i) => [c.name, c, i] as const))("invalid: %s", (_, c, i) => {
    const text = JSON.stringify(exact.invalid[i]?.manifest);
    expect(validateManifest(text)).toMatchObject({ ok: false, field: c.field });
    // A parsed value loses how numbers were written; it is checked when that changes nothing.
    if (text === JSON.stringify(c.manifest)) expect(validateManifest(c.manifest)).toMatchObject({ ok: false, field: c.field });
  });
  it.each(fixtures.config.cases.map((c) => [c.name, c] as const))("config: %s", (_, c) => {
    const result = validateConfig(fixtures.config.schema, c.config);
    expect(result.ok).toBe(c.valid);
    if (!result.ok) expect(result.field).toBe(c.field);
  });
});

describe("manifest normalization and limits", () => {
  const base = fixtures.valid.find((c) => c.name === "minimal")?.manifest as Record<string, unknown>;
  it("fills defaults like the server", () => {
    const result = validateManifest(base);
    expect(result.ok && result.value).toMatchObject({ description: "", events: [], links: [], configSchema: { properties: {} } });
  });
  it("refuses oversized raw text and non-objects", () => {
    expect(validateManifest(JSON.stringify({ ...base, description: "x".repeat(70000) }))).toMatchObject({ ok: false, field: "manifest", code: "too_large" });
    expect(validateManifest("[1]")).toMatchObject({ ok: false, field: "manifest" });
    expect(validateManifest("{")).toMatchObject({ ok: false, field: "manifest" });
  });
  it("normalizes host case and keeps IPv6 literals as written", () => {
    expect(validateManifest({ ...base, endpoint: "https://Hooks.EXAMPLE.org/h" })).toMatchObject({ ok: true, value: { endpoint: "https://hooks.example.org/h" } });
    expect(validateManifest({ ...base, endpoint: "https://[2001:db8::1]:8443/h" })).toMatchObject({ ok: true, value: { endpoint: "https://[2001:db8::1]:8443/h" } });
    expect(validateManifest({ ...base, endpoint: "https://192.0.2.1/h" })).toMatchObject({ ok: true });
    expect(validateManifest({ ...base, endpoint: "https://192.0.2.01/h" })).toMatchObject({ ok: false, field: "endpoint" });
  });
  it("keeps an explicit port and compares it", () => {
    const m = { ...base, endpoint: "https://h.example:443/x", links: [{ label: "L", url: "https://h.example/i/{issue}" }] };
    expect(validateManifest(m)).toMatchObject({ ok: false, field: "links[0].url", code: "other_origin" });
  });
});
