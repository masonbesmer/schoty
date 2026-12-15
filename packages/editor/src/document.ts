import { getSchema, type JSONContent } from "@tiptap/core";
import { byteLength, hexColor, schotyExtensions, isSafeHref, isSafeImageSrc, SCHEMA_VERSION, UNAVAILABLE_REFERENCE, UUID } from "./schema.ts";

/** Wire shape of RichTextDoc in the API contract. */
export interface RichTextDoc {
  type: "doc";
  schemaVersion: number;
  content: JSONContent[];
}

export const MAX_DOC_BYTES = 1_000_000;
const MAX_DEPTH = 64;
const HEX = /^#[0-9a-f]{6}$/i;

const schema = getSchema(schotyExtensions());
const textblocks = new Set(Object.values(schema.nodes).filter((n) => n.isTextblock).map((n) => n.name));
const unknownTypes = new Set(["schotyUnknown", "schotyUnknownInline"]);

export class DocumentError extends Error {}

/**
 * Converts a stored document into editor content: unknown node and mark types are
 * wrapped in read-only placeholders, unsafe links/images are neutralized.
 */
export function toEditorContent(doc: RichTextDoc): JSONContent {
  if (doc?.type !== "doc" || !Array.isArray(doc.content)) throw new DocumentError("not a document");
  if (doc.schemaVersion > SCHEMA_VERSION) throw new DocumentError("document is from a newer schema version");
  if (JSON.stringify(doc).length > MAX_DOC_BYTES) throw new DocumentError("document too large");
  // An empty document still needs one paragraph to type in (and to show a placeholder on).
  if (!doc.content.length) return { type: "doc", content: [{ type: "paragraph" }] };
  return { type: "doc", content: doc.content.map((n) => wrap(n, false, 1)) };
}

function wrap(node: JSONContent, inline: boolean, depth: number): JSONContent {
  if (depth > MAX_DEPTH) throw new DocumentError("document nested too deeply");
  if (!node || typeof node.type !== "string") throw new DocumentError("node without type");
  if (!schema.nodes[node.type] || unknownTypes.has(node.type)) {
    return { type: inline ? "schotyUnknownInline" : "schotyUnknown", attrs: { raw: node } };
  }
  const out: JSONContent = { ...node };
  if (node.type === "image" && !isSafeImageSrc(node.attrs?.["src"])) {
    out.attrs = { ...node.attrs, src: null };
  }
  if (node.marks) {
    out.marks = node.marks.flatMap((m) => {
      if (!schema.marks[m.type] || m.type === "schotyUnknownMark") return [{ type: "schotyUnknownMark", attrs: { raw: m } }];
      if (m.type === "link" && !isSafeHref(m.attrs?.["href"])) return [];
      return [m];
    });
  }
  if (node.content) {
    const childInline = textblocks.has(node.type);
    // The server's stand-in for an unreadable reference becomes a neutral chip that saves back
    // unchanged, except in code blocks, which hold only text.
    const chips = childInline && node.type !== "codeBlock";
    out.content = node.content.map((c) => chips && c?.type === "text" && c.text === UNAVAILABLE_REFERENCE && !c.marks?.length
      ? { type: "schotyUnknownInline", attrs: { raw: c } }
      : wrap(c, childInline, depth + 1));
  }
  return out;
}

/** Converts editor JSON back to the stored canonical form, restoring preserved content. */
export function fromEditorContent(json: JSONContent): RichTextDoc {
  return { type: "doc", schemaVersion: SCHEMA_VERSION, content: (json.content ?? []).flatMap(unwrap) };
}

function unwrap(node: JSONContent): JSONContent[] {
  if (unknownTypes.has(node.type ?? "")) return [node.attrs?.["raw"] as JSONContent];
  const out: JSONContent = node.type === undefined ? {} : { type: node.type };
  const attrs = storable(node.type, canonicalAttrs(node.attrs, schema.nodes[node.type ?? ""]?.spec.attrs));
  // Left is how text reads without an alignment (the read-only view treats it so too); stored, it is noise.
  if (attrs?.["textAlign"] === "left") delete attrs["textAlign"];
  // A reference or image the server would refuse for a missing or bad address or id (A05-14): its text, or nothing.
  if (node.type === "image" && !isSafeImageSrc(attrs?.["src"])) return [];
  if ((node.type === "mention" || node.type === "issueRef") && !UUID.test(String(attrs?.["id"]))) {
    const name = node.type === "mention" ? attrs?.["label"] : attrs?.["key"];
    if (typeof name !== "string" || !name) return [];
    return unwrap({ type: "text", text: node.type === "mention" ? `@${name}` : name, ...(node.marks && { marks: node.marks }) });
  }
  if (attrs && Object.keys(attrs).length) out.attrs = attrs;
  if (node.marks?.length) {
    const marks = node.marks.map((m) => {
      if (m.type === "schotyUnknownMark") return m.attrs?.["raw"] as { type: string };
      // Pasted HTML can carry rgb() or named colors; the server takes only #rrggbb (ADR 0085), so they are turned into
      // it (A05-21), and a colour without one (translucent, unknown) is left out by the server's rules below.
      const attrs = m.type === "textStyle" && m.attrs?.["color"] ? { ...m.attrs, color: hexColor(m.attrs["color"]) ?? m.attrs["color"] } : m.attrs;
      const a = storable(m.type, canonicalAttrs(attrs, schema.marks[m.type]?.spec.attrs));
      return a && Object.keys(a).length ? { type: m.type, attrs: a } : { type: m.type };
    }).filter((m) => m.type === "link" ? "attrs" in m && isSafeHref(m.attrs["href"]) : m.type !== "textStyle" || "attrs" in m);
    // A pasted style with nothing the schema keeps leaves no marks; an empty list is not canonical.
    if (marks.length) out.marks = marks;
  }
  if (node.text !== undefined) out.text = node.text;
  if (node.content) out.content = node.content.flatMap(unwrap);
  return [out];
}

