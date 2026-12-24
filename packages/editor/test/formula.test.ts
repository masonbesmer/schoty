import { afterEach, describe, expect, it, vi } from "vitest";
import katex from "katex";
import type { Editor } from "@tiptap/core";
import { drawFormula, formulaBudget, formulaCost, MAX_FORMULAS } from "../src/formula.ts";
import { createSchotyEditor } from "../src/index.ts";

const nested = (levels: number) => "{".repeat(levels) + "x" + "}".repeat(levels);
const draw = (latex: string) => {
  const box = document.createElement("span");
  return { drawn: drawFormula(katex, box, latex, false), box };
};

describe("formulas anyone may write and everyone opens (REV1-1)", () => {
  it("draws an ordinary formula, also one that is wrong", () => {
    for (const latex of ["a^2 + b^2", "\\frac{1}{2}", "\\foo{", "\\int_0^\\infty e^{-x^2} dx = \\frac{\\sqrt{\\pi}}{2}", "\\begin{aligned}a&=b\\\\c&=d\\end{aligned}"]) {
      const { drawn, box } = draw(latex);
      expect(drawn, latex).toBe(true);
      expect(box.querySelector(".katex, .katex-error"), latex).not.toBeNull();
    }
  });

  it("shows the source of one whose nesting overflows KaTeX's stack", () => {
    const latex = nested(2000);
    const { drawn, box } = draw(latex);
    expect(drawn).toBe(false);
    expect(box.innerHTML).toBe(latex);
  });

  it("shows the source whatever KaTeX throws", () => {
    const box = document.createElement("span");
    box.textContent = "before";
    expect(drawFormula({ render: () => { throw new RangeError("Maximum call stack size exceeded"); } }, box, "x", true)).toBe(false);
    expect(box.innerHTML).toBe("x");
  });

  it("shows the source of one too long, or nested too deep, without asking KaTeX", () => {
    const render = vi.fn();
    const refused = (latex: string) => !drawFormula({ render }, document.createElement("span"), latex, false) && render.mock.calls.length === 0;
    expect(refused("x+".repeat(2000))).toBe(true);
    expect(refused("x".repeat(10_000))).toBe(true);
    expect(refused("\\frac{".repeat(25) + "x" + "}{y}".repeat(25))).toBe(true);
    expect(refused("\\begin{matrix}" + "&".repeat(400) + "\\end{matrix}")).toBe(true);
  });

  it("shows the source of one that comes out nested too deep for a browser's layout", () => {
    expect(draw("\\displaystyle ".repeat(20) + "x").drawn).toBe(true);
    expect(draw("\\displaystyle ".repeat(100) + "x").drawn).toBe(false);
  });

  it("does not run macros a formula defines: 900 uses of a long one hang the page", () => {
    for (const define of ["\\def\\a", "\\gdef\\a", "\\edef\\a", "\\newcommand{\\a}", "\\renewcommand{\\a}", "\\providecommand{\\a}"]) expect(draw(`${define}{xx}\\a`).drawn, define).toBe(false);
    expect(draw("\\let\\a=x \\a").drawn).toBe(false);
    // Commands that only start alike are not definitions.
    expect(draw("a \\leq b \\left( x \\right)").drawn).toBe(true);
  });

  it("counts about as many elements as KaTeX makes, never far too few", () => {
    for (const latex of ["x", "x+x", "\\frac12", "x^2_3", "\\sum_i^n", "\\vec x", "\\sqrt x", "\\TeX", "\\pmod3", "\\begin{matrix}&&&&\\end{matrix}", "\\begin{matrix}\\\\\\\\\\\\\\end{matrix}", "\\text{ééé}", "\\left(x\\right)"]) {
      const { box } = draw(latex.repeat(5));
      expect(formulaCost(latex.repeat(5)) * 1.5, latex).toBeGreaterThan(box.querySelectorAll("*").length);
    }
  });

  it("draws the formulas of a text in order until it has drawn as much as one text may", () => {
    const cost = formulaCost("x^2");
    const budget = formulaBudget();
    const drawn = Array.from({ length: 1000 }, () => budget.next("x^2"));
    expect(drawn.filter(Boolean)).toHaveLength(Math.floor(MAX_FORMULAS / cost));
    expect(drawn.lastIndexOf(true)).toBeLessThan(drawn.indexOf(false));
    // Nothing is free: a text of empty formulas ends too.
    const empty = formulaBudget();
    expect(Array.from({ length: 1000 }, () => empty.next("")).includes(false)).toBe(true);
  });

  it("does not follow links or load images a formula names, and caps its sizes", () => {
    const { box } = draw("\\href{https://example.test}{x} \\includegraphics{https://example.test/a.png} \\rule{9999em}{9999em}");
    expect(box.querySelector("a, img")).toBeNull();
    expect(box.innerHTML).not.toContain("9999em;");
  });
});

describe("the editor's formula nodes", () => {
  let editor: Editor | undefined;
  afterEach(() => { editor?.destroy(); editor = undefined; });

  it("open with a formula KaTeX fails on, keep its source and draw the others", () => {
    const element = document.createElement("div");
    const latex = nested(2000);
    editor = createSchotyEditor({ element, doc: { type: "doc", schemaVersion: 1, content: [
      { type: "paragraph", content: [{ type: "text", text: "so " }, { type: "inlineMath", attrs: { latex: "a^2" } }, { type: "inlineMath", attrs: { latex } }] },
      { type: "blockMath", attrs: { latex } }, { type: "blockMath", attrs: { latex: "b^2" } },
    ] } });
    const inline = [...editor.view.dom.querySelectorAll<HTMLElement>('[data-type="inline-math"]')];
    const block = [...editor.view.dom.querySelectorAll<HTMLElement>('[data-type="block-math"]')];
    expect(inline.map((node) => [node.dataset["latex"] === latex, node.querySelector(".katex") !== null])).toEqual([[false, true], [true, false]]);
    expect(block.map((node) => [node.dataset["latex"] === latex, node.querySelector(".katex") !== null])).toEqual([[true, false], [false, true]]);
    expect(block[0]?.textContent).toBe(latex);
  });

  it("draw as much as one text may cost, and show the rest as source", () => {
    const element = document.createElement("div");
    const latex = "x+".repeat(200);
    editor = createSchotyEditor({ element, doc: { type: "doc", schemaVersion: 1, content: Array.from({ length: 5 }, () => ({ type: "blockMath", attrs: { latex } })) } });
    const drawn = () => [...(editor?.view.dom.querySelectorAll('[data-type="block-math"]') ?? [])].map((node) => node.querySelector(".katex") !== null);
    expect(drawn()).toEqual([true, true, false, false, false]);
    expect(editor.view.dom.querySelectorAll('[data-type="block-math"]')[4]?.textContent).toBe(latex);
  });
});
