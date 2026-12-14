import { languageLabel } from "@schoty/editor/languages";
import { Fragment, useEffect, useState, type ReactNode } from "react";

type Highlighter = typeof import("@schoty/editor/highlight");
type HighlightNode = ReturnType<Highlighter["highlightCode"]>["nodes"][number];

/** The highlighter is its own chunk, loaded the first time a code block is shown (ADR 0094). */
let highlighter: Highlighter | undefined;
let loading: Promise<Highlighter> | undefined;
const load = () => loading ??= import("@schoty/editor/highlight").then((module) => (highlighter = module));

const render = (nodes: readonly HighlightNode[]): ReactNode[] => nodes.map((node, at) => typeof node === "string"
  ? <Fragment key={at}>{node}</Fragment>
  : <span key={at} className={node.className}>{render(node.children)}</span>);

/**
 * A stored code block as read: the text shows at once, then highlighted when the highlighter has loaded, with the
 * chosen (or a confidently detected) language in the top-right corner. Same markup as the editor's node view.
 */
export function CodeBlock({ code, language }: { code: string; language: unknown }) {
  const [module, setModule] = useState(highlighter);
  useEffect(() => {
    if (module) return;
    let live = true;
    load().then((loaded) => { if (live) setModule(loaded); }, () => undefined);
    return () => { live = false; };
  }, [module]);
  const result = module?.highlightCode(code, language);
  const label = languageLabel(language) ?? (result?.detected ? languageLabel(result.language) : undefined);
  return <div className="code-block" data-language={result?.language ?? (typeof language === "string" ? language : undefined)}>
    {label && <div className="code-block-bar"><span className="code-block-language">{label}</span></div>}
    {/* Focusable so a keyboard can scroll a long line (WCAG 2.1.1). */}
    <pre tabIndex={0}><code>{result ? render(result.nodes) : code}</code></pre>
  </div>;
}
