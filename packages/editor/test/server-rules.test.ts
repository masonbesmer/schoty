import { readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { Editor } from "@tiptap/core";
import { createSchotyEditor, fromEditorContent, type RichTextDoc, type SchotyEditorOptions } from "../src/index.ts";

/**
 * Pasted HTML whose attributes the editor's extensions parse but the server refuses (A05-14). Each case's `doc` is what
 * the editor saves; the server's richtext tests validate every one of them (TestEditorPasteFixtureIsValid), so the two
 * rule sets cannot drift apart. `SCHOTY_UPDATE_FIXTURES=1` rewrites the saved documents after a deliberate change.
 */
const file = resolve(import.meta.dirname, "../fixtures/pasted.json");
type Case = { name: string; html: string; doc: RichTextDoc };
const ID = "0b8f6c9e-3a51-4f7e-9d0c-2f4a1b6e8c11";
const OTHER = "31f95ee0-7503-4393-9e4a-0ab4d6d4ada8";
const inputs: Omit<Case, "doc">[] = [
  { name: "link with class, target, rel and title", html: '<p><a class="external" target="_new" rel="external noopener" title="t" href="https://a.example/">l</a></p>' },
  { name: "link with a user name", html: '<p><a href="https://user:secret@a.example/">l</a></p>' },
  { name: "link with a space", html: '<p><a href="https://a.example/a b">l</a></p>' },
  { name: "link with a bad escape", html: '<p><a href="https://a.example/%zz">l</a></p>' },
  { name: "mailto without an address", html: '<p><a href="mailto:">l</a></p>' },
  { name: "http without slashes", html: '<p><a href="https:a.example">l</a></p>' },
  { name: "image width, height and title", html: '<img src="https://a.example/x.png" width="5000" height="50%" title="t">' },
  { name: "image alt longer than 500 bytes", html: `<img src="https://a.example/x.png" alt="${"画".repeat(200)}">` },
  { name: "image from an attachment address that is no id", html: '<p>a</p><img src="schoty-attachment:------------------------------------"><p>b</p>' },
  { name: "ordered list from 0 with a CSS type", html: '<ol start="0" type="disc"><li>a</li></ol>' },
  { name: "ordered list from -3", html: '<ol start="-3"><li>a</li></ol>' },
  { name: "code block with a long language", html: `<pre><code class="language-${"a".repeat(51)}">x</code></pre>` },
  { name: "issue reference", html: `<p>see <span data-issue-ref="${ID}" class="issue-ref"><span class="issue-ref-key">SHR-1</span> <span class="issue-ref-title">T</span></span></p>` },
  { name: "issue reference without an id", html: '<p>see <span data-issue-ref="" class="issue-ref"><span class="issue-ref-key">SHR-1</span></span></p>' },
  { name: "mention with another trigger", html: `<p><span data-type="mention" data-id="${OTHER}" data-label="Bob" data-mention-suggestion-char="#">#Bob</span></p>` },
  { name: "mention without an id", html: '<p>hi <span data-type="mention" data-id="bob" data-label="Bob">@Bob</span></p>' },
  { name: "table cell span and align", html: '<table><tr><td colspan="500" align="center" style="text-align:center">a</td></tr></table>' },
  { name: "heading justified", html: '<h1 style="text-align: justify">h</h1>' },
  { name: "colour as the browser copies it", html: '<p><span style="color: rgb(0, 144, 255);">blue</span> <span style="color: rgba(1, 2, 3, 0.5)">faint</span></p>' },
  { name: "cell spanning 200 columns above another row", html: '<table><tr><td colspan="200">wide cell</td></tr><tr><td>r</td></tr></table>' },
];

let editor: Editor | undefined;
afterEach(() => { editor?.destroy(); editor = undefined; document.body.replaceChildren(); });
const mount = (opts: SchotyEditorOptions = {}) => {
  const element = document.createElement("div");
  document.body.append(element);
  editor = createSchotyEditor({ element, ...opts });
  return editor;
};
/** jsdom has no ClipboardEvent; ProseMirror's pasteHTML runs the same paste path with a plain event. */
const paste = (e: Editor, html: string) => e.view.pasteHTML(html, Object.assign(new Event("paste"), { clipboardData: null }) as unknown as ClipboardEvent);
/** The editor's trailing empty paragraph (Tiptap's TrailingNode) is left out. */
const saved = (e: Editor) => {
  const doc = fromEditorContent(e.getJSON());
  const last = doc.content.at(-1);
  if (doc.content.length > 1 && last?.type === "paragraph" && !last.content && !last.attrs) doc.content.pop();
  return doc;
};
const pasted = (html: string, opts: SchotyEditorOptions = {}) => {
  const e = mount(opts);
  paste(e, html);
  const doc = saved(e);
  e.destroy();
  editor = undefined;
  return doc;
};

describe("pasted content the server refuses (A05-14)", () => {
  const actual = inputs.map((input) => ({ ...input, doc: pasted(input.html) }));
  if (process.env["SCHOTY_UPDATE_FIXTURES"]) writeFileSync(file, `${JSON.stringify(actual, null, 2)}\n`);
  const expected = JSON.parse(readFileSync(file, "utf8")) as Case[];

  it("the fixture lists every case", () => { expect(expected.map((item) => item.name)).toEqual(inputs.map((item) => item.name)); });
  it.each(actual.map((item, at) => [item.name, item, expected[at]] as const))("%s saves as the fixture says", (_, got, want) => {
    expect(got.doc).toEqual(want?.doc);
  });

  it("keeps what the server takes", () => {
    const docs = Object.fromEntries(actual.map((item) => [item.name, JSON.stringify(item.doc)]));
    expect(docs["link with class, target, rel and title"]).toContain('{"type":"link","attrs":{"href":"https://a.example/","title":"t"}}');
    expect(docs["link with a user name"]).not.toContain("link");
    expect(docs["link with a space"]).not.toContain("link");
    expect(docs["image width, height and title"]).toContain('"attrs":{"src":"https://a.example/x.png","title":"t"}');
    expect(new TextEncoder().encode(String(actual[7]!.doc.content[0]!.attrs!["alt"])).length).toBeLessThanOrEqual(500);
    expect(docs["image from an attachment address that is no id"]).not.toContain("image");
    expect(docs["issue reference"]).toContain(`{"type":"issueRef","attrs":{"id":"${ID}","key":"SHR-1"`);
    expect(docs["issue reference without an id"]).toContain('{"type":"text","text":"see "},{"type":"text","text":"SHR-1"}');
    expect(docs["mention with another trigger"]).toContain(`{"type":"mention","attrs":{"id":"${OTHER}","label":"Bob"}}`);
    expect(docs["mention without an id"]).toContain('{"type":"text","text":"hi "},{"type":"text","text":"@Bob"}');
    expect(docs["table cell span and align"]).not.toMatch(/colspan|align/u);
  });
});

describe("an attachment image of another issue (A05-14, ADR 0108)", () => {
  const clipboard = `<p>before</p><img src="schoty-attachment:${ID}" alt="a-shot.png"><p>after</p>`;

  it("becomes its file name as text, and typing after it saves", () => {
    const e = mount({ ownsAttachment: () => false });
    paste(e, clipboard);
    e.commands.insertContent(" typed");
    const doc = JSON.stringify(saved(e));
    expect(doc).not.toContain('"image"');
    expect(doc).toContain('"text":"a-shot.png"');
    expect(doc).toContain("before");
    expect(doc).toContain("after");
  });

  it("is kept when it is the edited issue's own", () => {
    const e = mount({ ownsAttachment: (id) => id === ID });
    paste(e, clipboard);
    expect(saved(e).content.find((node) => node.type === "image")?.attrs?.["src"]).toBe(`schoty-attachment:${ID}`);
  });

  it("is removed when it has no name, also inside a list", () => {
    const e = mount({ ownsAttachment: () => false });
    paste(e, `<ul><li><p>item</p><img src="schoty-attachment:${ID}"></li></ul>`);
    const doc = JSON.stringify(saved(e));
    expect(doc).not.toContain('"image"');
    expect(doc).toContain("item");
  });

  it("an https image is not affected", () => {
    const e = mount({ ownsAttachment: () => false });
    paste(e, '<img src="https://a.example/x.png">');
    expect(JSON.stringify(saved(e))).toContain('"image"');
  });

  it("without the option (the iOS page) every attachment image is kept, as before", () => {
    const e = mount();
    paste(e, clipboard);
    expect(JSON.stringify(saved(e))).toContain(`schoty-attachment:${ID}`);
  });

  it("an image inserted by Attach is not checked", () => {
    const e = mount({ ownsAttachment: () => false });
    e.commands.setImage({ src: `schoty-attachment:${OTHER}` });
    expect(JSON.stringify(saved(e))).toContain(`schoty-attachment:${OTHER}`);
  });
});
