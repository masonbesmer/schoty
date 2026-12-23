import { afterEach, describe, expect, it } from "vitest";
import type { Editor } from "@tiptap/core";
import { caretUnderBlock, createSchotyEditor, fromEditorContent, markdownToContent, type RichTextDoc, type SchotyEditorOptions } from "../src/index.ts";

let editor: Editor | undefined;
afterEach(() => { editor?.destroy(); editor = undefined; document.body.replaceChildren(); });

const mount = (opts: SchotyEditorOptions = {}) => {
  const element = document.createElement("div");
  document.body.append(element);
  editor = createSchotyEditor({ element, ...opts });
  return editor;
};
const ID = "0b8f6c9e-3a51-4f7e-9d0c-2f4a1b6e8c11";
const doc = (...content: RichTextDoc["content"]): RichTextDoc => ({ type: "doc", schemaVersion: 1, content });

describe("images drawn by the host's source (ADR 0108, A05-11, A05-12)", () => {
  const source = (src: string) => src.startsWith("schoty-attachment:") ? `/files/${src.slice(18)}?inline=true` : undefined;

  it("loads an attachment image from the address the host gives", () => {
    const e = mount({ imageSource: source, doc: doc({ type: "image", attrs: { src: `schoty-attachment:${ID}`, alt: "shot" } }) });
    const img = e.view.dom.querySelector("img");
    expect(img?.getAttribute("src")).toBe(`/files/${ID}?inline=true`);
    expect(img?.getAttribute("alt")).toBe("shot");
    // The stored address is unchanged.
    expect(JSON.stringify(fromEditorContent(e.getJSON()))).toContain(`"src":"schoty-attachment:${ID}"`);
  });

  it("shows an https image as a placeholder with a link and fetches nothing", () => {
    const e = mount({ imageSource: source, doc: doc({ type: "image", attrs: { src: "https://example.test/a.png" } }) });
    expect(e.view.dom.querySelector("img")).toBeNull();
    const placeholder = e.view.dom.querySelector(".image-placeholder");
    expect(placeholder?.textContent).toBe("External image (not loaded) https://example.test/a.png");
    expect(placeholder?.querySelector("a")?.getAttribute("href")).toBe("https://example.test/a.png");
    expect(JSON.stringify(fromEditorContent(e.getJSON()))).toContain('"src":"https://example.test/a.png"');
  });

  it("without a source keeps the stored address (the iOS page)", () => {
    const e = mount({ doc: doc({ type: "image", attrs: { src: `schoty-attachment:${ID}` } }) });
    expect(e.view.dom.querySelector("img")?.getAttribute("src")).toBe(`schoty-attachment:${ID}`);
  });
});

