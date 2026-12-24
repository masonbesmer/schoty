import type katexModule from "katex";

type Katex = Pick<typeof katexModule, "render">;

/** The longest formula that is drawn. The server stores up to 10,000 characters; a longer one shows as its source. */
export const MAX_FORMULA = 4000;
/** How deep a drawn formula's elements may nest: past this a browser's own layout may run out of stack (HTML parsers stop at 512). */
const MAX_NESTING = 400;
/** How much text the macros a formula defines may write in all. */
const MAX_WRITTEN = 20_000;
/** A formula that defines macros. KaTeX counts the uses of one, not what they write: 900 uses of a long one hang the page. */
const DEFINES = /\\(?:[egx]?def|(?:re)?newcommand|providecommand)(?![a-z])/iu;

const nesting = (root: Element): number => {
  let deepest = 0;
  // Not recursive: what is measured may be deeper than the stack.
  for (let level: Element[] = [...root.children]; level.length > 0; level = level.flatMap((element) => [...element.children])) deepest += 1;
  return deepest;
};

/**
 * Draws a stored formula into `box`, for the editor and the reader alike. Anyone who may comment writes formulas for
 * everyone else to open, so nothing in one may throw, hang the page or draw outside a sane size: KaTeX itself throws a
 * RangeError on some 2,000 nested braces, whatever `throwOnError` says. A formula past these limits shows as its LaTeX
 * source, in plain text; the answer is whether it was drawn. KaTeX is passed in, so that a reader loads it only when needed.
 */
export function drawFormula(katex: Katex, box: HTMLElement, latex: string, displayMode: boolean): boolean {
  if (latex.length <= MAX_FORMULA) {
    try {
      const sheet = document.createElement("span");
      katex.render(latex, sheet, {
        displayMode, throwOnError: false, strict: "warn", trust: false, maxSize: 50,
        maxExpand: DEFINES.test(latex) ? Math.floor(MAX_WRITTEN / latex.length) : 1000,
      });
      if (nesting(sheet) <= MAX_NESTING) {
        box.replaceChildren(...sheet.childNodes);
        return true;
      }
    } catch { /* The source is shown instead. */ }
  }
  box.textContent = latex;
  return false;
}
