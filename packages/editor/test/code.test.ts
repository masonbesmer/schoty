import { afterEach, describe, expect, it } from "vitest";
import type { Editor } from "@tiptap/core";
import { CodeBlockChrome, codeBlockCaption } from "../src/code-block.ts";
import { highlightCode, highlightRanges, type HighlightNode } from "../src/highlight.ts";
import { createSchotyEditor, fromEditorContent, normalizeLanguage, languageLabel, type RichTextDoc } from "../src/index.ts";

let editor: Editor | undefined;
afterEach(() => { editor?.destroy(); editor = undefined; document.body.replaceChildren(); });

const text = (nodes: readonly HighlightNode[]): string => nodes.map((n) => typeof n === "string" ? n : text(n.children)).join("");
const classes = (nodes: readonly HighlightNode[]): string[] => nodes.flatMap((n) => typeof n === "string" ? [] : [n.className, ...classes(n.children)]);
const codeDoc = (code: string, language?: string): RichTextDoc => ({
  type: "doc", schemaVersion: 1,
  content: [{ type: "codeBlock", ...(language ? { attrs: { language } } : {}), content: [{ type: "text", text: code }] }],
});

describe("languages", () => {
  it("stores aliases as the canonical id and keeps unknown names", () => {
    expect(normalizeLanguage("TS")).toBe("typescript");
    expect(normalizeLanguage("c++")).toBe("cpp");
    expect(normalizeLanguage("yml")).toBe("yaml");
    expect(normalizeLanguage("kotlin")).toBe("kotlin");
    expect(normalizeLanguage("  ")).toBeNull();
    expect(normalizeLanguage(undefined)).toBeNull();
  });
  it("labels stored languages", () => {
    expect(languageLabel("sh")).toBe("Bash / Shell");
    expect(languageLabel("kotlin")).toBe("kotlin");
    expect(languageLabel(null)).toBeUndefined();
  });
});

describe("highlighting", () => {
  it("highlights a chosen language and keeps the text", () => {
    const code = "func main() {\n\treturn 1\n}";
    const result = highlightCode(code, "go");
    expect(result).toMatchObject({ language: "go", detected: false });
    expect(text(result.nodes)).toBe(code);
    expect(classes(result.nodes)).toContain("hljs-keyword");
  });
  it("maps aliases and grammar-sharing languages", () => {
    expect(classes(highlightCode("const a: number = 1", "ts").nodes)).toContain("hljs-keyword");
    expect(classes(highlightCode("<p class=\"x\">hi</p>", "html").nodes)).toContain("hljs-tag");
    expect(classes(highlightCode("[server]\nport = 8080", "toml").nodes)).toContain("hljs-section");
  });
  it("leaves plain text and unknown languages plain", () => {
    expect(highlightCode("if (x) return", "plaintext")).toEqual({ language: "plaintext", detected: false, nodes: ["if (x) return"] });
    expect(highlightCode("fun main() = 1", "kotlin")).toEqual({ language: undefined, detected: false, nodes: ["fun main() = 1"] });
  });
  it("detects a language when none is chosen and the guess is confident", () => {
    const result = highlightCode('{\n  "name": "schoty",\n  "private": true,\n  "version": 2\n}', null);
    expect(result.detected).toBe(true);
    expect(result.language).toBe("json");
    expect(highlightCode("hello", null)).toEqual({ language: undefined, detected: false, nodes: ["hello"] });
  });
  it("flattens to ranges over the text", () => {
    const ranges = highlightRanges(["a ", { className: "x", children: ["bc", { className: "y", children: ["d"] }] }]);
    expect(ranges).toEqual([{ from: 4, to: 5, className: "y" }, { from: 2, to: 5, className: "x" }]);
  });
});

