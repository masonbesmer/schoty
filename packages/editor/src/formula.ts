import type katexModule from "katex";

type Katex = Pick<typeof katexModule, "render">;

/**
 * What a formula may cost: about as many elements as it can turn into, from its text alone, since finding out by drawing it is
 * the very work to be avoided. KaTeX makes up to 18 elements of a command, 16 of a table's cell and 14 of an accented letter;
 * the frame around the formula is some 10 more.
 */
export function formulaCost(latex: string): number {
  let cost = 10;
  for (const [token] of latex.matchAll(/\\(?:[a-z@]+|[^a-z@])|\S/giu)) cost += token.startsWith("\\") ? 18 : token === "&" ? 16 : "{}^_".includes(token) ? 1 : token > "~" ? 14 : 4.5;
  return cost;
}
/** What the formulas of one text (a description, a comment) may cost together: under 100ms of drawing and layout (REV1-1). */
export const MAX_FORMULAS = 5000;
/** How deep braces may nest: each level makes KaTeX build what is in it again. */
const MAX_BRACES = 20;
/** How deep a drawn formula's elements may nest: past this the browser's layout costs more than all the rest. */
const MAX_NESTING = 80;
/** A formula that defines macros: what it turns into cannot be told from its length, and grows with every level of them. */
const DEFINES = /\\(?:[egx]?def|(?:re)?newcommand|providecommand|let|futurelet)(?![a-z])/iu;

const tooNested = (latex: string) => {
  let depth = 0;
  for (const [brace] of latex.matchAll(/\\.|[{}]/gsu)) {
    if (brace === "{" && ++depth > MAX_BRACES) return true;
    if (brace === "}") depth--;
  }
  return false;
};

const nesting = (root: Element): number => {
  let deepest = 0;
  // Not recursive: what is measured may be deeper than the stack.
  for (let level: Element[] = [...root.children]; level.length > 0; level = level.flatMap((element) => [...element.children])) deepest += 1;
  return deepest;
};

/** Which of a text's formulas, in reading order, are drawn: `next` is asked about each, once. The rest show as their source. */
export function formulaBudget(): { next: (latex: string) => boolean } {
  let left = MAX_FORMULAS;
  return { next: (latex) => {
    // A stored formula has up to 10,000 characters: the cost of a long one is not even counted.
    const cost = latex.length > MAX_FORMULAS ? Infinity : formulaCost(latex);
    if (cost > left) return false;
    left -= cost;
    return true;
  } };
}

/**
 * Draws a stored formula into `box`, for the editor and the reader alike. Anyone who may comment writes formulas for
 * everyone else to open, so nothing in one may throw, hold up the page or draw outside a sane size: KaTeX itself throws a
 * RangeError on some 2,000 nested braces, whatever `throwOnError` says. A formula past these limits shows as its LaTeX
 * source, in plain text; the answer is whether it was drawn. What a whole text may cost is up to its `formulaBudget`. KaTeX is
 * passed in, so that a reader loads it only when needed.
 */
export function drawFormula(katex: Katex, box: HTMLElement, latex: string, displayMode: boolean): boolean {
  if (formulaBudget().next(latex) && !DEFINES.test(latex) && !tooNested(latex)) {
    try {
      const sheet = document.createElement("span");
      // `strict`: a letter KaTeX has no font for is drawn in the page's, without a word in the console for each.
      katex.render(latex, sheet, { displayMode, throwOnError: false, strict: "ignore", trust: false, maxSize: 50, maxExpand: 1000 });
      if (nesting(sheet) <= MAX_NESTING) {
        box.replaceChildren(...sheet.childNodes);
        return true;
      }
    } catch { /* The source is shown instead. */ }
  }
  box.textContent = latex;
  return false;
}
