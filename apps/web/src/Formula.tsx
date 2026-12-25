import { drawFormula } from "@schoty/editor/formula";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { waitFor } from "./settled.ts";

type Katex = typeof import("katex")["default"];

/**
 * KaTeX and its stylesheet are their own chunk, loaded the first time a formula is shown as read, as the highlighter is
 * for code (CodeBlock.tsx): reading a comment loads neither the editor nor KaTeX unless the text holds a formula.
 */
let katex: Katex | undefined;
let loading: Promise<Katex> | undefined;
const load = () => loading ??= Promise.all([import("katex"), import("katex/dist/katex.min.css")]).then(([module]) => (katex = module.default));

/** KaTeX's fonts by what is drawn in them (its stylesheet's rules; the rarer cuts come when they come). */
const faces = [
  [".katex", "KaTeX_Main"], [".mathbf, .textbf", "bold 1em KaTeX_Main"], [".mathit, .textit", "italic 1em KaTeX_Main"], [".mathnormal", "italic 1em KaTeX_Math"],
  [".boldsymbol", "italic bold 1em KaTeX_Math"], [".amsrm, .mathbb, .textbb", "KaTeX_AMS"], [".mathcal", "KaTeX_Caligraphic"], [".mathfrak, .textfrak", "KaTeX_Fraktur"],
  [".mathtt, .texttt", "KaTeX_Typewriter"], [".mathscr, .textscr", "KaTeX_Script"], [".mathsf, .textsf", "KaTeX_SansSerif"],
  [".delimsizing.size1, .delim-size1, .small-op", "KaTeX_Size1"], [".delimsizing.size2, .large-op", "KaTeX_Size2"], [".delimsizing.size3", "KaTeX_Size3"], [".delimsizing.size4, .delim-size4", "KaTeX_Size4"],
] as const;
/** Asked for in this tab, whatever came of it: one that cannot be loaded is not waited for again. */
const asked = new Set<string>();

/**
 * The fonts the formulas in `view` are drawn in and that this tab has not loaded: a formula is blank until its fonts are here, so
 * a view with one waits for them (`useReads`). Undefined when there are none to load.
 */
export function formulaFonts(view: Element): Promise<unknown> | undefined {
  const needed = view.querySelector(".katex") ? faces.filter(([where, font]) => !asked.has(font) && view.querySelector(where)) : [];
  if (needed.length === 0) return undefined;
  return Promise.allSettled(needed.map(([, font]) => { asked.add(font); return document.fonts.load(font.startsWith("KaTeX") ? `1em ${font}` : font); }));
}

/**
 * A stored formula as read (ADR 0085 item 5): its LaTeX text shows at once and stays if KaTeX cannot be loaded; once
 * it has, KaTeX draws it into the same markup the editor's node view uses (`data-type`), so one set of rules styles
 * both. KaTeX writes its own generated markup (errors included), never the text as HTML. A formula that is too long, too
 * deep or that KaTeX fails on (`drawFormula`) stays its LaTeX text, so nobody can write one that breaks the page for others.
 */
export function Formula({ latex, block = false, plain = false }: { latex: string; block?: boolean; /** Its text has drawn as many formulas as it may (`formulaBudget`): this one stays its source. */ plain?: boolean }) {
  const [module, setModule] = useState(katex);
  /** The formula that could not be drawn, if any. */
  const [refused, setRefused] = useState<string>();
  const box = useRef<HTMLElement>(null);
  useLayoutEffect(() => {
    if (module || plain) return;
    let live = true;
    const loaded = load();
    loaded.then((now) => { if (live) setModule(() => now); }, () => undefined);
    // Its text would turn into the formula a moment after the view it is in was shown.
    waitFor(loaded);
    return () => { live = false; };
  }, [module, plain]);
  useLayoutEffect(() => {
    if (module && !plain && box.current && !drawFormula(module, box.current, latex, block)) setRefused(latex);
  }, [module, latex, block, plain]);
  // A formula of its own line that is wider than the text scrolls in its box: a tab stop then, and only then, as a table's (RichView).
  const [scrolls, setScrolls] = useState(false);
  useEffect(() => {
    const element = box.current;
    if (!block || !element) return;
    const observer = new ResizeObserver(() => { setScrolls(element.scrollWidth > element.clientWidth + 1); });
    observer.observe(element);
    return () => { observer.disconnect(); };
  }, [module, latex, block, plain]);
  if (!module || plain || refused === latex) return block ? <pre className="math-source"><code>{latex}</code></pre> : <code className="math-source">{latex}</code>;
  const set = (element: HTMLElement | null) => { box.current = element; };
  return block ? <div data-type="block-math" data-latex={latex}><div ref={set} className="block-math-inner" {...(scrolls && { tabIndex: 0, role: "region", "aria-label": "Formula, scrolls sideways" })} /></div> : <span ref={set} data-type="inline-math" data-latex={latex} />;
}
