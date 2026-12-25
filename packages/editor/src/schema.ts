import { Extension, Mark, Node, textblockTypeInputRule, type Editor, type Extensions, type JSONContent, type NodeViewRendererProps } from "@tiptap/core";
import CodeBlock from "@tiptap/extension-code-block";
import Highlight from "@tiptap/extension-highlight";
import Image, { type ImageOptions } from "@tiptap/extension-image";
import { TaskItem, TaskList } from "@tiptap/extension-list";
import Mention, { type MentionOptions } from "@tiptap/extension-mention";
import { BlockMath, InlineMath } from "@tiptap/extension-mathematics";
import Subscript from "@tiptap/extension-subscript";
import Superscript from "@tiptap/extension-superscript";
import { TableCell, TableHeader, TableKit } from "@tiptap/extension-table";
import TextAlign from "@tiptap/extension-text-align";
import { Fragment, Slice, type Node as PMNode, type NodeType } from "@tiptap/pm/model";
import { Plugin, PluginKey, TextSelection } from "@tiptap/pm/state";
import { Color, TextStyle } from "@tiptap/extension-text-style";
import StarterKit from "@tiptap/starter-kit";
import katex from "katex";
import { drawFormula, formulaBudget } from "./formula.ts";
import { IssueKeys, type ResolveIssueKey } from "./issue-keys.ts";
import { normalizeLanguage } from "./languages.ts";
import { MarkdownPaste } from "./markdown.ts";
import { textColorName } from "./colors.ts";

/** Canonical rich-text schema version stored with every document (RichTextDoc.schemaVersion). */
export const SCHEMA_VERSION = 1;

