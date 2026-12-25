import { describe, expect, it } from "vitest";
import { blank, plainText, sameDoc, sameText, trimmed } from "./richtext.ts";

const doc = (...content: object[]) => ({ type: "doc", content });

describe("blank", () => {
  it("counts an empty code block, list or spaces as nothing to send (A05-5)", () => {
    expect(blank(doc({ type: "codeBlock" }))).toBe(true);
    expect(blank(doc({ type: "paragraph", content: [{ type: "text", text: "  " }, { type: "hardBreak" }] }))).toBe(true);
    expect(blank(doc({ type: "bulletList", content: [{ type: "listItem", content: [{ type: "paragraph" }] }] }))).toBe(true);
  });
  it("keeps text, a mention or a formula", () => {
    expect(blank(doc({ type: "codeBlock", content: [{ type: "text", text: "x" }] }))).toBe(false);
    expect(blank(doc({ type: "paragraph", content: [{ type: "mention", attrs: { id: "u", label: "Ava" } }] }))).toBe(false);
    expect(blank(doc({ type: "blockMath", attrs: { latex: "x" } }))).toBe(false);
  });
});

describe("sameDoc", () => {
  it("ignores key order and empty values, as the server's canonical answer differs only there (A05-4)", () => {
    const typed = { type: "doc", schemaVersion: 1, content: [{ type: "paragraph", attrs: { textAlign: null }, content: [{ type: "text", text: "v1" }] }] };
    const saved = { content: [{ content: [{ text: "v1", type: "text" }], type: "paragraph" }], schemaVersion: 1, type: "doc" };
    expect(sameDoc(typed, saved)).toBe(true);
    expect(sameDoc(typed, { ...saved, content: [{ type: "paragraph", content: [{ type: "text", text: "v2" }] }] })).toBe(false);
  });
});

describe("sameText", () => {
  const mention = (id: string, title: string) => doc({ type: "paragraph", content: [{ type: "text", text: "see " }, { type: "issueRef", attrs: { id, key: "A-1", title, statusName: "Todo" } }] });
  it("takes a mentioned issue's new title for no edit, and another issue for one", () => {
    expect(sameText(mention("1", "Old"), mention("1", "New"))).toBe(true);
    expect(sameText(mention("1", "Old"), mention("2", "Old"))).toBe(false);
    expect(sameDoc(mention("1", "Old"), mention("1", "New"))).toBe(false);
  });
});

describe("plainText", () => {
  it("writes a line per block with mentions, references and code", () => {
    expect(plainText(doc(
      { type: "paragraph", content: [{ type: "text", text: "Hi " }, { type: "mention", attrs: { label: "Ava" } }, { type: "text", text: ", see " }, { type: "issueRef", attrs: { key: "ATL-1" } }] },
      { type: "codeBlock", content: [{ type: "text", text: "go test" }] },
    ))).toBe("Hi @Ava, see ATL-1\ngo test");
  });
});

describe("trimmed", () => {
  const p = (text?: string) => ({ type: "paragraph", ...(text !== undefined && { content: [{ type: "text", text }] }) });
  it("drops the empty paragraphs at the end, which Enter or the editor left there (A17-4, R09b-3)", () => {
    const list = { type: "bulletList", content: [{ type: "listItem", content: [p("One")] }] };
    expect(trimmed(doc(p("Hi"), list, p(), { type: "paragraph", content: [{ type: "hardBreak" }] })).content).toEqual([p("Hi"), list]);
    expect(sameText(trimmed(doc(p("Hi"), list, p())), trimmed(doc(p("Hi"), list)))).toBe(true);
  });
  it("keeps empty paragraphs between text, a last paragraph with text, and the document's other keys", () => {
    expect(trimmed(doc(p("a"), p(), p("b"))).content).toEqual([p("a"), p(), p("b")]);
    expect(trimmed({ type: "doc", schemaVersion: 1, content: [p("a"), p()] })).toEqual({ type: "doc", schemaVersion: 1, content: [p("a")] });
    expect(trimmed(doc(p(), p())).content).toEqual([]);
  });
});
