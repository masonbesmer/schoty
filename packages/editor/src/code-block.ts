/**
 * Code block chrome for hosts (ADR 0094): syntax-highlight decorations and a node view with the
 * language picker (editable) or the language name (read-only) in the block's top-right corner.
 * UI only: it adds no schema, so documents stay identical across hosts that do not load it (iOS).
 * Its own entry point (`@schoty/editor/code-block`) so the highlighter stays out of the iOS bundle.
 */
import { Extension } from "@tiptap/core";
import type { Node as PMNode } from "@tiptap/pm/model";
import { Plugin, PluginKey, type EditorState } from "@tiptap/pm/state";
import { Decoration, DecorationSet, type EditorView, type NodeView } from "@tiptap/pm/view";
import { highlightCode, highlightRanges } from "./highlight.ts";
import { CODE_LANGUAGES, findLanguage, languageLabel } from "./languages.ts";

const key = new PluginKey<DecorationSet>("schotyCodeHighlight");

function decorations(doc: PMNode): DecorationSet {
  const found: Decoration[] = [];
  doc.descendants((node, pos) => {
    if (node.type.name !== "codeBlock") return true;
    const { nodes } = highlightCode(node.textContent, node.attrs["language"]);
    for (const range of highlightRanges(nodes)) found.push(Decoration.inline(pos + 1 + range.from, pos + 1 + range.to, { class: range.className }));
    return false;
  });
  return DecorationSet.create(doc, found);
}

/** The name the corner shows: the chosen language, "Auto · <detected>" while editing, the detected one when read-only. */
export function codeBlockCaption(language: unknown, text: string, editable: boolean): string {
  const chosen = languageLabel(language);
  if (chosen) return chosen;
  const detected = highlightCode(text, null).language;
  const label = detected ? findLanguage(detected)?.label : undefined;
  if (editable) return label ? `Auto · ${label}` : "Auto-detect";
  return label ?? "";
}

class CodeBlockView implements NodeView {
  dom: HTMLElement;
  contentDOM: HTMLElement;
  private bar: HTMLElement;
  private pre: HTMLElement;
  private select: HTMLSelectElement | undefined;
  private label: HTMLElement | undefined;
  private node: PMNode;

  constructor(node: PMNode, private view: EditorView, private getPos: () => number | undefined) {
    this.node = node;
    const doc = view.dom.ownerDocument;
    this.dom = doc.createElement("div");
    this.dom.className = "code-block";
    this.bar = doc.createElement("div");
    this.bar.className = "code-block-bar";
    this.bar.contentEditable = "false";
    if (view.editable) {
      this.select = doc.createElement("select");
      this.select.className = "code-block-language";
      this.select.setAttribute("aria-label", "Code block language");
      this.select.title = "Code block language";
      this.select.addEventListener("change", () => { this.choose(this.select?.value ?? ""); });
      this.bar.append(this.select);
    } else {
      this.label = doc.createElement("span");
      this.label.className = "code-block-language";
      this.bar.append(this.label);
    }
    this.pre = doc.createElement("pre");
    this.contentDOM = doc.createElement("code");
    this.pre.append(this.contentDOM);
    this.dom.append(this.bar, this.pre);
    this.sync();
  }

  private choose(value: string) {
    const pos = this.getPos();
    if (pos === undefined) return;
    this.view.dispatch(this.view.state.tr.setNodeMarkup(pos, undefined, { ...this.node.attrs, language: value || null }));
  }

  private sync() {
    const stored = this.node.attrs["language"] as unknown;
    const language = typeof stored === "string" && stored.trim() ? stored : "";
    const value = findLanguage(language)?.id ?? language;
    const caption = codeBlockCaption(language, this.node.textContent, this.view.editable);
    this.dom.dataset["language"] = value;
    this.contentDOM.className = value ? `language-${value}` : "";
    // A reader cannot put the caret in the code, so the scrolling <pre> is a tab stop of its own: a long line can be
    // scrolled with the keyboard (WCAG 2.1.1, R03-19), as in posted comments (CodeBlock.tsx). While editing the caret does it.
    if (this.view.editable) this.pre.removeAttribute("tabindex"); else this.pre.tabIndex = 0;
    if (this.label) {
      this.label.textContent = caption;
      this.bar.hidden = !caption;
    }
    if (this.select) {
      const options: [string, string][] = [["", value ? "Auto-detect" : caption], ...CODE_LANGUAGES.map((l): [string, string] => [l.id, l.label])];
      // A language Schoty does not know (from another tool's fence) stays selectable as itself.
      if (value && !findLanguage(value)) options.push([value, value]);
      const signature = options.map(([v, l]) => `${v}=${l}`).join("|");
      if (this.select.dataset["options"] !== signature) {
        this.select.replaceChildren(...options.map(([v, l]) => Object.assign(this.select!.ownerDocument.createElement("option"), { value: v, textContent: l })));
        this.select.dataset["options"] = signature;
      }
      this.select.value = value;
    }
  }

  update(node: PMNode): boolean {
    if (node.type !== this.node.type) return false;
    this.node = node;
    this.sync();
    return true;
  }

  stopEvent(event: Event): boolean {
    return this.bar.contains(event.target as globalThis.Node | null);
  }

  ignoreMutation(mutation: MutationRecord | { type: "selection"; target: globalThis.Node }): boolean {
    if (mutation.type === "selection") return false;
    if (this.bar.contains(mutation.target)) return true;
    return mutation.type === "attributes" && (mutation.target === this.dom || mutation.target === this.pre || mutation.target === this.contentDOM);
  }
}

/** Highlighting and the language corner for code blocks; add it to an editor's host extensions. */
export const CodeBlockChrome = Extension.create({
  name: "schotyCodeBlockChrome",
  addProseMirrorPlugins() {
    return [new Plugin<DecorationSet>({
      key,
      state: {
        init: (_, state: EditorState) => decorations(state.doc),
        apply: (tr, old) => tr.docChanged ? decorations(tr.doc) : old,
      },
      props: {
        decorations: (state) => key.getState(state),
        nodeViews: { codeBlock: (node, view, getPos) => new CodeBlockView(node, view, getPos) },
      },
    })];
  },
});
