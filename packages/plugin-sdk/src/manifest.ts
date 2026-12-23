// Plugin manifest and configuration validation, mirroring the server's strict validator
// (apps/server/internal/plugin, ADR 0053) and packages/api-contract/plugin-manifest.schema.json.
// Errors name the first invalid member as the server does ("links[0].url").

export const SCOPES = ["issues:read", "issues:write", "agent", "mcp"] as const;
export type Scope = (typeof SCOPES)[number];

export const EVENT_TYPES = ["issue.created", "issue.updated", "issue.transitioned", "issue.deleted", "comment.created", "plugin.ping"] as const;
export type EventType = (typeof EVENT_TYPES)[number];

export const MAX_MANIFEST_BYTES = 64 << 10;
export const MAX_CONFIG_SCHEMA_BYTES = 16 << 10;
const MAX_CONFIG_PROPERTIES = 50;
const MAX_LINKS = 5;
const MAX_ENUM_VALUES = 50;
const MAX_STRING_LENGTH = 10000;
const DEFAULT_STRING_LENGTH = 1000;

export interface ConfigProperty {
  type: "string" | "number" | "boolean";
  title: string;
  description?: string;
  enum?: string[];
  minLength?: number;
  maxLength?: number;
  minimum?: number;
  maximum?: number;
}

export interface ConfigSchema {
  type: "object";
  properties: Record<string, ConfigProperty>;
  required?: string[];
}

export interface ManifestLink {
  label: string;
  /** https URL on the endpoint's origin; {workspace}, {project} and {issue} are filled with IDs. */
  url: string;
}

/** A normalized manifest, as the server returns it. */
export interface PluginManifest {
  manifestVersion: 1;
  id: string;
  name: string;
  publisher: string;
  version: string;
  description: string;
  apiVersion: 4;
  endpoint: string;
  scopes: Scope[];
  events: EventType[];
  configSchema: ConfigSchema;
  links: ManifestLink[];
}

/** A manifest as an author writes it: optional members may be left out. */
export type PluginManifestInput = Omit<PluginManifest, "description" | "events" | "links" | "configSchema"> & {
  description?: string;
  events?: EventType[];
  links?: ManifestLink[];
  configSchema: Omit<ConfigSchema, "properties"> & { properties?: Record<string, ConfigProperty> };
};

export type ConfigValues = Record<string, string | number | boolean>;

export type ValidationResult<T> = { ok: true; value: T } | { ok: false; field: string; code: string };

const fail = (field: string, code: string): { ok: false; field: string; code: string } => ({ ok: false, field, code });

// Structural decoding with the server's (Go encoding/json) semantics: unknown members are
// refused first and named by their path (`unknownMember`), a wrong type names its path (array indices omitted), null is absent.
type Spec = "string" | "int" | "number" | { array: Spec } | { map: Spec } | { object: Record<string, Spec> };

const propertySpec: Spec = {
  object: {
    type: "string",
    title: "string",
    description: "string",
    enum: { array: "string" },
    minLength: "int",
    maxLength: "int",
    minimum: "number",
    maximum: "number",
  },
};
const manifestSpec: Spec = {
  object: {
    manifestVersion: "int",
    id: "string",
    name: "string",
    publisher: "string",
    version: "string",
    description: "string",
    apiVersion: "int",
    endpoint: "string",
    scopes: { array: "string" },
    events: { array: "string" },
    configSchema: { object: { type: "string", properties: { map: propertySpec }, required: { array: "string" } } },
    links: { array: { object: { label: "string", url: "string" } } },
  },
};

