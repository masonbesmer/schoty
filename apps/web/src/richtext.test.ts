import { describe, expect, it } from "vitest";
import { blank, plainText, sameDoc } from "./richtext.ts";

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

describe("plainText", () => {
  it("writes a line per block with mentions, references and code", () => {
    expect(plainText(doc(
      { type: "paragraph", content: [{ type: "text", text: "Hi " }, { type: "mention", attrs: { label: "Ava" } }, { type: "text", text: ", see " }, { type: "issueRef", attrs: { key: "ATL-1" } }] },
      { type: "codeBlock", content: [{ type: "text", text: "go test" }] },
    ))).toBe("Hi @Ava, see ATL-1\ngo test");
  });
});
