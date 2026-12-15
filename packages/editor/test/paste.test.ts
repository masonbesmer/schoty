import { afterEach, describe, expect, it } from "vitest";
import type { Editor } from "@tiptap/core";
import { createSchotyEditor, fromEditorContent, insertCodeBlock, linkHref, type RichTextDoc } from "../src/index.ts";

let editor: Editor | undefined;
afterEach(() => { editor?.destroy(); editor = undefined; document.body.replaceChildren(); });

const mount = (doc?: RichTextDoc) => {
  const element = document.createElement("div");
  document.body.append(element);
  editor = createSchotyEditor({ element, ...(doc ? { doc } : {}) });
  return editor;
};
/** The editor's trailing empty paragraph (Tiptap's TrailingNode) is left out. */
const saved = (e: Editor) => {
  const doc = fromEditorContent(e.getJSON());
  const last = doc.content.at(-1);
  if (doc.content.length > 1 && last?.type === "paragraph" && !last.content && !last.attrs) doc.content.pop();
  return doc;
};
/** jsdom has no ClipboardEvent; ProseMirror's pasteHTML runs the same paste path with a plain event. */
const paste = (e: Editor, html: string) => e.view.pasteHTML(html, Object.assign(new Event("paste"), { clipboardData: null }) as unknown as ClipboardEvent);
const images = (doc: RichTextDoc) => JSON.stringify(doc).match(/"type":"image"/g)?.length ?? 0;
const ATTACHMENT = "schoty-attachment:0b8f6c9e-3a51-4f7e-9d0c-2f4a1b6e8c11";

describe("images the server refuses (A05-1, ADR 0005)", () => {
  it.each([
    ["relative", "/images/logo.png"],
    ["http", "http://example.test/logo.png"],
    ["data", "data:image/png;base64,iVBORw0KGgo="],
    ["javascript", "javascript:alert(1)"],
  ])("a pasted %s image is dropped and the text around it stays", (_, src) => {
    const e = mount();
    paste(e, `<p>Copied from a web page</p><img src="${src}" alt="logo"><p>more text</p>`);
    const doc = saved(e);
    expect(images(doc)).toBe(0);
    expect(JSON.stringify(doc)).toContain("Copied from a web page");
    expect(JSON.stringify(doc)).toContain("more text");
  });

  it.each([["https", "https://example.test/a.png"], ["attachment", ATTACHMENT]])("a pasted %s image is kept", (_, src) => {
    const e = mount();
    paste(e, `<p>a</p><img src="${src}"><p>b</p>`);
    expect(saved(e).content.find((node) => node.type === "image")?.attrs?.["src"]).toBe(src);
  });

  it("an image inserted as content with a refused address is removed in the same step", () => {
    const e = mount();
    e.commands.insertContent([{ type: "paragraph", content: [{ type: "text", text: "kept" }] }, { type: "image", attrs: { src: "http://example.test/x.png" } }]);
    expect(images(saved(e))).toBe(0);
    expect(JSON.stringify(saved(e))).toContain("kept");
    e.commands.setImage({ src: "/relative.png" });
    expect(images(saved(e))).toBe(0);
  });

  it("removing it reports one change, so the host saves the valid document", () => {
    const changes: RichTextDoc[] = [];
    const element = document.createElement("div");
    document.body.append(element);
    editor = createSchotyEditor({ element, onChange: (doc) => changes.push(doc) });
    paste(editor, '<p>text</p><img src="http://example.test/a.png">');
    expect(changes.length).toBeGreaterThan(0);
    expect(images(changes.at(-1)!)).toBe(0);
  });
});

describe("canonical form (A05-10, ADR 0005)", () => {
  it("a pasted style the schema does not keep leaves no empty marks", () => {
    const e = mount();
    paste(e, '<p><span style="color:red">red</span> after</p>');
    expect(JSON.stringify(saved(e))).not.toContain('"marks":[]');
    expect(JSON.stringify(saved(e))).toContain("red");
  });
  it("a #rrggbb colour is kept", () => {
    const e = mount();
    paste(e, '<p><span style="color:#e5484d">red</span></p>');
    expect(JSON.stringify(saved(e))).toContain('"color":"#e5484d"');
  });
  it.each([
    ["rgb()", "rgb(0, 144, 255)", "#0090ff"],
    ["rgb() without commas", "rgb(229 72 77)", "#e5484d"],
    ["opaque rgba()", "rgba(70, 167, 88, 1)", "#46a758"],
    ["#rgb", "#F00", "#ff0000"],
  ])("a pasted %s colour is kept as #rrggbb (A05-21)", (_, css, hex) => {
    const e = mount();
    paste(e, `<p><span style="color: ${css};">blue words</span> after</p>`);
    expect(saved(e).content[0]?.content?.[0]).toEqual({ type: "text", marks: [{ type: "textStyle", attrs: { color: hex } }], text: "blue words" });
  });
  it("copied coloured text keeps its colour when pasted back, as the browser puts it on the clipboard (A05-21)", () => {
    const e = mount({ type: "doc", schemaVersion: 1, content: [{ type: "paragraph", content: [{ type: "text", marks: [{ type: "textStyle", attrs: { color: "#0090ff" } }], text: "blue words" }] }] });
    // Chrome's clipboard HTML for that paragraph.
    paste(e, '<p><span style="color: rgb(0, 144, 255);">blue words</span></p>');
    expect(saved(e).content[0]?.content).toEqual([{ type: "text", marks: [{ type: "textStyle", attrs: { color: "#0090ff" } }], text: "blue wordsblue words" }]);
  });
  it("a translucent colour, which has no #rrggbb, is left out", () => {
    const e = mount();
    paste(e, '<p><span style="color: rgba(0, 144, 255, 0.5)">faint</span></p>');
    expect(JSON.stringify(saved(e))).not.toContain("color");
  });
  it("align left is stored as no alignment; center and right are kept", () => {
    const e = mount({ type: "doc", schemaVersion: 1, content: [{ type: "paragraph", content: [{ type: "text", text: "a" }] }] });
    e.chain().selectAll().setTextAlign("left").run();
    expect(saved(e).content[0]).toEqual({ type: "paragraph", content: [{ type: "text", text: "a" }] });
    e.chain().selectAll().setTextAlign("center").run();
    expect(saved(e).content[0]?.attrs).toEqual({ textAlign: "center" });
  });
});

