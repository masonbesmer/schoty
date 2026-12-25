import type { RichTextDoc } from "@schoty/sdk";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { plainText, RichBoundary, RichView } from "./RichView.tsx";

const t = (text: string, ...marks: object[]) => ({ type: "text", text, ...(marks.length > 0 && { marks }) });
const p = (...content: (string | object)[]) => ({ type: "paragraph", content: content.map((item) => typeof item === "string" ? t(item) : item) });
const html = (...content: object[]) => renderToStaticMarkup(<RichView doc={{ type: "doc", schemaVersion: 1, content } as unknown as RichTextDoc} />);
const cell = (type: string, text: string, attrs?: object) => ({ type, ...(attrs && { attrs }), content: [p(text)] });

describe("RichView: tables (R03b-1)", () => {
  it("draws a table as a grid in a box of its own, header and body cells apart", () => {
    const out = html({ type: "table", content: [
      { type: "tableRow", content: [cell("tableHeader", "Name"), cell("tableHeader", "Status")] },
      { type: "tableRow", content: [cell("tableCell", "Alpha"), cell("tableCell", "Done")] },
    ] });
    expect(out).toBe('<div class="rich-text"><div class="rich-table"><table><tbody>'
      + "<tr><th><p>Name</p></th><th><p>Status</p></th></tr><tr><td><p>Alpha</p></td><td><p>Done</p></td></tr>"
      + "</tbody></table></div></div>");
  });
  it("keeps a cell's span when it is one the server stores (2 to 100) and drops any other", () => {
    const row = (attrs: object) => html({ type: "table", content: [{ type: "tableRow", content: [cell("tableCell", "x", attrs)] }] });
    expect(row({ colspan: 2, rowspan: 3 })).toContain('<td colSpan="2" rowSpan="3">');
    expect(row({ colspan: 1, rowspan: 1 })).toContain("<td><p>x</p></td>");
    for (const bad of [0, -1, 101, 2.5, "2", null]) expect(row({ colspan: bad, rowspan: bad })).toContain("<td><p>x</p></td>");
  });
  it("a box that does not scroll is no tab stop", () => {
    expect(html({ type: "table", content: [] })).not.toContain("tabindex");
  });
});

describe("RichView: lists (R03b-1, R03b-2)", () => {
  const item = (...content: object[]) => ({ type: "listItem", content });
  it("numbers a list from its stored start, in its stored numbering", () => {
    const list = (attrs?: object) => html({ type: "orderedList", ...(attrs && { attrs }), content: [item(p("a"))] });
    expect(list({ start: 5 })).toContain('<ol start="5">');
    expect(list({ start: 3, type: "A" })).toContain('<ol start="3" type="A">');
    expect(list({ type: "i" })).toContain('<ol type="i">');
    expect(list({ start: 1, type: "1" })).toContain("<ol><li>");
    expect(list()).toContain("<ol><li>");
    for (const bad of [0, -4, 1.5, "7", 1_000_001]) expect(list({ start: bad, type: "disc" })).toContain("<ol><li>");
  });
  it("nests a list inside the item it belongs to", () => {
    expect(html({ type: "bulletList", content: [item(p("Two"), { type: "bulletList", content: [item(p("Two A"))] })] }))
      .toContain("<ul><li><p>Two</p><ul><li><p>Two A</p></li></ul></li></ul>");
  });
  it("a checklist item is its box, then its text in one element, so they share a line", () => {
    const out = html({ type: "taskList", content: [
      { type: "taskItem", attrs: { checked: true }, content: [p("Done")] }, { type: "taskItem", attrs: { checked: false }, content: [p("Open")] },
    ] });
    expect(out).toContain('<ul class="task-list"><li data-checked="true"><input type="checkbox" disabled="" aria-label="Task item" checked=""/><div><p>Done</p></div></li>');
    expect(out).toContain('<li data-checked="false"><input type="checkbox" disabled="" aria-label="Task item"/><div><p>Open</p></div></li>');
  });
});