describe("Markdown shortcut", () => {
  const type = (e: Editor, chars: string) => {
    for (const ch of chars) {
      const { from, to } = e.state.selection;
      const handled = e.view.someProp("handleTextInput", (f) => f(e.view, from, to, ch, () => e.state.tr.insertText(ch, from, to)));
      if (!handled) e.view.dispatch(e.state.tr.insertText(ch, from, to));
    }
  };
  it.each([["```ts ", "typescript"], ["```c++ ", "cpp"], ["~~~yaml ", "yaml"], ["``` ", undefined]])("%s starts a code block", (input, language) => {
    editor = createSchotyEditor({});
    type(editor, input);
    const block = fromEditorContent(editor.getJSON()).content[0];
    expect(block?.type).toBe("codeBlock");
    expect(block?.attrs?.["language"]).toBe(language);
  });
  it("Enter after ```lang starts the block too", () => {
    editor = createSchotyEditor({});
    type(editor, "```py");
    editor.view.someProp("handleKeyDown", (f) => f(editor!.view, new KeyboardEvent("keydown", { key: "Enter" })));
    expect(fromEditorContent(editor.getJSON()).content[0]).toMatchObject({ type: "codeBlock", attrs: { language: "python" } });
  });
});

describe("code block chrome", () => {
  const mount = (doc: RichTextDoc, editable = true) => {
    const element = document.createElement("div");
    document.body.append(element);
    editor = createSchotyEditor({ element, doc, editable, extensions: [CodeBlockChrome] });
    return element;
  };
  it("highlights tokens and keeps the document unchanged", () => {
    const doc = codeDoc("const x = 1;", "javascript");
    const element = mount(doc);
    expect(element.querySelector(".code-block pre code .hljs-keyword")?.textContent).toBe("const");
    expect(fromEditorContent(editor!.getJSON())).toEqual(doc);
  });
  it("offers a language picker that sets the attribute", () => {
    const element = mount(codeDoc("x = 1"));
    const select = element.querySelector<HTMLSelectElement>("select.code-block-language");
    expect(select?.getAttribute("aria-label")).toBe("Code block language");
    expect(select?.value).toBe("");
    select!.value = "python";
    select!.dispatchEvent(new Event("change"));
    expect(fromEditorContent(editor!.getJSON()).content[0]?.attrs).toEqual({ language: "python" });
    expect(element.querySelector(".code-block")?.getAttribute("data-language")).toBe("python");
    select!.value = "";
    select!.dispatchEvent(new Event("change"));
    expect(fromEditorContent(editor!.getJSON()).content[0]?.attrs).toBeUndefined();
  });
  it("keeps an unknown stored language selectable", () => {
    const select = mount(codeDoc("fun main() = 1", "kotlin")).querySelector<HTMLSelectElement>("select")!;
    expect(select.value).toBe("kotlin");
  });
  it("shows the language name when read-only", () => {
    const element = mount(codeDoc("SELECT 1", "postgres"), false);
    expect(element.querySelector("select")).toBeNull();
    expect(element.querySelector(".code-block-language")?.textContent).toBe("SQL");
  });
  it("makes the scrolling code a tab stop for a reader, not while editing (R03-19)", () => {
    expect(mount(codeDoc("SELECT 1", "postgres"), false).querySelector("pre")?.getAttribute("tabindex")).toBe("0");
    editor?.destroy();
    expect(mount(codeDoc("SELECT 1", "postgres")).querySelector("pre")?.hasAttribute("tabindex")).toBe(false);
  });
  it("captions auto-detection", () => {
    const json = '{\n  "name": "schoty",\n  "private": true,\n  "version": 2,\n  "type": "module",\n  "license": "MIT"\n}';
    expect(codeBlockCaption(null, json, true)).toBe("Auto · JSON");
    expect(codeBlockCaption(null, json, false)).toBe("JSON");
    expect(codeBlockCaption(null, "hi", true)).toBe("Auto-detect");
    expect(codeBlockCaption(null, "hi", false)).toBe("");
  });
});
