import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { Editor } from "@tiptap/core";
import { createSchotyEditor, fromEditorContent, handleBridgeRequest, plainText, TEXT_COLORS, textColorName, type RichTextDoc } from "../src/index.ts";

const load = (path: string): RichTextDoc => JSON.parse(readFileSync(resolve(import.meta.dirname, path), "utf8")) as RichTextDoc;
const rich = load("../fixtures/rich.json");
const contractIssue = JSON.parse(readFileSync(resolve(import.meta.dirname, "../../api-contract/fixtures/issue.json"), "utf8")) as { description: RichTextDoc };

const contractComment = JSON.parse(readFileSync(resolve(import.meta.dirname, "../../api-contract/fixtures/comment.json"), "utf8")) as { body: RichTextDoc };

let editor: Editor | undefined;
afterEach(() => editor?.destroy());

const call = (e: Editor, req: object | string) =>
  JSON.parse(handleBridgeRequest(e, typeof req === "string" ? req : JSON.stringify(req))) as { ok: boolean; doc?: RichTextDoc; error?: string };

describe("round trip", () => {
  it.each([
    ["rich fixture", rich],
    ["API contract fixture", contractIssue.description],
    ["API comment fixture", contractComment.body],
  ])("preserves every node, mark and unknown content: %s", (_, doc) => {
    editor = createSchotyEditor({ doc });
    expect(fromEditorContent(editor.getJSON())).toEqual(doc);
  });

  it("reports no change for loading a document or toggling editable", () => {
    const changes: RichTextDoc[] = [];
    editor = createSchotyEditor({ onChange: (doc) => changes.push(doc) });
    expect(call(editor, { v: 1, id: "a", cmd: "setDocument", doc: rich }).ok).toBe(true);
    expect(call(editor, { v: 1, id: "b", cmd: "setEditable", editable: false }).ok).toBe(true);
    expect(call(editor, { v: 1, id: "c", cmd: "setEditable", editable: true }).ok).toBe(true);
    expect(changes).toEqual([]);
  });

  it("reports no change for the empty line the editor adds after a list that ends the text (R09b-3)", () => {
    const changes: RichTextDoc[] = [];
    const list: RichTextDoc = { type: "doc", schemaVersion: 1, content: [
      { type: "paragraph", content: [{ type: "text", text: "Steps" }] },
      { type: "bulletList", content: [{ type: "listItem", content: [{ type: "paragraph", content: [{ type: "text", text: "One" }] }] }] },
    ] };
    editor = createSchotyEditor({ doc: list, onChange: (doc) => changes.push(doc) });
    // Taking the selection is enough for Tiptap's TrailingNode to add its paragraph.
    editor.commands.setTextSelection(2);
    expect(editor.state.doc.lastChild?.type.name).toBe("paragraph");
    expect(editor.state.doc.childCount).toBe(3);
    expect(changes).toEqual([]);
    // What a person types is still a change, and so is a line they add at the end themselves.
    editor.commands.insertContentAt(2, "x");
    expect(changes).toHaveLength(1);
    editor.commands.insertContentAt(editor.state.doc.content.size, { type: "paragraph" });
    expect(changes).toHaveLength(2);
  });

  it("round-trips through the bridge (setDocument → getDocument)", () => {
    editor = createSchotyEditor();
    expect(call(editor, { v: 1, id: "a", cmd: "setDocument", doc: rich }).ok).toBe(true);
    expect(call(editor, { v: 1, id: "b", cmd: "getDocument" }).doc).toEqual(rich);
  });

  it("rejects documents from a newer schema version instead of dropping content", () => {
    editor = createSchotyEditor();
    const res = call(editor, { v: 1, id: "a", cmd: "setDocument", doc: { ...rich, schemaVersion: 2 } });
    expect(res).toMatchObject({ ok: false, error: "document is from a newer schema version" });
  });

  it("projects plain text for search", () => {
    expect(plainText(rich)).toContain("Ping @Sam about ENG-12 and ship via docs");
  });
});