describe("pasted Markdown (ADR 0109, A05-13)", () => {
  it("converts blocks and inline marks", () => {
    expect(markdownToContent("# MD heading\n\n- md item\n- [link](https://example.test) and **bold**\n\n```go\nfunc main() {}\n```")).toEqual([
      { type: "heading", attrs: { level: 1 }, content: [{ type: "text", text: "MD heading" }] },
      { type: "bulletList", content: [
        { type: "listItem", content: [{ type: "paragraph", content: [{ type: "text", text: "md item" }] }] },
        { type: "listItem", content: [{ type: "paragraph", content: [
          { type: "text", text: "link", marks: [{ type: "link", attrs: { href: "https://example.test" } }] },
          { type: "text", text: " and " },
          { type: "text", text: "bold", marks: [{ type: "bold" }] },
        ] }] },
      ] },
      { type: "codeBlock", attrs: { language: "go" }, content: [{ type: "text", text: "func main() {}" }] },
    ]);
  });

  it("converts numbered, task and nested lists, quotes and rules", () => {
    expect(markdownToContent("3. three\n4. four\n   - inner")).toEqual([{ type: "orderedList", attrs: { start: 3 }, content: [
      { type: "listItem", content: [{ type: "paragraph", content: [{ type: "text", text: "three" }] }] },
      { type: "listItem", content: [{ type: "paragraph", content: [{ type: "text", text: "four" }] },
        { type: "bulletList", content: [{ type: "listItem", content: [{ type: "paragraph", content: [{ type: "text", text: "inner" }] }] }] }] },
    ] }]);
    expect(markdownToContent("- [x] done\n- [ ] open")).toEqual([{ type: "taskList", content: [
      { type: "taskItem", attrs: { checked: true }, content: [{ type: "paragraph", content: [{ type: "text", text: "done" }] }] },
      { type: "taskItem", attrs: { checked: false }, content: [{ type: "paragraph", content: [{ type: "text", text: "open" }] }] },
    ] }]);
    expect(markdownToContent("> quoted `code`\n\n---")).toEqual([
      { type: "blockquote", content: [{ type: "paragraph", content: [{ type: "text", text: "quoted " }, { type: "text", text: "code", marks: [{ type: "code" }] }] }] },
      { type: "horizontalRule" },
    ]);
  });

  it("keeps unsafe links and snake_case as text, and plain text unconverted", () => {
    // A05-18: a link the editor does not take stays as typed, address included, with no stray ")".
    const typed = (markdown: string) => markdownToContent(markdown)?.[0]?.content;
    expect(typed("Click [here](javascript:alert(1)) please **b**")?.slice(0, -1).map((node) => node.marks ? "marked" : node.text).join(""))
      .toBe("Click [here](javascript:alert(1)) please ");
    expect(typed("Get it from [the mirror](ftp://files.example.com/a.tgz) today **b**")?.slice(0, -1).map((node) => node.marks ? "marked" : node.text).join(""))
      .toBe("Get it from [the mirror](ftp://files.example.com/a.tgz) today ");
    // An address with balanced parentheses is one link.
    expect(markdownToContent("[Foo](https://en.wikipedia.org/wiki/Foo_(bar)) after")?.[0]?.content).toEqual([
      { type: "text", text: "Foo", marks: [{ type: "link", attrs: { href: "https://en.wikipedia.org/wiki/Foo_(bar)" } }] }, { type: "text", text: " after" }]);
    expect(markdownToContent("a snake_case_name **b**")?.[0]?.content?.[0]).toEqual({ type: "text", text: "a snake_case_name " });
    expect(markdownToContent("Just a sentence.\nAnd https://example.test")).toBeUndefined();
  });

  const paste = (e: Editor, text: string, html = "") => {
    const clipboardData = { getData: (type: string) => type === "text/plain" ? text : type === "text/html" ? html : "" };
    const event = Object.assign(new Event("paste", { cancelable: true }), { clipboardData });
    e.view.dom.dispatchEvent(event);
  };
  const saved = (e: Editor) => fromEditorContent(e.getJSON()).content.filter((node) => node.type !== "paragraph" || node.content);

  it("a plain-text paste is converted, one with HTML is not", () => {
    const e = mount();
    paste(e, "## Title\n\n- item");
    expect(saved(e).map((node) => node.type)).toEqual(["heading", "bulletList"]);
    const other = mount();
    paste(other, "## Title", "<p>## Title</p>");
    expect(JSON.stringify(saved(other))).not.toContain('"heading"');
  });

  it("Ctrl+Shift+V pastes the text as it is", () => {
    const e = mount();
    e.view.dom.dispatchEvent(new KeyboardEvent("keydown", { key: "V", ctrlKey: true, shiftKey: true }));
    paste(e, "## Title");
    expect(JSON.stringify(saved(e))).not.toContain('"heading"');
  });
});

