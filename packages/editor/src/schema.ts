import { Mark, Node, textblockTypeInputRule, type Editor, type Extensions, type JSONContent } from "@tiptap/core";
import CodeBlock from "@tiptap/extension-code-block";
import Highlight from "@tiptap/extension-highlight";
import Image, { type ImageOptions } from "@tiptap/extension-image";
import { TaskItem, TaskList } from "@tiptap/extension-list";
import Mention, { type MentionOptions } from "@tiptap/extension-mention";
import { Mathematics } from "@tiptap/extension-mathematics";
import Subscript from "@tiptap/extension-subscript";
import Superscript from "@tiptap/extension-superscript";
import { TableKit } from "@tiptap/extension-table";
import TextAlign from "@tiptap/extension-text-align";
import type { NodeType } from "@tiptap/pm/model";
import { Plugin, PluginKey, TextSelection } from "@tiptap/pm/state";
import { Color, TextStyle } from "@tiptap/extension-text-style";
import StarterKit from "@tiptap/starter-kit";
import { IssueKeys, type ResolveIssueKey } from "./issue-keys.ts";
import { normalizeLanguage } from "./languages.ts";
import { MarkdownPaste } from "./markdown.ts";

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

/**
 * The address the format menu's link field applies: typed without a scheme (`example.com/b`) it gets https://; a scheme
 * isSafeHref refuses (`javascript:`, `ftp:`) gives undefined, so the field can say so. A host and port (`host:8080`) is
 * not a scheme.
 */
export function linkHref(input: string): string | undefined {
  const value = input.trim();
  const href = /^[a-z][a-z0-9+.-]*:(?!\d)/i.test(value) ? value : `https://${value}`;
  return isSafeHref(href) && (!href.startsWith("http") || new URL(href).hostname !== "") ? href : undefined;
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
  addKeyboardShortcuts() {
    const parent = this.parent?.() ?? {};
    return { ...parent, Enter: (props) => fenceAfterBreak(props.editor, this.type) || (parent["Enter"]?.(props) ?? false) };
  },
});