function isObject(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

/** A number written with a fraction or exponent (1.0, 1e0): never an integer, as in Go. */
class FloatLiteral {
  readonly value: number;
  constructor(value: number) {
    this.value = value;
  }
}

function parseJSON(text: string): unknown {
  // The reviver's source text tells 1.0 from 1 (Node 21+).
  return JSON.parse(text, (_key, value: unknown, context?: { source?: string }) =>
    typeof value === "number" && context?.source !== undefined && !/^-?\d+$/.test(context.source) ? new FloatLiteral(value) : value,
  );
}

/** The path of the first member (names in order) the manifest does not have, "links[0].icon", or undefined. */
function unknownMember(value: unknown, spec: Spec, path: string): string | undefined {
  if (typeof spec === "string") return undefined;
  if ("array" in spec) {
    if (!Array.isArray(value)) return undefined;
    for (const [i, item] of value.entries()) {
      const unknown = unknownMember(item, spec.array, `${path}[${String(i)}]`);
      if (unknown !== undefined) return unknown;
    }
    return undefined;
  }
  if (!isObject(value)) return undefined;
  for (const key of Object.keys(value).sort()) {
    const at = path ? `${path}.${key}` : key;
    const child = "map" in spec ? spec.map : Object.hasOwn(spec.object, key) ? spec.object[key] : undefined;
    const unknown = child === undefined ? at : unknownMember(value[key], child, at);
    if (unknown !== undefined) return unknown;
  }
  return undefined;
}

function decode(value: unknown, spec: Spec, path: string): { field: string; code: string } | undefined {
  const wrong = { field: path, code: "wrong_type" };
  if (value === null) return undefined;
  if (value instanceof FloatLiteral) return spec === "number" ? undefined : wrong;
  if (spec === "string") return typeof value === "string" ? undefined : wrong;
  if (spec === "int") return Number.isSafeInteger(value) ? undefined : wrong;
  if (spec === "number") return typeof value === "number" ? undefined : wrong;
  if ("array" in spec) {
    if (!Array.isArray(value)) return wrong;
    for (const item of value) {
      const err = decode(item, spec.array, path);
      if (err) return err;
    }
    return undefined;
  }
  if (!isObject(value)) return wrong;
  for (const [key, item] of Object.entries(value)) {
    const child = "map" in spec ? spec.map : Object.hasOwn(spec.object, key) ? spec.object[key] : undefined;
    if (child === undefined) return { field: "manifest", code: "invalid" };
    const err = decode(item, child, path ? `${path}.${key}` : key);
    if (err) return err;
  }
  return undefined;
}

const ID_PATTERN = /^[a-z][a-z0-9-]{0,62}(\.[a-z0-9][a-z0-9-]{0,62})+$/;
const VERSION_PATTERN = /^[0-9]+\.[0-9]+\.[0-9]+([-+][0-9A-Za-z.-]+)?$/;
const PROPERTY_PATTERN = /^[A-Za-z][A-Za-z0-9_]{0,63}$/;
const CONTROL_OR_FORMAT = /[\p{Cc}\p{Cf}]/u;

function text(s: string, min: number, max: number): boolean {
  const n = s.length - (s.match(/[\uD800-\uDBFF][\uDC00-\uDFFF]/g)?.length ?? 0); // code points
  return n >= min && n <= max && s.isWellFormed() && !s.includes("\0");
}

/** Text shown to reviewers: no control or format characters (line breaks, zero-width, bidi). */
function display(s: string, min: number, max: number): boolean {
  return text(s, min, max) && !CONTROL_OR_FORMAT.test(s);
}

function subset(values: readonly string[], allowed: readonly string[]): boolean {
  return new Set(values).size === values.length && values.every((v) => allowed.includes(v));
}

/**
 * Splits an https URL or link template into its authority, with the host in IDNA ASCII
 * form, and the rest. The authority may hold no placeholder or credentials.
 */
function origin(raw: string): { authority: string; rest: string } | undefined {
  if (!raw.startsWith("https://")) return undefined;
  const after = raw.slice("https://".length);
  const i = after.search(/[/?#]/);
  const authority = i < 0 ? after : after.slice(0, i);
  const rest = i < 0 ? "" : after.slice(i);
  // Go's url.Parse refuses percent-encoded ASCII in a host.
  if (authority === "" || /[{}@]/.test(authority) || /%[0-7][0-9a-f]/i.test(authority)) return undefined;
  const portMatch = /:(\d*)$/.exec(authority.replace(/^\[[^\]]*\]/, ""));
  const rawHost = portMatch ? authority.slice(0, -portMatch[0].length) : authority;
  let host: string;
  try {
    host = new URL("https://" + authority).hostname;
  } catch {
    return undefined;
  }
  if (rawHost.startsWith("[")) {
    host = rawHost; // the server keeps an IPv6 literal as written
  } else if (!IPV4.test(rawHost) && !lookupASCII(host)) {
    return undefined;
  }
  // WHATWG URL drops an explicit default port; the server keeps it.
  const port = portMatch?.[1];
  return { authority: port ? `${host}:${port}` : host, rest };
}

const IPV4 = /^((25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)\.){3}(25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)$/;

/**
 * The rules the server's IDNA Lookup profile adds to WHATWG's mapping (STD3 ASCII labels,
 * no leading or trailing hyphen, no "--" in positions 3–4 outside "xn--"), and no host a
 * WHATWG parser reads as an IPv4 number unless it was written as plain dotted decimal.
 */
function lookupASCII(host: string): boolean {
  const labels = host.replace(/\.$/, "").split(".");
  const last = labels[labels.length - 1] ?? "";
  if (/^(\d+|0x[0-9a-f]*)$/.test(last)) return false;
  return labels.every((l) => /^[a-z0-9-]*$/.test(l) && !l.startsWith("-") && !l.endsWith("-") && (l.startsWith("xn--") || l.slice(2, 4) !== "--"));
}

const bytes = (s: string) => new TextEncoder().encode(s).length;

/** The rest of an https URL: no fragment, control characters or broken escapes. */
function validRest(rest: string): boolean {
  return !/[#\p{Cc}]/u.test(rest) && !/%(?![0-9A-Fa-f]{2})/.test(rest);
}

/** Go encoding/json output size: keys in order, HTML characters escaped. */
function goJSONBytes(value: unknown): number {
  const json = JSON.stringify(value).replace(/[<>&\u2028\u2029]/g, (c) => "\\u" + c.charCodeAt(0).toString(16).padStart(4, "0"));
  return new TextEncoder().encode(json).length;
}

function validateConfigSchema(c: Omit<ConfigSchema, "type"> & { type: string }): ValidationResult<ConfigSchema> {
  const canonical = {
    type: c.type,
    properties: Object.fromEntries(
      Object.keys(c.properties)
        .sort()
        .map((k) => {
          const p = c.properties[k];
          return [
            k,
            {
              type: p?.type,
              title: p?.title,
              ...(p?.description ? { description: p.description } : {}),
              ...(p?.enum ? { enum: p.enum } : {}),
              ...(p?.minLength !== undefined ? { minLength: p.minLength } : {}),
              ...(p?.maxLength !== undefined ? { maxLength: p.maxLength } : {}),
              ...(p?.minimum !== undefined ? { minimum: p.minimum } : {}),
              ...(p?.maximum !== undefined ? { maximum: p.maximum } : {}),
            },
          ];
        }),
    ),
    ...(c.required?.length ? { required: c.required } : {}),
  };
  if (goJSONBytes(canonical) > MAX_CONFIG_SCHEMA_BYTES) return fail("configSchema", "too_large");
  if (c.type !== "object") return fail("configSchema.type", "object_required");
  if (Object.keys(c.properties).length > MAX_CONFIG_PROPERTIES) return fail("configSchema.properties", "too_many");
  for (const [name, p] of Object.entries(c.properties)) {
    const field = "configSchema.properties." + name;
    if (!PROPERTY_PATTERN.test(name)) return fail(field, "invalid_name");
    if (!display(p.title, 1, 100) || !display(p.description ?? "", 0, 500)) return fail(field + ".title", "invalid");
    const stringOnly = p.enum !== undefined || p.minLength !== undefined || p.maxLength !== undefined;
    const numberOnly = p.minimum !== undefined || p.maximum !== undefined;
    if (!["string", "number", "boolean"].includes(p.type)) return fail(field + ".type", "unsupported");
    if ((stringOnly && p.type !== "string") || (numberOnly && p.type !== "number")) return fail(field, "keyword_not_allowed");
    if (
      p.enum !== undefined &&
      (p.enum.length === 0 || p.enum.length > MAX_ENUM_VALUES || p.enum.some((v) => !display(v, 1, 100)) || new Set(p.enum).size !== p.enum.length)
    ) {
      return fail(field + ".enum", "invalid");
    }
    const badLength = (n: number | undefined) => n !== undefined && (n < 0 || n > MAX_STRING_LENGTH);
    if (badLength(p.minLength) || badLength(p.maxLength) || (p.minLength !== undefined && p.maxLength !== undefined && p.minLength > p.maxLength)) {
      return fail(field, "invalid_length");
    }
    if (p.minimum !== undefined && p.maximum !== undefined && p.minimum > p.maximum) return fail(field, "invalid_range");
  }
  if (!subset(c.required ?? [], Object.keys(c.properties))) return fail("configSchema.required", "unknown_or_duplicate");
  return { ok: true, value: c as ConfigSchema };
}

/**
 * The decoded value as Go sees it: null members are absent, null array items and map
 * values are zero values ("", 0, {}), FloatLiterals are numbers. Call after decode.
 */
function goValue(value: unknown, spec: Spec): unknown {
  if (value === null) return spec === "string" ? "" : spec === "int" || spec === "number" ? 0 : typeof spec === "object" && "array" in spec ? [] : {};
  if (value instanceof FloatLiteral) return value.value;
  if (typeof spec === "string") return value;
  if ("array" in spec) return (value as unknown[]).map((item) => goValue(item, spec.array));
  const entries = Object.entries(value as Record<string, unknown>);
  if ("map" in spec) return Object.fromEntries(entries.map(([k, v]) => [k, goValue(v, spec.map)]));
  return Object.fromEntries(entries.filter(([, v]) => v !== null).map(([k, v]) => [k, goValue(v, spec.object[k] as Spec)]));
}

/**
 * Validates a manifest as the server does on review and install: strict members and
 * types, limits, https endpoint, scopes, events, flat config schema and same-origin links.
 * Accepts the raw JSON text (its size is checked) or a parsed value. Returns the
 * normalized manifest (IDNA ASCII hosts, defaults filled in).
 */
export function validateManifest(input: unknown): ValidationResult<PluginManifest> {
  let value = input;
  if (typeof input === "string") {
    if (new TextEncoder().encode(input).length > MAX_MANIFEST_BYTES) return fail("manifest", "too_large");
    try {
      value = parseJSON(input);
    } catch {
      return fail("manifest", "invalid");
    }
  } else if (goJSONBytes(input) > MAX_MANIFEST_BYTES) {
    return fail("manifest", "too_large");
  }
  if (!isObject(value)) return fail("manifest", "invalid");
  const unknown = unknownMember(value, manifestSpec, "");
  if (unknown) return fail(unknown, "unknown_field");
  const err = decode(value, manifestSpec, "");
  if (err) return { ok: false, ...err };

  const raw = goValue(value, manifestSpec) as Partial<Record<keyof PluginManifest, unknown>>;
  const rawSchema = (raw.configSchema ?? {}) as Partial<ConfigSchema>;
  const m = {
    manifestVersion: raw.manifestVersion ?? 0,
    id: (raw.id ?? "") as string,
    name: (raw.name ?? "") as string,
    publisher: (raw.publisher ?? "") as string,
    version: (raw.version ?? "") as string,
    description: (raw.description ?? "") as string,
    apiVersion: raw.apiVersion ?? 0,
    endpoint: (raw.endpoint ?? "") as string,
    scopes: (raw.scopes ?? []) as string[],
    events: (raw.events ?? []) as string[],
    configSchema: {
      type: (rawSchema.type ?? "") as string,
      properties: Object.fromEntries(
        Object.entries((rawSchema.properties ?? {}) as Record<string, Partial<ConfigProperty>>).map(([k, p]) => [
          k,
          { ...p, type: p.type ?? "", title: p.title ?? "" } as ConfigProperty,
        ]),
      ),
      ...(rawSchema.required ? { required: rawSchema.required } : {}),
    },
    links: ((raw.links ?? []) as Partial<ManifestLink>[]).map((l) => ({ label: l.label ?? "", url: l.url ?? "" })),
  };

  if (m.manifestVersion !== 1) return fail("manifestVersion", "unsupported");
  if (m.id.length > 200 || !ID_PATTERN.test(m.id)) return fail("id", "reverse_dns_required");
  if (!display(m.name, 1, 100)) return fail("name", "invalid");
  if (!display(m.publisher, 1, 100)) return fail("publisher", "invalid");
  if (m.version.length > 40 || !VERSION_PATTERN.test(m.version)) return fail("version", "invalid");
  if (!display(m.description, 0, 1000)) return fail("description", Array.from(m.description).length > 1000 ? "too_long" : "invalid");
  if (m.apiVersion !== 4) return fail("apiVersion", "unsupported");
  if (m.scopes.length === 0 || !subset(m.scopes, SCOPES)) return fail("scopes", "unknown_or_duplicate");
  if (!subset(m.events, EVENT_TYPES)) return fail("events", "unknown_or_duplicate");

  // Hosts are compared and returned in IDNA ASCII form, so look-alike names cannot pass.
  const endpoint = origin(m.endpoint);
  if (!endpoint || /[?]/.test(endpoint.rest) || !validRest(endpoint.rest)) return fail("endpoint", "https_url_required");
  m.endpoint = "https://" + endpoint.authority + endpoint.rest;
  if (bytes(m.endpoint) > 2000) return fail("endpoint", "https_url_required");

  const schema = validateConfigSchema(m.configSchema);
  if (!schema.ok) return schema;

  if (m.links.length > MAX_LINKS) return fail("links", "too_many");
  for (const [i, l] of m.links.entries()) {
    const field = `links[${String(i)}]`;
    if (!display(l.label, 1, 60)) return fail(field + ".label", "invalid");
    // Placeholders only in the path and query: the template's own origin must be the endpoint's.
    const link = origin(l.url);
    const filled = link?.rest.replaceAll("{workspace}", "workspace").replaceAll("{project}", "project").replaceAll("{issue}", "issue");
    if (!link || filled === undefined || /[{}]/.test(filled) || !validRest(filled) || bytes(`https://${link.authority}${filled}`) > 2000) {
      return fail(field + ".url", "https_url_required");
    }
    if (link.authority !== endpoint.authority) return fail(field + ".url", "other_origin");
    l.url = "https://" + link.authority + link.rest;
  }
  return { ok: true, value: m as PluginManifest };
}

/**
 * Validates configuration values against a manifest's configSchema as the server does:
 * known keys only, required present, types, enum membership and limits (strings default
 * to at most 1000 characters).
 */
export function validateConfig(schema: ConfigSchema, values: unknown): ValidationResult<ConfigValues> {
  if (!isObject(values)) return fail("config", "invalid");
  for (const name of schema.required ?? []) {
    if (!Object.hasOwn(values, name)) return fail("config." + name, "required");
  }
  for (const [name, v] of Object.entries(values)) {
    const field = "config." + name;
    const p = Object.hasOwn(schema.properties, name) ? schema.properties[name] : undefined;
    if (!p) return fail(field, "unknown");
    const ok =
      p.type === "string"
        ? typeof v === "string" && text(v, p.minLength ?? 0, p.maxLength ?? DEFAULT_STRING_LENGTH) && (p.enum === undefined || p.enum.includes(v))
        : p.type === "number"
          ? typeof v === "number" && Number.isFinite(v) && (p.minimum === undefined || v >= p.minimum) && (p.maximum === undefined || v <= p.maximum)
          : typeof v === "boolean";
    if (!ok) return fail(field, "invalid");
  }
  return { ok: true, value: values as ConfigValues };
}
