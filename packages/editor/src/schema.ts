import { Mark, Node, type Extensions, type JSONContent } from "@tiptap/core";
import Image from "@tiptap/extension-image";
import { TaskItem, TaskList } from "@tiptap/extension-list";
import Mention from "@tiptap/extension-mention";
import { TableKit } from "@tiptap/extension-table";
import StarterKit from "@tiptap/starter-kit";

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

/** Reference to another issue; rendered as its key. Access is rechecked server-side on display. */
const IssueRef = Node.create({
  name: "issueRef",
  group: "inline",
  inline: true,
  atom: true,
  selectable: true,
  addAttributes: () => ({ id: { default: null }, key: { default: null } }),
  parseHTML: () => [{ tag: "span[data-issue-ref]" }],
  renderHTML: ({ node }) => ["span", { "data-issue-ref": node.attrs.id, class: "issue-ref" }, String(node.attrs.key ?? "")],
});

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
  renderHTML: () => ["span", { class: "schoty-unknown", contenteditable: "false" }, "◆"],
});
const UnknownMark = Mark.create({
  name: "schotyUnknownMark",
  excludes: "",
  addAttributes: () => rawAttr,
  renderHTML: () => ["span", { class: "schoty-unknown-mark" }, 0],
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
    }),
    TaskList,
    TaskItem.configure({ nested: true }),
    TableKit.configure({ table: { resizable: false } }),
    Image.configure({ allowBase64: false, inline: false }),
    Mention.configure({ HTMLAttributes: { class: "mention" } }),
    IssueRef,
    UnknownBlock,
    UnknownInline,
    UnknownMark,
  ];
}

export type { JSONContent };