/** A whole line that is a code fence: ```lang or ~~~lang. */
export const FENCE = /^(?:```|~~~)([a-z0-9][a-z0-9+#._-]{0,39})?$/i;

/**
 * Enter at the end of a fence typed on its own line after a line break (Shift+Enter) starts a code block below the
 * text before it, as the ```lang shortcut does at the start of a paragraph (ADR 0094). The text before stays as it is.
 */
function fenceAfterBreak(editor: Editor, type: NodeType): boolean {
  const { state } = editor;
  const { $from, empty } = state.selection;
  const paragraph = $from.parent;
  if (!empty || paragraph.type.name !== "paragraph" || $from.parentOffset !== paragraph.content.size) return false;
  let lineStart = -1;
  let textOnly = true;
  paragraph.forEach((child, offset) => {
    if (child.type.name === "hardBreak") { lineStart = offset; textOnly = true; } else if (!child.isText) textOnly = false;
  });
  if (lineStart < 0 || !textOnly) return false;
  const match = FENCE.exec(paragraph.textBetween(lineStart + 1, paragraph.content.size));
  if (!match) return false;
  const start = $from.start();
  const tr = state.tr.delete(start + lineStart, start + paragraph.content.size);
  const after = tr.mapping.map($from.after());
  tr.insert(after, type.create({ language: normalizeLanguage(match[1]) }));
  tr.setSelection(TextSelection.create(tr.doc, after + 1));
  editor.view.dispatch(tr.scrollIntoView());
  return true;
}

/** Where a host loads an image from (ADR 0108): a URL, or undefined to draw a placeholder instead of fetching anything. */
export type ImageSource = (src: string) => string | undefined;

/** An address the page does not load (ADR 0108): an https image, shown as a link to it. */
export const EXTERNAL_IMAGE = "External image (not loaded)";

/**
 * The element an image is drawn as when the host gives an `ImageSource`: the image from the address it returns, else a
 * placeholder, which for an https image is "External image (not loaded)" with a link to the address (A05-11).
 */
function imageElement(attrs: Record<string, unknown>, source: ImageSource): HTMLElement {
  const src = typeof attrs["src"] === "string" ? attrs["src"] : undefined;
  const alt = typeof attrs["alt"] === "string" ? attrs["alt"] : "";
  const url = src === undefined ? undefined : source(src);
  if (url !== undefined) return Object.assign(document.createElement("img"), { src: url, alt, className: "schoty-image", draggable: false });
  const placeholder = Object.assign(document.createElement("span"), { className: "image-placeholder", contentEditable: "false" });
  if (src !== undefined && /^https:/iu.test(src)) {
    const link = Object.assign(document.createElement("a"), { href: src, textContent: src, target: "_blank", rel: "noopener noreferrer nofollow" });
    placeholder.append(`${EXTERNAL_IMAGE} `, link);
  } else placeholder.textContent = alt ? `Image: ${alt}` : "Image";
  return placeholder;
}

/**
 * Images whose address the server refuses (ADR 0005: only `schoty-attachment:<uuid>` or https) never enter the document:
 * pasted or dropped HTML skips them, and any other insertion (commands, JSON content) has them removed in the same
 * step, so one pasted image cannot make every later save fail. An image without an address (a stored one the editor
 * neutralized on load) is left alone until it is edited, like the rest of loaded content. With a `source` option the
 * host decides where each image loads from (ADR 0108); without it (the iOS page) the stored address is used.
 */
const SafeImage = Image.extend<ImageOptions & { source: ImageSource | undefined }>({
  addOptions() {
    return { ...(this.parent?.() as ImageOptions), source: undefined };
  },
  parseHTML() {
    return [{ tag: "img[src]", getAttrs: (element) => isSafeImageSrc(element.getAttribute("src")) ? null : false }];
  },
  addNodeView() {
    const source = this.options.source;
    if (!source) return null;
    return ({ node }) => {
      const dom = document.createElement("div");
      dom.className = "schoty-image-block";
      let drawn = node;
      dom.append(imageElement(node.attrs, source));
      return {
        dom,
        update: (next) => {
          if (next.type !== drawn.type) return false;
          if (next.attrs["src"] !== drawn.attrs["src"] || next.attrs["alt"] !== drawn.attrs["alt"]) dom.replaceChildren(imageElement(next.attrs, source));
          drawn = next;
          return true;
        },
      };
    };
  },
  addProseMirrorPlugins() {
    return [new Plugin({
      key: new PluginKey("schotySafeImage"),
      appendTransaction: (transactions, _, state) => {
        if (!transactions.some((tr) => tr.docChanged)) return null;
        const unsafe: { from: number; to: number }[] = [];
        state.doc.descendants((node, pos) => {
          if (node.type.name === "image" && node.attrs["src"] !== null && !isSafeImageSrc(node.attrs["src"])) unsafe.push({ from: pos, to: pos + node.nodeSize });
          return !node.isTextblock;
        });
        if (!unsafe.length) return null;
        const tr = state.tr;
        for (const range of unsafe.reverse()) tr.delete(range.from, range.to);
        return tr;
      },
    })];
  },
});

/**
 * What a host adds to the shared schema's behaviour; none of it changes the schema. Without them the editor behaves as
 * the iOS page expects.
 */
export interface SchotyBehaviour {
  /** Where images load from (ADR 0108). */
  imageSource?: ImageSource | undefined;
  /** Typing "@" opens the host's people suggestions (ADR 0109): Mention's suggestion options (items, render). */
  mentionSuggestion?: MentionOptions["suggestion"] | undefined;
  /** A typed issue key that this resolves becomes an issue reference (ADR 0109). */
  resolveIssueKey?: ResolveIssueKey | undefined;
}

export function schotyExtensions(behaviour: SchotyBehaviour = {}): Extensions {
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
    SafeImage.configure({ allowBase64: false, inline: false, source: behaviour.imageSource }),
    Mention.configure({ HTMLAttributes: { class: "mention" }, ...(behaviour.mentionSuggestion && { suggestion: behaviour.mentionSuggestion }) }),
    // ADR 0085: the formats Huly's editor offers beyond StarterKit.
    Highlight,
    TextStyle,
    Color,
    Subscript,
    Superscript,
    TextAlign.configure({ types: ["heading", "paragraph"], alignments: ["left", "center", "right"] }),
    Mathematics.configure({ katexOptions: { throwOnError: false } }),
    IssueRef,
    IssueKeys.configure({ resolve: behaviour.resolveIssueKey }),
    MarkdownPaste,
    UnknownBlock,
    UnknownInline,
    UnknownMark,
  ];
}

export type { JSONContent };