describe("typed issue keys (ADR 0109, A17-13)", () => {
  const type = (e: Editor, text: string) => {
    for (const char of text) {
      const { from, to } = e.state.selection;
      if (!e.view.someProp("handleTextInput", (f) => f(e.view, from, to, char, () => e.state.tr.insertText(char, from, to)))) e.view.dispatch(e.state.tr.insertText(char, from, to));
    }
  };
  const flush = () => new Promise((resolve) => setTimeout(resolve, 0));
  const resolveIssueKey = async (key: string) => key === "WEB-12" ? { id: ID, key } : undefined;

  it("a known key followed by a space becomes a reference", async () => {
    const e = mount({ resolveIssueKey });
    type(e, "See WEB-12 now");
    await flush();
    const paragraph = fromEditorContent(e.getJSON()).content[0];
    expect(paragraph?.content).toEqual([
      { type: "text", text: "See " }, { type: "issueRef", attrs: { id: ID, key: "WEB-12" } }, { type: "text", text: " now" },
    ]);
  });

  it("an unknown key, a key in code or one without a boundary stays text", async () => {
    const e = mount({ resolveIssueKey });
    type(e, "WEB-99 and xWEB-12 ");
    e.commands.toggleCode();
    type(e, "WEB-12 ");
    await flush();
    expect(JSON.stringify(e.getJSON())).not.toContain("issueRef");
  });

  it("without a resolver nothing is linked", async () => {
    const e = mount();
    type(e, "WEB-12 ");
    await flush();
    expect(JSON.stringify(e.getJSON())).not.toContain("issueRef");
  });
});

describe("typing @ (ADR 0109, A09-4)", () => {
  it("opens the host's suggestion and inserts the chosen person", async () => {
    const seen: string[] = [];
    let choose: ((props: { id: string; label: string }) => void) | undefined;
    const e = mount({ mentionSuggestion: {
      items: ({ query }) => [{ id: ID, label: "Mike Member" }].filter((person) => person.label.toLowerCase().includes(query.toLowerCase())),
      render: () => ({
        onStart: (props) => { seen.push(`start:${props.query}`); choose = props.command; },
        onUpdate: (props) => { seen.push(`update:${props.query}:${String(props.items.length)}`); choose = props.command; },
      }),
    } });
    e.commands.insertContent("Ping @");
    e.commands.insertContent("Mik");
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(seen[0]).toBe("start:");
    expect(seen.at(-1)).toBe("update:Mik:1");
    // Mention's command collapses the page's selection; jsdom has none until one is made.
    getSelection()?.selectAllChildren(e.view.dom);
    choose?.({ id: ID, label: "Mike Member" });
    expect(fromEditorContent(e.getJSON()).content[0]?.content).toEqual([
      { type: "text", text: "Ping " }, { type: "mention", attrs: { id: ID, label: "Mike Member" } }, { type: "text", text: " " },
    ]);
  });
});

describe("inserting a block (P13-002)", () => {
  const image = { type: "image", attrs: { src: "schoty-attachment:0193f0a0-0000-7000-8000-000000000001", alt: "a.png" } };
  const words = (value: string) => ({ schemaVersion: 1, type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text: value }] }] }) as RichTextDoc;
  const types = (e: ReturnType<typeof createSchotyEditor>) => (e.getJSON().content ?? []).map((node) => node.type);

  it("leaves the caret under an inserted image, so typing goes on instead of replacing it", () => {
    const e = createSchotyEditor({ doc: words("Look") });
    e.chain().setTextSelection(5).insertContent([image]).command(caretUnderBlock).run();
    e.view.dispatch(e.state.tr.insertText("!"));
    expect(types(e)).toEqual(["paragraph", "image", "paragraph"]);
    expect(e.getText()).toContain("!");
    e.destroy();
  });

  it("uses the line that is already under it", () => {
    const e = createSchotyEditor({ doc: words("OneTwo") });
    e.chain().setTextSelection(4).insertContent([image]).command(caretUnderBlock).run();
    e.view.dispatch(e.state.tr.insertText("and "));
    expect(types(e)).toEqual(["paragraph", "image", "paragraph"]);
    expect(e.state.doc.lastChild?.textContent).toBe("and Two");
    e.destroy();
  });
});
