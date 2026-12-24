import { afterEach, describe, expect, it, vi } from "vitest";
import katex from "katex";
import type { Editor } from "@tiptap/core";
import { drawFormula, MAX_FORMULA } from "../src/formula.ts";
import { createSchotyEditor } from "../src/index.ts";

const nested = (levels: number) => "{".repeat(levels) + "x" + "}".repeat(levels);
const draw = (latex: string) => {
  const box = document.createElement("span");
  return { drawn: drawFormula(katex, box, latex, false), box };
};

describe("formulas anyone may write and everyone opens (REV1-1)", () => {
  it("draws an ordinary formula, also one that is wrong or defines a macro", () => {
    for (const latex of ["a^2 + b^2", "\\frac{1}{2}", "\\foo{", "\\newcommand{\\R}{\\mathbb{R}} x \\in \\R", "\\begin{aligned}a&=b\\\\c&=d\\end{aligned}"]) {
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

  it("shows the source of one too long, or nested deeper than a browser lays out", () => {
    expect(draw("x+".repeat(MAX_FORMULA / 2)).drawn).toBe(true);
    expect(draw("x+".repeat(MAX_FORMULA / 2) + "x").drawn).toBe(false);
    expect(draw("x^{".repeat(20) + "x" + "}".repeat(20)).drawn).toBe(true);
    expect(draw("\\frac{".repeat(300) + "x" + "}{y}".repeat(300)).drawn).toBe(false);
  });

  it("does not hang on macros that write a lot", () => {
    const started = performance.now();
    for (const define of ["\\def\\a", "\\gdef\\a", "\\newcommand{\\a}"]) draw(`${define}{${"x".repeat(1500)}}${"\\a".repeat(900)}`);
    expect(performance.now() - started).toBeLessThan(5000);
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
    const quiet = vi.spyOn(console, "warn").mockImplementation(() => undefined);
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
    quiet.mockRestore();
  });
});
