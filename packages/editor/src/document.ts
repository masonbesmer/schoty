import { getSchema, type JSONContent } from "@tiptap/core";
import { schotyExtensions, isSafeHref, isSafeImageSrc, SCHEMA_VERSION, UNAVAILABLE_REFERENCE } from "./schema.ts";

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
  return { type: "doc", schemaVersion: SCHEMA_VERSION, content: (json.content ?? []).map(unwrap) };
}

function unwrap(node: JSONContent): JSONContent {
  if (unknownTypes.has(node.type ?? "")) return node.attrs?.["raw"] as JSONContent;
  const out: JSONContent = node.type === undefined ? {} : { type: node.type };
  const attrs = canonicalAttrs(node.attrs, schema.nodes[node.type ?? ""]?.spec.attrs);
  // Left is how text reads without an alignment (the read-only view treats it so too); stored, it is noise.
  if (attrs?.["textAlign"] === "left") delete attrs["textAlign"];
  if (attrs && Object.keys(attrs).length) out.attrs = attrs;
  if (node.marks?.length) {
    const marks = node.marks.map((m) => {
      if (m.type === "schotyUnknownMark") return m.attrs?.["raw"] as { type: string };
      const a = canonicalAttrs(m.attrs, schema.marks[m.type]?.spec.attrs);
      // Pasted HTML can carry rgb() or named colors; the server takes only #rrggbb (ADR 0085).
      if (m.type === "textStyle" && a && !HEX.test(String(a["color"]))) delete a["color"];
      return a && Object.keys(a).length ? { type: m.type, attrs: a } : { type: m.type };
    }).filter((m) => m.type !== "textStyle" || "attrs" in m);
    // A pasted style with nothing the schema keeps leaves no marks; an empty list is not canonical.
    if (marks.length) out.marks = marks;
  }
  if (node.text !== undefined) out.text = node.text;
  if (node.content) out.content = node.content.map(unwrap);
  return out;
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
