import "katex/dist/katex.min.css";
import { createSchotyEditor, TEXT_COLORS, type RichTextDoc as EditorDoc } from "@schoty/editor";
import type { RichTextDoc } from "@schoty/sdk";
import type { Editor as Tiptap } from "@tiptap/core";
import { BubbleMenu } from "@tiptap/extension-bubble-menu";
import { Placeholder } from "@tiptap/extensions";
import { useEffect, useId, useReducer, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { Picker, type Option } from "./Picker.tsx";
import { Popover } from "./Popover.tsx";

/**
 * Mounts the shared Tiptap schema (ADR 0085). Content is built from JSON nodes; no HTML is rendered.
 * Selecting text shows a format menu; `insert` adds the row of insert buttons under the text.
 */
export default function DescriptionEditor({ doc, onChange, onBlur, editable = true, label = "Description", autoFocus = false, placeholder, insert = false, people = [] }: {
  doc: RichTextDoc; onChange: (doc: RichTextDoc) => void; onBlur?: () => void; editable?: boolean; label?: string; autoFocus?: boolean;
  placeholder?: string | undefined; insert?: boolean; people?: Option[];
}) {
  const element = useRef<HTMLDivElement>(null);
  // Tiptap places the menu next to the text while a selection is shown and detaches it otherwise.
  const [menuElement] = useState(() => Object.assign(document.createElement("div"), { className: "format-menu" }));
  const change = useRef(onChange);
  const blur = useRef(onBlur);
  useEffect(() => { change.current = onChange; blur.current = onBlur; }, [onChange, onBlur]);
  const [editor, setEditor] = useState<Tiptap>();
  const [, render] = useReducer((n: number) => n + 1, 0);
  useEffect(() => {
    if (!element.current) return;
    menuElement.setAttribute("role", "toolbar");
    menuElement.setAttribute("aria-label", "Formatting");
    const escape = (event: KeyboardEvent) => { if (event.key === "Escape") { event.preventDefault(); e.commands.focus(); } };
    menuElement.addEventListener("keydown", escape);
    const e = createSchotyEditor({
      element: element.current, doc: doc as unknown as EditorDoc, editable,
      onChange: (next) => { change.current(next as unknown as RichTextDoc); },
      extensions: [
        BubbleMenu.configure({
          element: menuElement, shouldShow: ({ editor: ed, view, from, to }) => ed.isEditable && from !== to && !ed.isActive("codeBlock") && (view.hasFocus() || menuElement.contains(document.activeElement)),
          // Inside the text's own width, so it never covers the sidebar or the properties column.
          options: { placement: "top-start", shift: { padding: 0, boundary: element.current } },
        }),
        ...(placeholder ? [Placeholder.configure({ placeholder })] : []),
      ],
    });
    if (!editable) e.view.dom.setAttribute("aria-readonly", "true");
    e.view.dom.setAttribute("aria-label", label);
    e.view.dom.setAttribute("role", "textbox");
    e.view.dom.setAttribute("aria-multiline", "true");
    e.on("transaction", render);
    e.on("blur", ({ event }) => {
      if (menuElement.contains(event.relatedTarget as Node | null)) return;
      // Tiptap skips the hide on the first blur after a click in the menu; leaving the text always hides it.
      e.view.dispatch(e.state.tr.setMeta("bubbleMenu", "hide"));
      blur.current?.();
    });
    // A click on a formula edits its LaTeX.
    const edit = (event: MouseEvent) => {
      const math = (event.target as Element).closest<HTMLElement>('[data-type="inline-math"], [data-type="block-math"]');
      if (!math || !e.isEditable) return;
      const latex = prompt("LaTeX", math.dataset.latex ?? "");
      if (latex === null) return;
      const pos = e.view.posAtDOM(math, 0);
      if (math.dataset.type === "inline-math") e.chain().focus().updateInlineMath({ latex, pos }).run();
      else e.chain().focus().updateBlockMath({ latex, pos }).run();
    };
    e.view.dom.addEventListener("click", edit);
    setEditor(e);
    if (autoFocus) e.commands.focus("end");
    return () => { e.view.dom.removeEventListener("click", edit); menuElement.removeEventListener("keydown", escape); e.destroy(); menuElement.remove(); };
    // The editor owns its state after mount; a new document remounts it through the parent's key.
  }, []); // eslint-disable-line react-hooks/exhaustive-deps
  return <div className="rich-editor">
    <div ref={element} className="editor" />
    {editor && createPortal(<FormatMenu editor={editor} />, menuElement)}
    {insert && editable && editor && <InsertRow editor={editor} people={people} />}
  </div>;
}

type Mode = "format" | "link" | "color";

/** A format button; mousedown is cancelled so the text selection survives the click. */
function Button({ name, active, onPress, children }: { name: string; active?: boolean; onPress: () => void; children: ReactNode }) {
  // A glyph that is not part of its name ("H1" for Heading 1) is drawn by CSS, so it is not read as the label.
  if (typeof children === "string") children = <span className="glyph" data-glyph={children} />;
  return <button type="button" className="format-button" aria-label={name} title={name} {...(active !== undefined && { "aria-pressed": active })}
    onMouseDown={(event) => { event.preventDefault(); }} onClick={onPress}>{children}</button>;
}

/** Huly's order (ADR 0085): headings, marks, link, lists, alignment, quote, code and math. */
function FormatMenu({ editor }: { editor: Tiptap }) {
  const [mode, setMode] = useState<Mode>("format");
  const [href, setHref] = useState("");
  const run = (command: (c: ReturnType<Tiptap["chain"]>) => ReturnType<Tiptap["chain"]>) => { command(editor.chain().focus()).run(); };
  const math = (block: boolean) => {
    const { from, to } = editor.state.selection;
    const latex = editor.state.doc.textBetween(from, to, " ");
    run((c) => block ? c.deleteSelection().insertBlockMath({ latex }) : c.deleteSelection().insertInlineMath({ latex }));
  };
  if (mode === "link") return <form className="format-link" onSubmit={(event) => {
    event.preventDefault();
    run((c) => href.trim() ? c.extendMarkRange("link").setLink({ href: href.trim() }) : c.extendMarkRange("link").unsetLink());
    setMode("format");
  }}>
    <input aria-label="Link address" placeholder="https://" value={href} autoFocus onChange={(event) => { setHref(event.target.value); }} />
    <button type="submit">Apply</button>
    <button type="button" className="secondary" onClick={() => { setMode("format"); editor.commands.focus(); }}>Cancel</button>
  </form>;
  if (mode === "color") return <>
    {TEXT_COLORS.map((color) => <Button key={color} name={`Text color ${color}`} active={editor.isActive("textStyle", { color })}
      onPress={() => { run((c) => c.setColor(color)); setMode("format"); }}><span className="swatch" style={{ background: color }} /></Button>)}
    <Button name="Default color" onPress={() => { run((c) => c.unsetColor()); setMode("format"); }}>⨯</Button>
  </>;
  const sep = <span className="format-divider" aria-hidden="true" />;
  return <>
    {([1, 2, 3] as const).map((level) => <Button key={level} name={`Heading ${String(level)}`} active={editor.isActive("heading", { level })}
      onPress={() => { run((c) => c.toggleHeading({ level })); }}>{`H${"₁₂₃"[level - 1] ?? ""}`}</Button>)}
    {sep}
    <Button name="Bold" active={editor.isActive("bold")} onPress={() => { run((c) => c.toggleBold()); }}><b>B</b></Button>
    <Button name="Italic" active={editor.isActive("italic")} onPress={() => { run((c) => c.toggleItalic()); }}><i>I</i></Button>
    <Button name="Strikethrough" active={editor.isActive("strike")} onPress={() => { run((c) => c.toggleStrike()); }}><s>S</s></Button>
    <Button name="Underline" active={editor.isActive("underline")} onPress={() => { run((c) => c.toggleUnderline()); }}><u>U</u></Button>
    <Button name="Highlight" active={editor.isActive("highlight")} onPress={() => { run((c) => c.toggleHighlight()); }}><mark>H</mark></Button>
    <Button name="Text color" active={editor.isActive("textStyle")} onPress={() => { setMode("color"); }}><span className="text-color">A</span></Button>
    <Button name="Subscript" active={editor.isActive("subscript")} onPress={() => { run((c) => c.toggleSubscript()); }}>x₂</Button>
    <Button name="Superscript" active={editor.isActive("superscript")} onPress={() => { run((c) => c.toggleSuperscript()); }}>x²</Button>
    {sep}
    <Button name="Link" active={editor.isActive("link")} onPress={() => { setHref(String(editor.getAttributes("link")["href"] ?? "")); setMode("link"); }}>🔗</Button>
    {sep}
    <Button name="Numbered list" active={editor.isActive("orderedList")} onPress={() => { run((c) => c.toggleOrderedList()); }}>1.</Button>
    <Button name="Bulleted list" active={editor.isActive("bulletList")} onPress={() => { run((c) => c.toggleBulletList()); }}>•</Button>
    <Button name="Checklist" active={editor.isActive("taskList")} onPress={() => { run((c) => c.toggleTaskList()); }}>☑</Button>
    {sep}
    {(["left", "center", "right"] as const).map((side) => <Button key={side} name={`Align ${side}`} active={editor.isActive({ textAlign: side })}
      onPress={() => { run((c) => c.setTextAlign(side)); }}><span className={`align-glyph align-${side}`} /></Button>)}
    {sep}
    <Button name="Quote" active={editor.isActive("blockquote")} onPress={() => { run((c) => c.toggleBlockquote()); }}>❝</Button>
    {sep}
    <Button name="Code" active={editor.isActive("code")} onPress={() => { run((c) => c.toggleCode()); }}><code>{"<>"}</code></Button>
    <Button name="Code block" active={editor.isActive("codeBlock")} onPress={() => { run((c) => c.toggleCodeBlock()); }}><code>{"{}"}</code></Button>
    <Button name="Math" onPress={() => { math(false); }}>∑</Button>
    <Button name="Math block" onPress={() => { math(true); }}>∑∑</Button>
  </>;
}

/** The row under the text: insert a table or mention someone (attachments stay in the issue's action row). */
function InsertRow({ editor, people }: { editor: Tiptap; people: Option[] }) {
  const id = useId();
  const anchor = useRef<HTMLButtonElement>(null);
  return <div className="insert-row" role="toolbar" aria-label="Insert">
    <button type="button" className="quiet" onClick={() => { editor.chain().focus().insertTable({ rows: 3, cols: 3, withHeaderRow: true }).run(); }}>Table</button>
    <button ref={anchor} type="button" className="quiet" popoverTarget={`${id}-pop`} disabled={!people.length}>Mention</button>
    <Popover id={`${id}-pop`} anchor={anchor} label="Mention">
      <Picker label="Mention" single options={people} selected={[]} onChange={([person]) => {
        const label = people.find((option) => option.id === person)?.label;
        if (!person || !label) return;
        document.getElementById(`${id}-pop`)?.hidePopover();
        editor.chain().focus().insertContent([{ type: "mention", attrs: { id: person, label } }, { type: "text", text: " " }]).run();
      }} />
    </Popover>
  </div>;
}