/** A UUID as the server takes it (richtext idValid): lowercase, hyphenated, not nil. */
export const UUID = /^(?!0{8}-0{4}-0{4}-0{4}-0{12}$)[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const ATTACHMENT_PREFIX = "schoty-attachment:";

/** The attachment id of a `schoty-attachment:<uuid>` address, else undefined. */
export function attachmentId(src: unknown): string | undefined {
  if (typeof src !== "string" || !src.startsWith(ATTACHMENT_PREFIX)) return undefined;
  const id = src.slice(ATTACHMENT_PREFIX.length);
  return UUID.test(id) ? id : undefined;
}

/** Length in UTF-8 bytes, as the server counts (Go's len). */
export const byteLength = (text: string) => new TextEncoder().encode(text).length;

/**
 * The server's address rule (richtext urlAllowed, ADR 0005), so the editor never keeps an address the server refuses
 * (A05-14): at most 2048 bytes, no white space, control characters or backslash, only well-formed %-escapes, no user
 * name; http(s) with `//` and a host (an image: https only), or (a link) mailto with an address and no encoded line break.
 */
function urlAllowed(raw: unknown, image: boolean): raw is string {
  if (typeof raw !== "string" || raw === "" || byteLength(raw) > 2048 || /[\s\p{Cc}\\]/u.test(raw) || /%(?![0-9a-f]{2})/iu.test(raw)) return false;
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return false;
  }
  if (!image && url.protocol === "mailto:") return url.pathname !== "" && !/%0[ad]/iu.test(raw);
  const authority = /^[a-z][a-z0-9+.-]*:\/\/([^/?#]*)/iu.exec(raw)?.[1];
  return (url.protocol === "https:" || (!image && url.protocol === "http:")) && authority !== undefined && !authority.includes("@") && url.hostname !== "";
}

/** Links: http(s) and mailto only, as the server takes them. Everything else (javascript:, data:, file:, relative) is dropped. */
export function isSafeHref(href: unknown): href is string {
  return urlAllowed(href, false);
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
  return attachmentId(src) !== undefined || urlAllowed(src, true);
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
    // Read back from the chip's own HTML, so a copied reference pastes with its id (A05-14).
    id: { default: null, parseHTML: (element) => element.getAttribute("data-issue-ref") },
    key: { default: null, parseHTML: (element) => element.querySelector(".issue-ref-key")?.textContent ?? null },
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

const hex2 = (n: number) => n.toString(16).padStart(2, "0");

/**
 * A CSS colour as the #rrggbb the server takes (ADR 0085), else undefined. Browsers put colours on the clipboard as
 * `rgb(r, g, b)`, so copied coloured text keeps its colour (A05-21); #rgb and, where the page can compute it, a named
 * colour are turned the same way. A colour that is not opaque has no #rrggbb and is left out.
 */
export function hexColor(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const color = value.trim();
  if (/^#[0-9a-f]{6}$/iu.test(color)) return color;
  if (/^#[0-9a-f]{3}$/iu.test(color)) return `#${[...color.slice(1)].map((digit) => digit + digit).join("")}`.toLowerCase();
  const rgb = /^rgba?\(\s*(\d{1,3})\s*[,\s]\s*(\d{1,3})\s*[,\s]\s*(\d{1,3})\s*(?:[,/]\s*(1|1\.0*|100%)\s*)?\)$/iu.exec(color);
  if (rgb) {
    const channels = rgb.slice(1, 4).map(Number);
    return channels.every((n) => n <= 255) ? `#${channels.map(hex2).join("")}` : undefined;
  }
  // A named colour ("red"): the page computes it as rgb(); without a browser (or for "transparent") it is left out.
  if (!/^[a-z]{3,20}$/iu.test(color) || typeof document === "undefined" || !document.body || typeof getComputedStyle === "undefined") return undefined;
  const probe = document.createElement("span");
  probe.style.color = color;
  if (!probe.style.color) return undefined;
  document.body.append(probe);
  const computed = getComputedStyle(probe).color;
  probe.remove();
  return computed.startsWith("rgb(") ? hexColor(computed) : undefined;
}

/** The text colour, read from pasted HTML as #rrggbb (A05-21); the rest is Tiptap's Color. */
const HexColor = Color.extend({
  addGlobalAttributes() {
    return (this.parent?.() ?? []).map((global) => {
      const color = global.attributes["color"];
      if (!color) return global;
      return { ...global, attributes: { ...global.attributes, color: { ...color,
        parseHTML: (element: HTMLElement) => hexColor(color.parseHTML?.(element)) ?? null,
        // The stored colour stays in the style, so copied text keeps it anywhere; the name is for the page's stylesheet.
        renderHTML: (attributes: Record<string, unknown>) => {
          const name = textColorName(attributes["color"]);
          return { ...color.renderHTML?.(attributes), ...(name && { "data-text-color": name }) };
        } } } };
    });
  },
});

/** A checklist item whose box is disabled where the text is read-only: Tiptap leaves it looking live and ignores the click. */
const ReadableTaskItem = TaskItem.extend({
  addNodeView() {
    const create = this.parent?.();
    if (!create) return null;
    return (props) => {
      const view = create(props);
      const box = view.dom instanceof HTMLElement ? view.dom.querySelector("input") : null;
      if (box && !props.editor.isEditable) box.disabled = true;
      return view;
    };
  },
});

/** A pasted cell's colspan or rowspan as the server takes it (1–100); any other is 1 (ADR 0117). */
const pastedSpan = (element: HTMLElement, name: string) => {
  const span = Number(element.getAttribute(name) ?? 1);
  return Number.isInteger(span) && span >= 1 && span <= 100 ? span : 1;
};

/**
 * Table cells whose pasted span the server refuses are read as ordinary cells, before the table is laid out, so a cell
 * with colspan 200 does not widen every other row to 200 cells (A05-23). Their column widths go with the span.
 */
const spannedCell = <T extends typeof TableCell | typeof TableHeader>(cell: T) => cell.extend({
  addAttributes() {
    const parent = (this.parent?.() ?? {}) as Record<string, { parseHTML?: (element: HTMLElement) => unknown }>;
    const sane = (element: HTMLElement) => pastedSpan(element, "colspan") === Number(element.getAttribute("colspan") ?? 1);
    return {
      ...parent,
      colspan: { default: 1, parseHTML: (element: HTMLElement) => pastedSpan(element, "colspan") },
      rowspan: { default: 1, parseHTML: (element: HTMLElement) => pastedSpan(element, "rowspan") },
      colwidth: { ...parent["colwidth"], default: null, parseHTML: (element: HTMLElement) => sane(element) ? parent["colwidth"]?.parseHTML?.(element) ?? null : null },
    };
  },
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

/** Whether an attachment is one of the edited issue's own images, which the server takes in its text (ADR 0108). */
export type OwnsAttachment = (id: string) => boolean;

/**
 * The fragment with every `schoty-attachment:` image that `owns` refuses replaced by a paragraph of its alt text (the file
 * name), or removed when it has none: the server refuses another issue's attachment on write (ADR 0108, A05-14).
 */
function foreignImagesAsText(fragment: Fragment, owns: OwnsAttachment): Fragment {
  const nodes: PMNode[] = [];
  fragment.forEach((node) => {
    const id = node.type.name === "image" ? attachmentId(node.attrs["src"]) : undefined;
    if (id !== undefined && !owns(id)) {
      const alt = typeof node.attrs["alt"] === "string" ? node.attrs["alt"].trim() : "";
      if (alt) nodes.push(node.type.schema.nodes["paragraph"]!.create(null, node.type.schema.text(alt)));
    } else nodes.push(node.isLeaf ? node : node.copy(foreignImagesAsText(node.content, owns)));
  });
  return Fragment.from(nodes);
}

/**
 * Images whose address the server refuses (ADR 0005: only `schoty-attachment:<uuid>` or https) never enter the document:
 * pasted or dropped HTML skips them, and any other insertion (commands, JSON content) has them removed in the same
 * step, so one pasted image cannot make every later save fail. An image without an address (a stored one the editor
 * neutralized on load) is left alone until it is edited, like the rest of loaded content. With a `source` option the
 * host decides where each image loads from (ADR 0108); without it (the iOS page) the stored address is used.
 */
const SafeImage = Image.extend<ImageOptions & { source: ImageSource | undefined; ownsAttachment: OwnsAttachment | undefined }>({
  addOptions() {
    return { ...(this.parent?.() as ImageOptions), source: undefined, ownsAttachment: undefined };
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
    const owns = this.options.ownsAttachment;
    return [new Plugin({
      key: new PluginKey("schotySafeImage"),
      // Pasted or dropped content: an attachment image that is not the edited issue's own becomes its name (A05-14).
      ...(owns && { props: { transformPasted: (slice: Slice) => new Slice(foreignImagesAsText(slice.content, owns), slice.openStart, slice.openEnd) } }),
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
  /**
   * Which attachment images pasted or dropped content may keep: the edited issue's own (ADR 0108). Any other becomes its
   * name as text (A05-14); without it (the iOS page) every attachment image is kept.
   */
  ownsAttachment?: OwnsAttachment | undefined;
  /** Typing "@" opens the host's people suggestions (ADR 0109): Mention's suggestion options (items, render). */
  mentionSuggestion?: MentionOptions["suggestion"] | undefined;
  /** A typed issue key that this resolves becomes an issue reference (ADR 0109). */
  resolveIssueKey?: ResolveIssueKey | undefined;
  /**
   * Called when a paste or drop is refused because the text would be over a limit of the server (ADR 0125), so the host
   * can say why. Without it the paste is still refused.
   */
  onPasteRefused?: ((limit: DocumentLimit) => void) | undefined;
}

/** A limit of the server's (richtext.Validate) that a document is over: nesting, number of nodes, or size. */
export type DocumentLimit = "depth" | "nodes" | "bytes";
export const MAX_DEPTH = 64;
export const MAX_NODES = 10_000;
export const MAX_DOC_BYTES = 1_000_000;

/**
 * The limit the server would refuse this editor document for, counted as the server counts the stored document: every
 * node (a run of text included) is one, a top-level block is at depth 1, and the JSON is at most 1 MB (A05-22).
 */
export function documentLimit(doc: PMNode): DocumentLimit | undefined {
  let nodes = 0;
  let deep = false;
  const walk = (node: PMNode, depth: number) => {
    node.forEach((child) => {
      nodes += 1;
      if (depth > MAX_DEPTH) deep = true;
      if (!deep && nodes <= MAX_NODES) walk(child, depth + 1);
    });
  };
  walk(doc, 1);
  if (deep) return "depth";
  if (nodes > MAX_NODES) return "nodes";
  return byteLength(JSON.stringify(doc.toJSON())) > MAX_DOC_BYTES ? "bytes" : undefined;
}

/**
 * A paste or drop that would make the text one the server refuses for its nesting, number of nodes or size is not
 * applied (ADR 0125): the text stays as it was and saveable, and the host is told why.
 */
const DocumentLimits = Extension.create<{ onRefused: ((limit: DocumentLimit) => void) | undefined }>({
  name: "schotyDocumentLimits",
  addOptions: () => ({ onRefused: undefined }),
  addProseMirrorPlugins() {
    const refused = this.options.onRefused;
    return [new Plugin({
      key: new PluginKey("schotyDocumentLimits"),
      filterTransaction: (tr) => {
        const event: unknown = tr.getMeta("uiEvent");
        if (!tr.docChanged || (event !== "paste" && event !== "drop")) return true;
        const limit = documentLimit(tr.doc);
        if (limit) refused?.(limit);
        return limit === undefined;
      },
    })];
  },
});

/** Where the formulas stand that a document draws, within what one text may cost (`formulaBudget`). */
const drawnFormulas = new WeakMap<PMNode, Set<number>>();
function drawsFormula(doc: PMNode, at: number): boolean {
  let drawn = drawnFormulas.get(doc);
  if (!drawn) {
    const found = new Set<number>();
    const budget = formulaBudget();
    doc.descendants((node, pos) => { if ((node.type.name === "inlineMath" || node.type.name === "blockMath") && budget.next(String(node.attrs["latex"] ?? ""))) found.add(pos); });
    drawnFormulas.set(doc, drawn = found);
  }
  return drawn.has(at);
}

/** The formula nodes in the extension's own markup, drawn within the limits of formula.ts (REV1-1). */
const formulaView = (kind: "inline-math" | "block-math") => () => ({ node, view, getPos }: Pick<NodeViewRendererProps, "node" | "view" | "getPos">) => {
  const block = kind === "block-math";
  const latex = String(node.attrs["latex"] ?? "");
  const dom = document.createElement(block ? "div" : "span");
  dom.className = "tiptap-mathematics-render";
  dom.dataset["type"] = kind;
  dom.dataset["latex"] = latex;
  const box = block ? dom.appendChild(document.createElement("div")) : dom;
  if (block) box.className = "block-math-inner";
  if (!drawsFormula(view.state.doc, getPos() ?? -1)) box.textContent = latex;
  if (box.textContent || !drawFormula(katex, box, latex, false)) dom.classList.add(`${kind}-error`);
  return { dom };
};
const BoundedInlineMath = InlineMath.extend({ addNodeView: formulaView("inline-math") });
const BoundedBlockMath = BlockMath.extend({ addNodeView: formulaView("block-math") });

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
    ReadableTaskItem.configure({ nested: true }),
    TableKit.configure({ table: { resizable: false }, tableCell: false, tableHeader: false }),
    spannedCell(TableCell),
    spannedCell(TableHeader),
    SafeImage.configure({ allowBase64: false, inline: false, source: behaviour.imageSource, ownsAttachment: behaviour.ownsAttachment }),
    Mention.configure({ HTMLAttributes: { class: "mention" }, ...(behaviour.mentionSuggestion && { suggestion: behaviour.mentionSuggestion }) }),
    // ADR 0085: the formats Huly's editor offers beyond StarterKit.
    Highlight,
    TextStyle,
    HexColor,
    Subscript,
    Superscript,
    TextAlign.configure({ types: ["heading", "paragraph"], alignments: ["left", "center", "right"] }),
    BoundedInlineMath,
    BoundedBlockMath,
    IssueRef,
    IssueKeys.configure({ resolve: behaviour.resolveIssueKey }),
    MarkdownPaste,
    DocumentLimits.configure({ onRefused: behaviour.onPasteRefused }),
    UnknownBlock,
    UnknownInline,
    UnknownMark,
  ];
}

export type { JSONContent };