describe("reference chips (ADR 0060)", () => {
  const doc = (...content: object[]) => ({ type: "doc", schemaVersion: 1, content: [{ type: "paragraph", content }] }) as RichTextDoc;
  const ref = { type: "issueRef", attrs: { id: "0b8f6c9e-3a51-4f7e-9d0c-2f4a1b6e8c11", key: "OPS-3", title: "<b>Rotate</b> keys", statusName: "Backlog", statusCategory: "todo" } };

  it("shows key, title and status of a readable reference as text", () => {
    editor = createSchotyEditor({ doc: doc({ type: "text", text: "See " }, ref) });
    const chip = editor.view.dom.querySelector(".issue-ref");
    expect(chip?.textContent).toBe("OPS-3 <b>Rotate</b> keys Backlog");
    expect(chip?.querySelector("b")).toBeNull();
    expect(fromEditorContent(editor.getJSON())).toEqual(doc({ type: "text", text: "See " }, ref));
  });

  it("shows the server's unavailable reference as a neutral chip that saves back unchanged", () => {
    const original = doc({ type: "text", text: "See " }, { type: "text", text: "Unavailable reference" }, { type: "text", text: " now" });
    editor = createSchotyEditor({ doc: original });
    expect(editor.view.dom.querySelector(".issue-ref.unavailable")?.textContent).toBe("Unavailable reference");
    expect(fromEditorContent(editor.getJSON())).toEqual(original);
    expect(plainText(original)).toBe("See Unavailable reference now");
  });

  it("keeps the text inside a code block as text", () => {
    const code = { type: "doc", schemaVersion: 1, content: [{ type: "codeBlock", content: [{ type: "text", text: "Unavailable reference" }] }] } as RichTextDoc;
    editor = createSchotyEditor({ doc: code });
    expect(editor.view.dom.querySelector(".issue-ref")).toBeNull();
    expect(fromEditorContent(editor.getJSON())).toEqual(code);
  });
});

describe("XSS and unsafe content", () => {
  const para = (marks: object[], text = "x") => ({ type: "doc", schemaVersion: 1, content: [{ type: "paragraph", content: [{ type: "text", text, marks }] }] }) as RichTextDoc;

  it.each(["javascript:alert(1)", "JAVASCRIPT:alert(1)", " javascript:alert(1)", "data:text/html,<script>alert(1)</script>", "vbscript:x", "/relative"])(
    "drops link with href %s",
    (href) => {
      editor = createSchotyEditor({ doc: para([{ type: "link", attrs: { href } }]) });
      expect(JSON.stringify(editor.getJSON())).not.toContain('"link"');
      expect(editor.getHTML()).not.toMatch(/javascript|data:|vbscript/i);
    },
  );

  it("neutralizes unsafe image sources", () => {
    editor = createSchotyEditor({ doc: { type: "doc", schemaVersion: 1, content: [{ type: "image", attrs: { src: "javascript:alert(1)" } }] } });
    expect(editor.getHTML()).not.toContain("javascript");
  });

  it("renders text content as text, never HTML", () => {
    editor = createSchotyEditor({ doc: para([], '<img src=x onerror="alert(1)"><script>alert(1)</script>') });
    expect(editor.view.dom.querySelector("img, script")).toBeNull();
  });

  it("does not execute or render HTML smuggled in unknown node attrs", () => {
    const doc = { type: "doc", schemaVersion: 1, content: [{ type: "evil", attrs: { html: "<img src=x onerror=alert(1)>" } }] } as RichTextDoc;
    editor = createSchotyEditor({ doc });
    expect(editor.view.dom.querySelector("img")).toBeNull();
    expect(fromEditorContent(editor.getJSON())).toEqual(doc);
  });
});

describe("bridge rejects malicious messages", () => {
  it.each([
    ["non-string", { v: 1, id: "a", cmd: "getDocument" }],
    ["malformed JSON", "{"],
    ["wrong version", JSON.stringify({ v: 2, id: "a", cmd: "getDocument" })],
    ["missing id", JSON.stringify({ v: 1, cmd: "getDocument" })],
    ["id with script", JSON.stringify({ v: 1, id: "<script>", cmd: "getDocument" })],
    ["unknown command", JSON.stringify({ v: 1, id: "a", cmd: "eval", code: "alert(1)" })],
    ["prototype pollution", '{"v":1,"id":"a","cmd":"format","format":"bold","__proto__":{"polluted":true}}'.replace('"format":"bold"', '"format":"__proto__"')],
    ["unknown format", JSON.stringify({ v: 1, id: "a", cmd: "format", format: "toggleHTML" })],
    ["bad mention id", JSON.stringify({ v: 1, id: "a", cmd: "insertMention", userId: "1 OR 1=1", label: "x" })],
    ["bad issue key", JSON.stringify({ v: 1, id: "a", cmd: "insertIssueRef", issueId: "0b8f6c9e-3a51-4f7e-9d0c-2f4a1b6e8c11", key: "javascript:1" })],
    ["bad image id", JSON.stringify({ v: 1, id: "a", cmd: "insertImage", attachmentId: "../../etc/passwd", alt: "" })],
    ["image with URL", JSON.stringify({ v: 1, id: "a", cmd: "insertImage", attachmentId: "https://evil.test/x.png", alt: "" })],
    ["oversized", JSON.stringify({ v: 1, id: "a", cmd: "getDocument", pad: "x".repeat(1_200_000) })],
    ["deep document", JSON.stringify({ v: 1, id: "a", cmd: "setDocument", doc: { type: "doc", schemaVersion: 1, content: [nest(80)] } })],
  ])("%s", (_, raw) => {
    editor = createSchotyEditor();
    const res = JSON.parse(handleBridgeRequest(editor, raw)) as { ok: boolean };
    expect(res.ok).toBe(false);
    expect(({} as Record<string, unknown>)["polluted"]).toBeUndefined();
  });
});

