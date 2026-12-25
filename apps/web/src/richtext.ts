/** Plain helpers over stored rich text (ADR 0005 documents), shared by the comment box, the description and the session screen. */
type Node = { type?: string; text?: string; attrs?: Record<string, unknown>; content?: Node[] };

/** Blocks that are only what they hold: with nothing but spaces in them a comment has nothing to say (A05-5). */
const containers = new Set(["doc", "paragraph", "heading", "codeBlock", "blockquote", "bulletList", "orderedList", "listItem", "taskList", "taskItem",
  "table", "tableRow", "tableCell", "tableHeader"]);

/** True when the text holds nothing but spaces and line breaks: an empty code block or list is not sent either (A05-5). */
export const blank = (node: Node): boolean => node.type === "text" ? !node.text?.trim() : node.type === "hardBreak" ? true
  : containers.has(node.type ?? "") && (node.content ?? []).every(blank);

/**
 * The document without the empty paragraphs at its end: Enter leaves them there (A17-4), and so does the editor after a
 * list, code block or table that ends the text, the moment it takes the selection (R09b-3). They are not sent and are
 * no edit: compare `trimmed` documents before calling a text changed.
 */
export const trimmed = <T extends { content: readonly unknown[] }>(doc: T): T => {
  const content = [...doc.content] as Node[];
  while (content.length > 0 && content.at(-1)?.type === "paragraph" && (content.at(-1)?.content ?? []).every((node) => node.type === "hardBreak")) content.pop();
  return { ...doc, content };
};

/** JSON with object keys sorted and null, absent or empty-object values left out, so the same document compares equal however it was written. */
const canonical = (value: unknown): unknown => {
  if (Array.isArray(value)) return value.map(canonical);
  if (value === null || typeof value !== "object") return value;
  const empty = (item: unknown) => item === null || item === undefined || (typeof item === "object" && !Array.isArray(item) && Object.keys(item).length === 0);
  return Object.fromEntries(Object.entries(value).map(([name, item]) => [name, canonical(item)] as const).filter(([, item]) => !empty(item))
    .sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0));
};

/**
 * Whether two documents are the same text. The server answers a save with its canonical form, keys in another order
 * (ADR 0117 §4), so comparing the JSON strings never matched and a saved description stayed "unsaved" (A05-4).
 */
export const sameDoc = (a: unknown, b: unknown) => JSON.stringify(canonical(a)) === JSON.stringify(canonical(b));

/** An issue reference by its id alone: the key, title and status beside it are the server's, read anew from the issue it names. */
const bare = (value: unknown): unknown => {
  if (Array.isArray(value)) return value.map(bare);
  if (value === null || typeof value !== "object") return value;
  const node = value as Node;
  if (node.type === "issueRef") return { ...node, attrs: { id: node.attrs?.id } };
  return Object.fromEntries(Object.entries(value).map(([name, item]) => [name, bare(item)]));
};

/** Whether the person's text is the same: a mentioned issue that was renamed or moved on since is no edit of the text. */
export const sameText = (a: unknown, b: unknown) => sameDoc(bare(a), bare(b));

const attr = (node: Node, name: string) => { const value = node.attrs?.[name]; return typeof value === "string" ? value : ""; };

const blocks = new Set(["paragraph", "heading", "codeBlock", "listItem", "taskItem", "tableRow", "blockMath", "horizontalRule"]);

/** The document as plain text, a line per block, for copying out of a tab whose session ended (A01-1, A09-3). */
export function plainText(doc: Node): string {
  const out: string[] = [];
  const walk = (node: Node) => {
    if (node.type === "text") out.push(node.text ?? "");
    else if (node.type === "hardBreak") out.push("\n");
    else if (node.type === "mention") out.push(`@${attr(node, "label")}`);
    else if (node.type === "issueRef") out.push(attr(node, "key"));
    else if (node.type === "inlineMath" || node.type === "blockMath") out.push(attr(node, "latex"));
    else if (node.type === "tableCell" || node.type === "tableHeader") { (node.content ?? []).forEach(walk); out.push("\t"); return; }
    (node.content ?? []).forEach(walk);
    if (blocks.has(node.type ?? "")) out.push("\n");
  };
  walk(doc);
  return out.join("").replace(/\t\n/gu, "\n").replace(/\n{3,}/gu, "\n\n").trim();
}