describe("RichView: formulas, dividers and the rest of the editor's schema", () => {
  it("shows a formula's LaTeX text until KaTeX has loaded (the first paint needs no KaTeX)", () => {
    expect(html(p("so ", { type: "inlineMath", attrs: { latex: "a^2" } }))).toContain('<p>so <code class="math-source">a^2</code></p>');
    expect(html({ type: "blockMath", attrs: { latex: "\\frac{1}{2}" } })).toContain('<pre class="math-source"><code>\\frac{1}{2}</code></pre>');
    expect(html({ type: "blockMath" })).toContain('<pre class="math-source"><code></code></pre>');
  });
  it("draws a divider, alignment, headings outside the page's outline, and marks", () => {
    expect(html({ type: "horizontalRule" })).toContain("<hr/>");
    expect(html({ type: "paragraph", attrs: { textAlign: "center" }, content: [t("mid")] })).toContain('<p style="text-align:center">mid</p>');
    expect(html({ type: "paragraph", attrs: { textAlign: "justify" }, content: [t("x")] })).toContain("<p>x</p>");
    expect(html({ type: "heading", attrs: { level: 2 }, content: [t("Title")] })).toContain('<p class="rich-heading" data-level="2">Title</p>');
    expect(html(p(t("b", { type: "bold" }, { type: "italic" }), t("2", { type: "subscript" }), t("3", { type: "superscript" }))))
      .toContain("<p><em><strong>b</strong></em><sub>2</sub><sup>3</sup></p>");
    expect(html(p(t("red", { type: "textStyle", attrs: { color: "#e5484d" } })))).toMatch(/<span style="color:#e5484d" data-text-color="[a-z]+">red<\/span>/u);
  });
  it("links only to safe addresses", () => {
    const link = (href: unknown) => html(p(t("go", { type: "link", attrs: { href } })));
    expect(link("https://example.test/a")).toContain('<a href="https://example.test/a" target="_blank" rel="noopener noreferrer nofollow">go</a>');
    for (const bad of ["javascript:alert(1)", "data:text/html,x", "/relative", 7]) expect(link(bad)).toContain("<p>go</p>");
  });
  it("an issue reference is a link where the reader has an address for it, else its chip alone", () => {
    const ref = { type: "issueRef", attrs: { id: "1", key: "ATL-9", title: "Fix it", statusName: "Done" } };
    const doc = { type: "doc", schemaVersion: 1, content: [p(ref)] } as unknown as RichTextDoc;
    expect(renderToStaticMarkup(<RichView doc={doc} issueLink={(key) => ({ href: `/i/${key}` })} />))
      .toContain('<a class="issue-ref" href="/i/ATL-9"><span class="issue-ref-key">ATL-9</span> <span class="issue-ref-title">Fix it</span> <span class="issue-ref-status">Done</span></a>');
    expect(renderToStaticMarkup(<RichView doc={doc} />)).toContain('<span class="issue-ref"><span class="issue-ref-key">ATL-9</span>');
  });
  it("shows an attachment image only when the reader's view can serve it", () => {
    const image = { type: "image", attrs: { src: "attachment:abc", alt: "Plan" } };
    const doc = { type: "doc", schemaVersion: 1, content: [image] } as unknown as RichTextDoc;
    expect(renderToStaticMarkup(<RichView doc={doc} image={(src) => `/files/${src.slice(11)}`} />)).toContain('<img class="schoty-image" src="/files/abc" alt="Plan"/>');
    expect(renderToStaticMarkup(<RichView doc={doc} />)).toContain('<span class="muted">[Image: Plan]</span>');
    expect(html({ type: "image", attrs: { src: "https://example.test/x.png" } })).toContain("External image (not loaded)");
  });
  it("names what it cannot draw instead of dropping it", () => {
    expect(html({ type: "somethingNew" })).toContain("[Unsupported content]");
  });
});

describe("RichView: a text made to break the page (REV1-1)", () => {
  const quotes = (levels: number) => { let node: object = p("deep"); for (let at = 0; at < levels; at++) node = { type: "blockquote", content: [node] }; return node; };
  it("draws what the server stores (64 levels) and shows deeper text as its words", () => {
    expect(html(quotes(63)).match(/<blockquote>/gu)).toHaveLength(63);
    const deep = html(quotes(5000), p("after"));
    expect(deep.match(/<blockquote>/gu)?.length).toBeLessThanOrEqual(100);
    expect(deep).toContain("deep");
    expect(deep).toContain("<p>after</p>");
  });
  it("lets the spans of one row ask for 200 columns at most", () => {
    const row = html({ type: "table", content: [{ type: "tableRow", content: Array.from({ length: 50 }, () => cell("tableCell", "x", { colspan: 100, rowspan: 2 })) }] });
    expect(row.match(/colSpan="100"/gu)).toHaveLength(2);
    expect(row.match(/rowSpan="2"/gu)).toHaveLength(50);
  });
  it("keeps the words, one block a line, when the text could not be drawn", () => {
    expect(plainText([p("One ", { type: "mention", attrs: { label: "Ava" } }, { type: "hardBreak" }, "two"), { type: "bulletList", content: [{ type: "listItem", content: [p("three")] }] },
      { type: "blockMath", attrs: { latex: "a^2" } }])).toBe("One @Ava\ntwo\nthree\na^2");
  });
  it("an error in one text is that text's, until the text changes", () => {
    const doc = { type: "doc", schemaVersion: 1, content: [p("words")] } as unknown as RichTextDoc;
    const boundary = new RichBoundary({ doc, children: "drawn" });
    expect(boundary.render()).toBe("drawn");
    boundary.state = { ...boundary.state, ...RichBoundary.getDerivedStateFromError() };
    expect(renderToStaticMarkup(boundary.render())).toContain("words");
    expect(RichBoundary.getDerivedStateFromProps({ doc }, boundary.state)).toBeNull();
    expect(RichBoundary.getDerivedStateFromProps({ doc: { ...doc } }, boundary.state)).toMatchObject({ failed: false });
  });
});