function nest(depth: number): object {
  let n: object = { type: "paragraph" };
  for (let i = 0; i < depth; i++) n = { type: "blockquote", content: [n] };
  return n;
}

describe("native inserts", () => {
  it("inserts an attachment image by reference only", () => {
    editor = createSchotyEditor();
    const id = "dcdf9d58-e271-4490-917a-1c7540a45c35";
    expect(call(editor, { v: 1, id: "a", cmd: "insertImage", attachmentId: id, alt: "Preview" }).ok).toBe(true);
    const doc = call(editor, { v: 1, id: "b", cmd: "getDocument" }).doc;
    expect(JSON.stringify(doc)).toContain(`"src":"schoty-attachment:${id}"`);
    expect(JSON.stringify(doc)).toContain(`"alt":"Preview"`);
  });
});

describe("Huly formats (ADR 0085)", () => {
  const huly: RichTextDoc = { type: "doc", schemaVersion: 1, content: [
    { type: "heading", attrs: { level: 2, textAlign: "center" }, content: [{ type: "text", text: "Title" }] },
    { type: "paragraph", attrs: { textAlign: "right" }, content: [
      { type: "text", marks: [{ type: "highlight" }], text: "hi" },
      { type: "text", marks: [{ type: "textStyle", attrs: { color: "#e5484d" } }], text: "red" },
      { type: "text", marks: [{ type: "subscript" }], text: "2" },
      { type: "text", marks: [{ type: "superscript" }], text: "3" },
      { type: "text", marks: [{ type: "underline" }], text: "u" },
      { type: "inlineMath", attrs: { latex: "x^2" } },
    ] },
    { type: "blockMath", attrs: { latex: "\\sum_i i" } },
  ] };

  it("round-trips highlight, color, sub/superscript, alignment and math", () => {
    editor = createSchotyEditor({ doc: huly });
    expect(fromEditorContent(editor.getJSON())).toEqual(huly);
  });

  it("names the seven colors it offers for the theme's shade and keeps the stored hex", () => {
    expect(TEXT_COLORS.map(textColorName)).toEqual(["red", "orange", "yellow", "green", "blue", "purple", "grey"]);
    expect([textColorName("#E5484D"), textColorName("#010203"), textColorName(undefined)]).toEqual(["red", undefined, undefined]);
    const colored = (color: string): RichTextDoc => ({ ...rich, content: [{ type: "paragraph", content: [{ type: "text", marks: [{ type: "textStyle", attrs: { color } }], text: "x" }] }] });
    editor = createSchotyEditor({ doc: colored("#e5484d") });
    const span = editor.view.dom.querySelector("span");
    expect(span?.dataset["textColor"]).toBe("red");
    expect(span?.style.color).toBe("rgb(229, 72, 77)");
    expect(fromEditorContent(editor.getJSON())).toEqual(colored("#e5484d"));
    editor.destroy();
    editor = createSchotyEditor({ doc: colored("#010203") });
    expect(editor.view.dom.querySelector("span")?.hasAttribute("data-text-color")).toBe(false);
  });

  it("disables checklist boxes in read-only text", () => {
    const list: RichTextDoc = { ...rich, content: [{ type: "taskList", content: [{ type: "taskItem", attrs: { checked: true }, content: [{ type: "paragraph", content: [{ type: "text", text: "done" }] }] }] }] };
    for (const editable of [true, false]) {
      editor = createSchotyEditor({ doc: list, editable });
      const box = editor.view.dom.querySelector("input");
      expect([box?.checked, box?.disabled]).toEqual([true, !editable]);
      editor.destroy();
    }
  });

  it("stores an rgb() color as #rrggbb (A05-21) and drops one the server would refuse", () => {
    editor = createSchotyEditor({ doc: { type: "doc", schemaVersion: 1, content: [
      { type: "paragraph", content: [{ type: "text", marks: [{ type: "bold" }, { type: "textStyle", attrs: { color: "rgb(1, 2, 3)" } }], text: "x" }] },
      { type: "paragraph", content: [{ type: "text", marks: [{ type: "bold" }, { type: "textStyle", attrs: { color: "var(--x)" } }], text: "y" }] },
    ] } });
    const saved = fromEditorContent(editor.getJSON()).content;
    expect(saved[0]?.content?.[0]?.marks).toEqual([{ type: "textStyle", attrs: { color: "#010203" } }, { type: "bold" }]);
    expect(saved[1]?.content?.[0]?.marks).toEqual([{ type: "bold" }]);
  });
});