type Rule = (value: unknown) => boolean;
const integer = (min: number, max: number): Rule => (value) => typeof value === "number" && Number.isInteger(value) && value >= min && value <= max;
const oneOf = (...choices: string[]): Rule => (value) => typeof value === "string" && choices.includes(value);
const text = (max: number): Rule => (value) => typeof value === "string" && byteLength(value) <= max && !value.includes("\0");
const anyText: Rule = (value) => typeof value === "string" && !value.includes("\0");
const align = oneOf("left", "center", "right");
const span = integer(1, 100);
const cell = { colspan: span, rowspan: span, colwidth: (value: unknown) => Array.isArray(value) && value.length <= 100 && value.every(integer(0, 4096)) };
const latex: Rule = (value) => typeof value === "string" && [...value].length <= 10000 && !value.includes("\0");
const rel: Rule = (value) => typeof value === "string" && value.length <= 128 && value.split(/\s+/u).filter(Boolean).every((token) => ["noopener", "noreferrer", "nofollow", "ugc"].includes(token));

/**
 * The attributes the server takes, by node or mark type (richtext validAttrs, ADR 0005). An attribute the editor's
 * extensions parse from pasted HTML but the server refuses (a link's class, an image width of "50%", a list that starts
 * at 0, a table cell's align) is left out, so a paste never makes a document unsaveable (A05-14). A type not listed
 * keeps no attributes.
 */
const RULES: Record<string, Record<string, Rule>> = {
  paragraph: { textAlign: align },
  heading: { level: integer(1, 6), textAlign: align },
  textStyle: { color: (value) => typeof value === "string" && HEX.test(value) },
  inlineMath: { latex }, blockMath: { latex },
  orderedList: { start: integer(1, 1_000_000), type: oneOf("1", "A", "a", "I", "i") },
  codeBlock: { language: text(40) },
  taskItem: { checked: (value) => typeof value === "boolean" },
  tableCell: cell, tableHeader: cell,
  mention: { id: anyText, label: text(200), mentionSuggestionChar: oneOf("@") },
  issueRef: { id: anyText, key: text(64), title: anyText, statusName: anyText, statusCategory: anyText },
  image: { src: anyText, alt: text(500), title: text(500), width: integer(1, 4096), height: integer(1, 4096) },
  link: { href: isSafeHref, target: oneOf("_blank", "_self"), rel, title: text(500) },
};
/** Text cut to at most `max` UTF-8 bytes without splitting a character. */
const cut = (value: string, max: number) => {
  let out = "";
  for (const char of value) { if (byteLength(out + char) > max) break; out += char; }
  return out;
};

function storable(type: string | undefined, attrs: Record<string, unknown> | undefined): Record<string, unknown> | undefined {
  if (!attrs || !type) return attrs;
  const rules = RULES[type] ?? {};
  // A name too long for the server is shortened rather than lost: an image's alt (a file name) and a mention's label.
  if (type === "image" && typeof attrs["alt"] === "string") attrs["alt"] = cut(attrs["alt"], 500);
  if (type === "mention" && typeof attrs["label"] === "string") attrs["label"] = cut(attrs["label"], 200);
  const kept = Object.entries(attrs).filter(([key, value]) => rules[key]?.(value) ?? false);
  return kept.length ? Object.fromEntries(kept) : undefined;
}

/** Canonical attrs omit null and schema-default values so documents compare stably across clients. */
function canonicalAttrs(attrs: Record<string, unknown> | undefined, spec: Record<string, { default?: unknown }> | undefined): Record<string, unknown> | undefined {
  if (!attrs) return undefined;
  const entries = Object.entries(attrs).filter(([k, v]) => v !== null && v !== undefined && v !== spec?.[k]?.default);
  return entries.length ? Object.fromEntries(entries) : undefined;
}

/** Plain-text projection used for search indexing and previews. */
export function plainText(doc: RichTextDoc): string {
  const parts: string[] = [];
  const walk = (n: JSONContent) => {
    if (n.text) parts.push(n.text);
    if (n.type === "mention") parts.push(`@${String(n.attrs?.["label"] ?? "")}`);
    if (n.type === "issueRef") parts.push(String(n.attrs?.["key"] ?? ""));
    n.content?.forEach(walk);
    if (n.type && schema.nodes[n.type]?.isBlock) parts.push("\n");
  };
  doc.content.forEach(walk);
  return parts.join("").replace(/\n+/g, "\n").trim();
}