describe("Code block from More inserts (A17-1)", () => {
  const mention = { type: "mention", attrs: { id: "6f1f8f3e-2b7c-4c55-9e0b-5d1c2a3b4c5d", label: "Mason" } };
  it("goes below the line being typed and keeps its mention", () => {
    const e = mount({ type: "doc", schemaVersion: 1, content: [{ type: "paragraph", content: [{ type: "text", text: "Ping " }, mention, { type: "text", text: " see:" }] }] });
    e.commands.focus("end");
    expect(insertCodeBlock(e)).toBe(true);
    e.commands.insertContent("if y := 1");
    const doc = saved(e);
    expect(doc.content[0]).toEqual({ type: "paragraph", content: [{ type: "text", text: "Ping " }, mention, { type: "text", text: " see:" }] });
    expect(doc.content[1]).toEqual({ type: "codeBlock", content: [{ type: "text", text: "if y := 1" }] });
  });
  it("turns an empty line into a code block", () => {
    const e = mount();
    e.commands.focus("end");
    insertCodeBlock(e);
    expect(saved(e).content).toEqual([{ type: "codeBlock" }]);
  });
});

describe("a fence typed after a line break (A17-4)", () => {
  const enter = (e: Editor) => e.view.someProp("handleKeyDown", (f) => f(e.view, new KeyboardEvent("keydown", { key: "Enter" })));
  it("Enter starts a code block below the text before it", () => {
    const e = mount({ type: "doc", schemaVersion: 1, content: [{ type: "paragraph", content: [{ type: "text", text: "can you review?" }, { type: "hardBreak" }, { type: "text", text: "```go" }] }] });
    e.commands.focus("end");
    expect(enter(e)).toBe(true);
    e.commands.insertContent("func main() {}");
    expect(saved(e).content).toEqual([
      { type: "paragraph", content: [{ type: "text", text: "can you review?" }] },
      { type: "codeBlock", attrs: { language: "go" }, content: [{ type: "text", text: "func main() {}" }] },
    ]);
  });
  it("leaves a line that only mentions a fence alone", () => {
    const e = mount({ type: "doc", schemaVersion: 1, content: [{ type: "paragraph", content: [{ type: "text", text: "a" }, { type: "hardBreak" }, { type: "text", text: "use ```go" }] }] });
    e.commands.focus("end");
    enter(e);
    expect(saved(e).content.some((node) => node.type === "codeBlock")).toBe(false);
  });
});

describe("link field (A05-4)", () => {
  it.each([
    ["example.com/b", "https://example.com/b"],
    ["  https://example.com/a ", "https://example.com/a"],
    ["http://intranet.lan/x", "http://intranet.lan/x"],
    ["mailto:a@example.com", "mailto:a@example.com"],
    ["localhost:8080/x", "https://localhost:8080/x"],
  ])("%s links to %s", (input, href) => { expect(linkHref(input)).toBe(href); });
  it.each(["javascript:alert(1)", "data:text/html,x", "ftp://example.com", "", "https://"])("%s is refused", (input) => {
    expect(linkHref(input)).toBeUndefined();
  });
});

describe("pasted table spans (A05-23, ADR 0117)", () => {
  it("a cell with colspan over 100 is an ordinary cell and the table keeps its pasted size", () => {
    const e = mount();
    paste(e, '<table><tr><td colspan="200">wide cell</td></tr><tr><td>r</td></tr></table>');
    const table = saved(e).content.find((node) => node.type === "table");
    const rows = table?.content?.map((row) => row.content?.length);
    expect(rows).toEqual([1, 1]);
    expect(JSON.stringify(table)).not.toMatch(/colspan|rowspan|colwidth/u);
  });
  it("a rowspan over 100 is dropped too, and a span the server takes is kept", () => {
    const e = mount();
    paste(e, '<table><tr><td rowspan="500">tall</td><td>b</td></tr><tr><td colspan="2">two</td></tr></table>');
    const table = JSON.stringify(saved(e).content.find((node) => node.type === "table"));
    expect(table).not.toContain("rowspan");
    expect(table).toContain('"colspan":2');
  });
});
