import { Extension, type JSONContent } from "@tiptap/core";
import { Plugin, PluginKey } from "@tiptap/pm/state";
import { normalizeLanguage } from "./languages.ts";
import { isSafeHref } from "./schema.ts";

type Mark = { type: string; attrs?: Record<string, unknown> };

const FENCE_OPEN = /^ {0,3}(```|~~~)\s*([a-z0-9][a-z0-9+#._-]{0,39})?\s*$/iu;
const HEADING = /^ {0,3}(#{1,6})\s+(.*?)\s*#*\s*$/u;
const RULE = /^ {0,3}([-*_])(?:\s*\1){2,}\s*$/u;
const QUOTE = /^ {0,3}>\s?(.*)$/u;
const ITEM = /^( *)([-*+]|\d{1,9}[.)])\s+(.*)$/u;
const TASK = /^\[([ xX])\]\s+(.*)$/u;
/** Inline Markdown: code, links, autolinks, bold, strike, italic, bare web addresses. */
const INLINE = /`([^`]+)`|\[([^\]]+)\]\(((?:[^()\s]|\([^()\s]*\))+)\)|<(https?:\/\/[^>\s]+)>|\*\*(.+?)\*\*|__(.+?)__|~~(.+?)~~|\*([^*\s](?:[^*]*[^*\s])?)\*|(?<![\w])_([^_\s](?:[^_]*[^_\s])?)_(?![\w])|(https?:\/\/[^\s<>()]+[^\s<>().,;:!?])/u;

/** Text with Markdown's inline marks as editor text nodes; unsafe links stay as their text. */
export function inline(text: string, marks: Mark[] = []): JSONContent[] {
  const out: JSONContent[] = [];
  let rest = text;
  const plain = (value: string) => { if (value) out.push({ type: "text", text: value, ...(marks.length && { marks }) }); };
  while (rest) {
    const match = INLINE.exec(rest);
    if (!match) { plain(rest); break; }
    plain(rest.slice(0, match.index));
    const [whole, code, label, href, auto, bold1, bold2, strike, italic1, italic2, bare] = match;
    const add = (type: string, attrs?: Record<string, unknown>) => [...marks.filter((mark) => mark.type !== type), { type, ...(attrs && { attrs }) }];
    if (code !== undefined) out.push({ type: "text", text: code, marks: [...marks.filter((mark) => mark.type === "link"), { type: "code" }] });
    // A link whose address the editor does not take stays as it was typed, address and all (ADR 0109, A05-18).
    else if (label !== undefined) { if (isSafeHref(href)) out.push(...inline(label, add("link", { href }))); else plain(whole); }
    else if (auto !== undefined || bare !== undefined) {
      const address = (auto ?? bare)!;
      const linked = isSafeHref(address) ? add("link", { href: address }) : marks;
      out.push({ type: "text", text: address, ...(linked.length && { marks: linked }) });
    } else if (bold1 !== undefined || bold2 !== undefined) out.push(...inline((bold1 ?? bold2)!, add("bold")));
    else if (strike !== undefined) out.push(...inline(strike, add("strike")));
    else out.push(...inline((italic1 ?? italic2)!, add("italic")));
    rest = rest.slice(match.index + whole.length);
  }
  return out;
}

/** Lines joined by line breaks, as one paragraph's or heading's content. */
const lines = (texts: string[]): JSONContent[] => texts.flatMap((text, at) => [...(at ? [{ type: "hardBreak" }] : []), ...inline(text)]);
const paragraph = (texts: string[]): JSONContent => {
  const content = lines(texts);
  return content.length ? { type: "paragraph", content } : { type: "paragraph" };
};

/** Markdown blocks as editor blocks. */
function blocks(source: string[]): JSONContent[] {
  const out: JSONContent[] = [];
  let at = 0;
  while (at < source.length) {
    const line = source[at]!;
    if (!line.trim()) { at++; continue; }
    const fence = FENCE_OPEN.exec(line);
    if (fence) {
      const close = new RegExp(`^ {0,3}${fence[1]!}\\s*$`, "u");
      const body: string[] = [];
      at++;
      while (at < source.length && !close.test(source[at]!)) body.push(source[at++]!);
      at++;
      const text = body.join("\n");
      out.push({ type: "codeBlock", attrs: { language: normalizeLanguage(fence[2]) }, ...(text && { content: [{ type: "text", text }] }) });
      continue;
    }
    const heading = HEADING.exec(line);
    if (heading) {
      const content = inline(heading[2]!);
      out.push({ type: "heading", attrs: { level: heading[1]!.length }, ...(content.length && { content }) });
      at++;
      continue;
    }
    if (RULE.test(line)) { out.push({ type: "horizontalRule" }); at++; continue; }
    if (QUOTE.test(line)) {
      const quoted: string[] = [];
      while (at < source.length && QUOTE.test(source[at]!)) quoted.push(QUOTE.exec(source[at++]!)![1]!);
      const content = blocks(quoted);
      out.push({ type: "blockquote", content: content.length ? content : [{ type: "paragraph" }] });
      continue;
    }
    const item = ITEM.exec(line);
    if (item) { at = list(source, at, out); continue; }
    const texts: string[] = [];
    while (at < source.length && source[at]!.trim() && !FENCE_OPEN.test(source[at]!) && !HEADING.test(source[at]!) && !RULE.test(source[at]!)
      && !QUOTE.test(source[at]!) && !ITEM.test(source[at]!)) texts.push(source[at++]!.trim());
    out.push(paragraph(texts));
  }
  return out;
}

/** One list from `start`: items of the same kind at its indent, each with its indented lines as nested content. */
function list(source: string[], start: number, out: JSONContent[]): number {
  const first = ITEM.exec(source[start]!)!;
  const indent = first[1]!.length;
  const ordered = /\d/u.test(first[2]!);
  const task = !ordered && TASK.test(first[3]!);
  const items: JSONContent[] = [];
  let at = start;
  while (at < source.length) {
    const item = ITEM.exec(source[at]!);
    if (!item || item[1]!.length !== indent || /\d/u.test(item[2]!) !== ordered || (!ordered && TASK.test(item[3]!) !== task)) break;
    const check = task ? TASK.exec(item[3]!) : null;
    const body = [check ? check[2]! : item[3]!];
    at++;
    // Continuation: indented deeper than the marker, or blank lines followed by such a line.
    while (at < source.length) {
      const line = source[at]!;
      const deeper = line.length - line.trimStart().length > indent;
      if (line.trim() && deeper) { body.push(line.slice(Math.min(indent + 2, line.length - line.trimStart().length))); at++; continue; }
      if (!line.trim() && at + 1 < source.length && source[at + 1]!.trim() && source[at + 1]!.length - source[at + 1]!.trimStart().length > indent) { body.push(""); at++; continue; }
      break;
    }
    const content = blocks(body);
    if (content[0]?.type !== "paragraph") content.unshift({ type: "paragraph" });
    items.push(task ? { type: "taskItem", attrs: { checked: check?.[1] !== " " }, content } : { type: "listItem", content });
  }
  const startNumber = ordered ? Number.parseInt(first[2]!, 10) : 1;
  out.push(task ? { type: "taskList", content: items }
    : ordered ? { type: "orderedList", ...(startNumber > 1 && startNumber <= 1_000_000 && { attrs: { start: startNumber } }), content: items }
    : { type: "bulletList", content: items });
  return at;
}

/** A block marker or an inline mark at the start of a line or in it: text that is worth converting. */
const LOOKS_LIKE = /^ {0,3}(?:#{1,6}\s|>|[-*+]\s|\d{1,9}[.)]\s|```|~~~)|`[^`\n]+`|\*\*[^*\n]+\*\*|\[[^\]\n]+\]\([^)\s]+\)|~~[^~\n]+~~/mu;

/**
 * Converts pasted plain-text Markdown to editor content (ADR 0109): headings, paragraphs with line breaks, bullet,
 * numbered and task lists (nested by indent), quotes, fenced code with its language, rules, and inline code, bold,
 * italic, strikethrough and links (http, https and mailto only). Undefined when the text has no Markdown in it.
 * Tables, images and HTML stay as text.
 */
export function markdownToContent(text: string): JSONContent[] | undefined {
  if (!LOOKS_LIKE.test(text)) return undefined;
  const content = blocks(text.replace(/\r\n?/gu, "\n").split("\n"));
  return content.length ? content : undefined;
}

/**
 * Pasting text that is only plain text (no HTML on the clipboard) and looks like Markdown inserts it converted. Ctrl+Shift+V
 * (⌘⇧V) pastes it as it is, and nothing is converted inside a code block.
 */
export const MarkdownPaste = Extension.create({
  name: "schotyMarkdownPaste",
  addProseMirrorPlugins() {
    const editor = this.editor;
    let plain = false;
    return [new Plugin({
      key: new PluginKey("schotyMarkdownPaste"),
      props: {
        handleKeyDown(_, event) {
          plain = event.shiftKey && (event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "v";
          return false;
        },
        handlePaste(view, event) {
          const asPlain = plain;
          plain = false;
          const data = event.clipboardData;
          if (asPlain || !data || data.getData("text/html") || view.state.selection.$from.parent.type.spec.code) return false;
          const content = markdownToContent(data.getData("text/plain"));
          if (!content) return false;
          // Marked as a paste, so the server's limits apply to it as to pasted HTML (ADR 0125).
          return editor.chain().focus().command(({ tr }) => { tr.setMeta("uiEvent", "paste"); return true; }).insertContent(content).run();
        },
      },
    })];
  },
});
