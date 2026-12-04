import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { validateConfig, validateManifest, type ConfigSchema } from "../src/index.ts";

interface Fixtures {
  valid: { name: string; manifest: unknown; normalizedEndpoint?: string }[];
  invalid: { name: string; field: string; manifest: unknown; serverOnly?: boolean }[];
  config: { schema: ConfigSchema; cases: { name: string; config: unknown; valid: boolean; field?: string }[] };
}
const fixtures = JSON.parse(readFileSync(new URL("../../api-contract/fixtures/plugin-manifests.json", import.meta.url), "utf8")) as Fixtures;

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
  it.each(fixtures.invalid.map((c) => [c.name, c] as const))("invalid: %s", (_, c) => {
    expect(validateManifest(c.manifest)).toMatchObject({ ok: false, field: c.field });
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
  it("keeps an explicit port and compares it", () => {
    const m = { ...base, endpoint: "https://h.example:443/x", links: [{ label: "L", url: "https://h.example/i/{issue}" }] };
    expect(validateManifest(m)).toMatchObject({ ok: false, field: "links[0].url", code: "other_origin" });
  });
});
