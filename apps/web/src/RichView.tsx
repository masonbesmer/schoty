import type { RichTextDoc } from "@schoty/sdk";
import { textColorName } from "@schoty/editor/colors";
import { formulaBudget } from "@schoty/editor/formula";
import { Component, Fragment, useEffect, useRef, useState, type MouseEvent, type ReactNode } from "react";
import { CodeBlock } from "./CodeBlock.tsx";
import { Formula } from "./Formula.tsx";

type RichNode = { type?: string; text?: string; attrs?: Record<string, unknown>; marks?: { type: string; attrs?: Record<string, unknown> }[]; content?: RichNode[] };
const text = (value: unknown) => typeof value === "string" ? value : undefined;
/** How deep a text may nest; the server stores 64 levels. What is deeper shows as its plain text. */
const MAX_DEPTH = 100;
/** How many columns the spans of one table row may ask for; a browser's table layout costs all of them. */
const MAX_COLUMNS = 200;

const INLINE = new Set(["text", "mention", "issueRef", "inlineMath"]);

/** The words of a part of a text, one block a line. It does not recurse, so it holds for a text of any depth. */
export function plainText(nodes: RichNode[]): string {
  let out = "";
  const left = [...nodes].reverse();
  for (let node = left.pop(); node; node = left.pop()) {
    if (out && !out.endsWith("\n") && !INLINE.has(node.type ?? "")) out += "\n";
    out += text(node.text) ?? text(node.attrs?.latex) ?? (node.type === "mention" ? `@${text(node.attrs?.label) ?? "someone"}` : node.type === "issueRef" ? text(node.attrs?.key) ?? "" : "");
    for (let at = (node.content?.length ?? 0) - 1; at >= 0; at--) { const child = node.content?.[at]; if (child) left.push(child); }
  }
  return out.trim();
}
/**
 * Keeps a fault in one text (a description, a comment, the other version in a conflict) to itself (REV1-1): anyone who may
 * comment writes texts that others open, and without this an error in drawing one takes the whole app away for all of them.
 * The words are shown instead, without their formatting; another version of the text is tried anew.
 */
export class RichBoundary extends Component<{ doc: RichTextDoc | undefined; children: ReactNode }, { failed: boolean; doc: RichTextDoc | undefined }> {
  override state = { failed: false, doc: this.props.doc };
  static getDerivedStateFromError() { return { failed: true }; }
  static getDerivedStateFromProps(props: { doc: RichTextDoc | undefined }, state: { doc: RichTextDoc | undefined }) {
    return props.doc === state.doc ? null : { doc: props.doc, failed: false };
  }
  override render() {
    if (!this.state.failed) return this.props.children;
    const words = plainText(this.props.doc?.content ?? []);
    return <div className="rich-text">
      <p className="muted">This text could not be shown with its formatting.</p>
      {words && <p style={{ whiteSpace: "pre-wrap" }}>{words}</p>}
    </div>;
  }
}

/** The editor's rule (isSafeHref), kept here so reading a comment does not load the editor. */
const safeHref = (value: unknown) => {
  if (typeof value !== "string" || value.length > 2048) return undefined;
  try { return ["https:", "http:", "mailto:"].includes(new URL(value).protocol) ? value : undefined; } catch { return undefined; }
};
const UNAVAILABLE = "Unavailable reference";

/** ADR 0085 alignment; anything but center or right is the default. */
const align = (node: RichNode) => {
  const side = node.attrs?.textAlign;
  return side === "center" || side === "right" ? { textAlign: side } as const : undefined;
};

/** A cell's colspan or rowspan as the server and the editor take it (1 to 100, ADR 0117); anything else is no span. */
const span = (value: unknown) => typeof value === "number" && Number.isInteger(value) && value > 1 && value <= 100 ? value : undefined;
/** A numbered list's first number (1 to 1,000,000) and its numbering (1, A, a, I, i), as the server stores them. */
const listStart = (value: unknown) => typeof value === "number" && Number.isInteger(value) && value > 1 && value <= 1_000_000 ? value : undefined;
const listType = (value: unknown) => value === "A" || value === "a" || value === "I" || value === "i" ? value : undefined;

