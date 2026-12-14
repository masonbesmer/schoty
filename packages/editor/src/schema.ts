import { Mark, Node, textblockTypeInputRule, type Extensions, type JSONContent } from "@tiptap/core";
import CodeBlock from "@tiptap/extension-code-block";
import Highlight from "@tiptap/extension-highlight";
import Image from "@tiptap/extension-image";
import { TaskItem, TaskList } from "@tiptap/extension-list";
import Mention from "@tiptap/extension-mention";
import { Mathematics } from "@tiptap/extension-mathematics";
import Subscript from "@tiptap/extension-subscript";
import Superscript from "@tiptap/extension-superscript";
import { TableKit } from "@tiptap/extension-table";
import TextAlign from "@tiptap/extension-text-align";
import { Color, TextStyle } from "@tiptap/extension-text-style";
import StarterKit from "@tiptap/starter-kit";
import { normalizeLanguage } from "./languages.ts";

/** Canonical rich-text schema version stored with every document (RichTextDoc.schemaVersion). */
export const SCHEMA_VERSION = 1;

const ATTACHMENT = /^schoty-attachment:[0-9a-f-]{36}$/;

/** Links: http(s) and mailto only. Everything else (javascript:, data:, file:, relative) is dropped. */
export function isSafeHref(href: unknown): href is string {
  if (typeof href !== "string" || href.length > 2048) return false;
  try {
    const u = new URL(href);
    return u.protocol === "https:" || u.protocol === "http:" || u.protocol === "mailto:";
  } catch {
    return false;
  }
}

/** Images: only Schoty attachments (served by the native/web shell with auth) or https. */
export function isSafeImageSrc(src: unknown): src is string {
  if (typeof src !== "string" || src.length > 2048) return false;
  if (ATTACHMENT.test(src)) return true;
  try {
    return new URL(src).protocol === "https:";
  } catch {
    return false;
  }
}

/** Text the server puts in place of a reference the reader cannot see (ADR 0060). */
export const UNAVAILABLE_REFERENCE = "Unavailable reference";

/**
 * Reference to another issue, rendered as a chip with its key and, when the server added the
 * read-only attributes for a readable issue (ADR 0060), its title and status. The server drops
 * those attributes on write. Access is rechecked server-side on display.
 */
const IssueRef = Node.create({
  name: "issueRef",
  group: "inline",
  inline: true,
  atom: true,
  selectable: true,
  addAttributes: () => ({
    id: { default: null }, key: { default: null },
    title: { default: null, rendered: false }, statusName: { default: null, rendered: false }, statusCategory: { default: null, rendered: false },
  }),
  parseHTML: () => [{ tag: "span[data-issue-ref]" }],
  renderHTML: ({ node }) => {
    const { id, key, title, statusName } = node.attrs as Record<string, string | null>;
    return ["span", { "data-issue-ref": id, class: "issue-ref" }, ["span", { class: "issue-ref-key" }, String(key ?? "")],
      ...(title ? [" ", ["span", { class: "issue-ref-title" }, title]] : []),
      ...(statusName ? [" ", ["span", { class: "issue-ref-status" }, statusName]] : [])];
  },
});

/** Text colors the toolbar offers; the server accepts any #rrggbb (ADR 0085). */
export const TEXT_COLORS = ["#e5484d", "#f76b15", "#ffc53d", "#46a758", "#0090ff", "#8e4ec6", "#8b8d98"] as const;

/** Read-only placeholders that carry unknown content verbatim so it is never silently removed. */
const rawAttr = { raw: { default: null, rendered: false } };
const UnknownBlock = Node.create({
  name: "schotyUnknown",
  group: "block",
  atom: true,
  addAttributes: () => rawAttr,
  renderHTML: () => ["div", { class: "schoty-unknown", contenteditable: "false" }, "Unsupported content (preserved)"],
});
const UnknownInline = Node.create({
  name: "schotyUnknownInline",
  group: "inline",
  inline: true,
  atom: true,
  addAttributes: () => rawAttr,
  renderHTML: ({ node }) => (node.attrs.raw as { type?: unknown } | null)?.type === "text"
    ? ["span", { class: "issue-ref unavailable", contenteditable: "false" }, UNAVAILABLE_REFERENCE]
    : ["span", { class: "schoty-unknown", contenteditable: "false" }, "◆"],
});
const UnknownMark = Mark.create({
  name: "schotyUnknownMark",
  excludes: "",
  addAttributes: () => rawAttr,
  renderHTML: () => ["span", { class: "schoty-unknown-mark" }, 0],
});

/**
 * Tiptap's code block with a wider Markdown shortcut (ADR 0094): ```lang or ~~~lang then space or Enter
 * starts a block in that language, with aliases (ts, sh, yml, c++) stored as the canonical id.
 * The node itself (name, `language` attribute, HTML) is unchanged.
 */
const SchotyCodeBlock = CodeBlock.extend({
  addInputRules() {
    const getAttributes = (match: RegExpMatchArray) => ({ language: normalizeLanguage(match[1]) });
    return [
      textblockTypeInputRule({ find: /^```([a-z0-9][a-z0-9+#._-]{0,39})?[\s\n]$/i, type: this.type, getAttributes }),
      textblockTypeInputRule({ find: /^~~~([a-z0-9][a-z0-9+#._-]{0,39})?[\s\n]$/i, type: this.type, getAttributes }),
    ];
  },
});

export function schotyExtensions(): Extensions {
  return [
    StarterKit.configure({
      link: {
        openOnClick: false,
        autolink: true,
        isAllowedUri: (url) => isSafeHref(url),
        HTMLAttributes: { rel: "noopener noreferrer nofollow", target: null },
      },
      undoRedo: { depth: 200 },
      codeBlock: false,
    }),
    SchotyCodeBlock,
    TaskList,
    TaskItem.configure({ nested: true }),
    TableKit.configure({ table: { resizable: false } }),
    Image.configure({ allowBase64: false, inline: false }),
    Mention.configure({ HTMLAttributes: { class: "mention" } }),
    // ADR 0085: the formats Huly's editor offers beyond StarterKit.
    Highlight,
    TextStyle,
    Color,
    Subscript,
    Superscript,
    TextAlign.configure({ types: ["heading", "paragraph"], alignments: ["left", "center", "right"] }),
    Mathematics.configure({ katexOptions: { throwOnError: false } }),
    IssueRef,
    UnknownBlock,
    UnknownInline,
    UnknownMark,
  ];
}

export type { JSONContent };