/**
 * A table as read (R03b-1): the grid the editor draws, in a box of its own that scrolls sideways when the table is wider
 * than the text, so a wide table never widens the page (R03-6). Only a box that does scroll is a tab stop, named as a
 * region, so a keyboard can pan it (WCAG 2.1.1) and tables that fit add no stops.
 */
function TableBox({ children }: { children: ReactNode }) {
  const box = useRef<HTMLDivElement>(null);
  const [scrolls, setScrolls] = useState(false);
  useEffect(() => {
    const element = box.current;
    if (!element) return;
    const observer = new ResizeObserver(() => { setScrolls(element.scrollWidth > element.clientWidth + 1); });
    observer.observe(element);
    return () => { observer.disconnect(); };
  }, []);
  return <div ref={box} className="rich-table" {...(scrolls && { tabIndex: 0, role: "region", "aria-label": "Table, scrolls sideways" })}>
    <table><tbody>{children}</tbody></table>
  </div>;
}

/** Where an issue reference leads: its address and what a plain click does instead of a page load. */
export type IssueLink = (key: string) => { href: string; onClick?: (event: MouseEvent<HTMLAnchorElement>) => void };

/** Whether each cell of a row keeps its colspan: as long as the row stays within MAX_COLUMNS. */
const spanned = (row: RichNode) => {
  let columns = 0;
  return (row.content ?? []).map((cell) => {
    const wide = span(cell.attrs?.colspan) ?? 1;
    const kept = columns + wide <= MAX_COLUMNS;
    columns += kept ? wide : 1;
    return kept;
  });
};

/**
 * Renders stored rich text without an editor: every node and mark the editor's schema can store (packages/editor
 * schema.ts), drawn as the editor draws it; styles.css holds the rules both share. Mentions read "@Name" and issue
 * references are chips with the title and status the server added for readers who may see them. It reads no context,
 * so it can be drawn anywhere (and in a unit test).
 * `image`: the address of an attachment image of the text's issue (ADR 0108); without it images show as placeholders.
 */
export function RichView(props: RichViewProps) {
  return <RichBoundary doc={props.doc}><RichBody {...props} /></RichBoundary>;
}

type RichViewProps = { doc: RichTextDoc; image?: ((src: string) => string | undefined) | undefined; issueLink?: IssueLink | undefined };

function RichBody({ doc, image, issueLink }: RichViewProps) {
  const formulas = formulaBudget();
  const render = (node: RichNode, at: number, depth: number, code = false, wide = true): ReactNode => {
    if (depth > MAX_DEPTH) return <Fragment key={at}>{plainText([node])}</Fragment>;
    const wides = node.type === "tableRow" ? spanned(node) : [];
    const children = node.content?.map((child, index) => render(child, index, depth + 1, code || node.type === "codeBlock", wides[index]));
    switch (node.type) {
      case "text": if (!code && node.text === UNAVAILABLE && !node.marks?.length) return <span key={at} className="issue-ref unavailable">{UNAVAILABLE}</span>;
        return <Fragment key={at}>{(node.marks ?? []).reduce<ReactNode>((inner, mark) => {
        if (mark.type === "bold") return <strong>{inner}</strong>;
        if (mark.type === "italic") return <em>{inner}</em>;
        if (mark.type === "strike") return <s>{inner}</s>;
        if (mark.type === "code") return <code>{inner}</code>;
        if (mark.type === "underline") return <u>{inner}</u>;
        if (mark.type === "highlight") return <mark>{inner}</mark>;
        if (mark.type === "subscript") return <sub>{inner}</sub>;
        if (mark.type === "superscript") return <sup>{inner}</sup>;
        const color = mark.type === "textStyle" ? text(mark.attrs?.color) : undefined;
        if (color && /^#[0-9a-f]{6}$/iu.test(color)) return <span style={{ color }} data-text-color={textColorName(color)}>{inner}</span>;
        const link = mark.type === "link" ? safeHref(mark.attrs?.href) : undefined;
        return link ? <a href={link} target="_blank" rel="noopener noreferrer nofollow">{inner}</a> : inner;
      }, node.text ?? "")}</Fragment>;
      case "paragraph": return <p key={at} style={align(node)}>{children}</p>;
      // A heading reads as one in the comment box and once posted, without entering the page's outline (A05-1).
      case "heading": return <p key={at} style={align(node)} className="rich-heading" data-level={typeof node.attrs?.level === "number" ? node.attrs.level : 1}>{children}</p>;
      case "inlineMath": return <Formula key={at} latex={text(node.attrs?.latex) ?? ""} plain={!formulas.next(text(node.attrs?.latex) ?? "")} />;
      case "blockMath": return <Formula key={at} block latex={text(node.attrs?.latex) ?? ""} plain={!formulas.next(text(node.attrs?.latex) ?? "")} />;
      case "bulletList": return <ul key={at}>{children}</ul>;
      case "orderedList": return <ol key={at} start={listStart(node.attrs?.start)} type={listType(node.attrs?.type)}>{children}</ol>;
      case "taskList": return <ul key={at} className="task-list">{children}</ul>;
      case "listItem": return <li key={at}>{children}</li>;
      // The editor's markup (box, then the item's blocks in one element), so box and text share a line (R03b-2).
      case "taskItem": return <li key={at} data-checked={node.attrs?.checked === true}>
        <input type="checkbox" disabled checked={node.attrs?.checked === true} aria-label="Task item" /><div>{children}</div>
      </li>;
      case "blockquote": return <blockquote key={at}>{children}</blockquote>;
      case "codeBlock": return <CodeBlock key={at} code={(node.content ?? []).map((child) => child.text ?? "").join("")} language={node.attrs?.language} />;
      case "hardBreak": return <br key={at} />;
      case "horizontalRule": return <hr key={at} />;
      case "table": return <TableBox key={at}>{children}</TableBox>;
      case "tableRow": return <tr key={at}>{children}</tr>;
      case "tableHeader": return <th key={at} colSpan={wide ? span(node.attrs?.colspan) : undefined} rowSpan={span(node.attrs?.rowspan)}>{children}</th>;
      case "tableCell": return <td key={at} colSpan={wide ? span(node.attrs?.colspan) : undefined} rowSpan={span(node.attrs?.rowspan)}>{children}</td>;
      case "mention": return <span key={at} className="mention">@{text(node.attrs?.label) ?? "someone"}</span>;
      case "issueRef": {
        const key = text(node.attrs?.key) ?? "";
        const title = text(node.attrs?.title);
        const status = text(node.attrs?.statusName);
        const inner = <><span className="issue-ref-key">{key}</span>{title && <> <span className="issue-ref-title">{title}</span></>}{status && <> <span className="issue-ref-status">{status}</span></>}</>;
        const link = issueLink?.(key);
        return link ? <a key={at} className="issue-ref" href={link.href} onClick={link.onClick}>{inner}</a> : <span key={at} className="issue-ref">{inner}</span>;
      }
      case "image": {
        // As the editor draws it (ADR 0108): the issue's attachment image, an https image as a link that is not loaded (A05-11).
        const src = text(node.attrs?.src);
        const alt = text(node.attrs?.alt);
        const url = src === undefined ? undefined : image?.(src);
        if (url) return <img key={at} className="schoty-image" src={url} alt={alt ?? ""} />;
        if (src && /^https:/iu.test(src)) return <span key={at} className="image-placeholder">External image (not loaded) <a href={src} target="_blank" rel="noopener noreferrer nofollow">{src}</a></span>;
        return <span key={at} className="muted">[Image{alt ? `: ${alt}` : ""}]</span>;
      }
      default: return children ? <Fragment key={at}>{children}</Fragment> : <span key={at} className="muted">[Unsupported content]</span>;
    }
  };
  return <div className="rich-text">{(doc.content as RichNode[]).map((node, at) => render(node, at, 1))}</div>;
}
