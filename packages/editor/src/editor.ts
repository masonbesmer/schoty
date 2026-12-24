import { Editor, Extension, type Command, type Extensions } from "@tiptap/core";
import type { Node as PMNode } from "@tiptap/pm/model";
import { NodeSelection, Plugin, PluginKey, TextSelection } from "@tiptap/pm/state";
import { BridgeError, parseRequest, type Event, type Format, type Response } from "./bridge.ts";
import { DocumentError, fromEditorContent, toEditorContent, type RichTextDoc } from "./document.ts";
import { schotyExtensions, isSafeHref, type SchotyBehaviour } from "./schema.ts";

export interface SchotyEditorOptions extends SchotyBehaviour {
  element?: HTMLElement;
  doc?: RichTextDoc;
  editable?: boolean;
  onChange?: (doc: RichTextDoc) => void;
  /** UI-only extensions (menus, placeholder) added by a host; they must not add schema. */
  extensions?: Extensions;
}

/** Creates an editor bound to the shared Schoty schema. Used by web and the mobile bundle. */
export function createSchotyEditor(opts: SchotyEditorOptions = {}): Editor {
  const editor = new Editor({
    ...(opts.element ? { element: opts.element } : {}),
    extensions: [...schotyExtensions({ imageSource: opts.imageSource, ownsAttachment: opts.ownsAttachment, mentionSuggestion: opts.mentionSuggestion, resolveIssueKey: opts.resolveIssueKey, onPasteRefused: opts.onPasteRefused }), ...(opts.extensions ?? [])],
    content: opts.doc ? toEditorContent(opts.doc) : { type: "doc", content: [{ type: "paragraph" }] },
    editable: opts.editable ?? true,
    onUpdate: ({ editor: e, transaction }) => {
      // The empty line Tiptap's TrailingNode puts after a list, code block or table that ends the text arrives with the
      // first selection the editor takes: nobody typed it, so it is no change. Telling the host of it saved a
      // description that was only clicked into and made a form that was only tabbed through ask to discard (R09b-3).
      if (!transaction.docChanged && onlyTrailingLine(transaction.before, e.state.doc)) return;
      opts.onChange?.(fromEditorContent(e.getJSON()));
    },
  });
  return editor;
}

/** Whether `after` is `before` with one empty paragraph added at its end. */
function onlyTrailingLine(before: PMNode, after: PMNode): boolean {
  const last = after.lastChild;
  return last !== null && last.type.name === "paragraph" && last.content.size === 0 && after.childCount === before.childCount + 1
    && after.content.cut(0, after.content.size - last.nodeSize).eq(before.content);
}

export function applyFormat(editor: Editor, format: Format): void {
  const c = editor.chain().focus();
  switch (format) {
    case "bold": c.toggleBold().run(); break;
    case "italic": c.toggleItalic().run(); break;
    case "strike": c.toggleStrike().run(); break;
    case "code": c.toggleCode().run(); break;
    case "bulletList": c.toggleBulletList().run(); break;
    case "orderedList": c.toggleOrderedList().run(); break;
    case "taskList": c.toggleTaskList().run(); break;
    case "blockquote": c.toggleBlockquote().run(); break;
    case "codeBlock": c.toggleCodeBlock().run(); break;
    case "heading1": c.toggleHeading({ level: 1 }).run(); break;
    case "heading2": c.toggleHeading({ level: 2 }).run(); break;
    case "heading3": c.toggleHeading({ level: 3 }).run(); break;
  }
}

/**
 * Inserts an empty code block below the line being typed and puts the cursor in it, so the line keeps its text,
 * mentions and references. A selection, an empty line or a code block toggles instead, as the format menu does.
 */
export function insertCodeBlock(editor: Editor): boolean {
  const { $from, empty } = editor.state.selection;
  const line = $from.parent;
  if (!empty || !line.isTextblock || line.content.size === 0 || line.type.name === "codeBlock") return editor.chain().focus().toggleCodeBlock().run();
  const at = $from.after();
  return editor.chain().focus().insertContentAt(at, { type: "codeBlock" }).setTextSelection(at + 1).run();
}

/**
 * After inserting a block that is selected as a whole (an image, a formula), puts the caret in the line under it, making one
 * if there is none: the next key pressed would replace the selected block (P13-002).
 */
export const caretUnderBlock: Command = ({ tr, state, dispatch }) => {
  const { selection } = tr;
  if (!(selection instanceof NodeSelection) || selection.node.isInline) return true;
  if (!dispatch) return true;
  const under = selection.to;
  const paragraph = state.schema.nodes.paragraph;
  if (paragraph && tr.doc.resolve(under).nodeAfter?.type !== paragraph) tr.insert(under, paragraph.create());
  tr.setSelection(TextSelection.create(tr.doc, under + 1)).scrollIntoView();
  return true;
};

/**
 * Handles one bridge request string and returns the response string. Pure with respect
 * to the bridge transport, so it is unit-tested without WebKit.
 */
export function handleBridgeRequest(editor: Editor, raw: unknown): string {
  let id: string | null = null;
  try {
    const req = parseRequest(raw);
    id = req.id;
    let res: Response = { v: 1, id, ok: true };
    switch (req.cmd) {
      case "setDocument":
        editor.commands.setContent(toEditorContent(req.doc), { emitUpdate: false });
        break;
      case "getDocument":
        res = { v: 1, id, ok: true, doc: fromEditorContent(editor.getJSON()) };
        break;
      case "focus":
        editor.commands.focus();
        break;
      case "setEditable":
        editor.setEditable(req.editable, false); // not a user edit: no change event
        break;
      case "format":
        applyFormat(editor, req.format);
        break;
      case "insertMention":
        editor.chain().focus().insertContent({ type: "mention", attrs: { id: req.userId, label: req.label } }).run();
        break;
      case "insertIssueRef":
        editor.chain().focus().insertContent({ type: "issueRef", attrs: { id: req.issueId, key: req.key } }).run();
        break;
      case "insertImage":
        // Only an attachment reference crosses the bridge; the host serves its bytes.
        editor.chain().focus().setImage({ src: `schoty-attachment:${req.attachmentId}`, ...(req.alt ? { alt: req.alt } : {}) }).command(caretUnderBlock).run();
        break;
    }
    return JSON.stringify(res);
  } catch (e) {
    const error = e instanceof BridgeError || e instanceof DocumentError ? e.message : "internal error";
    return JSON.stringify({ v: 1, id, ok: false, error } satisfies Response);
  }
}

/** Link clicks never navigate the editor; a safe href is handed to the host instead. */
export function interceptLinks(root: HTMLElement, open: (e: Event & { type: "openLink" }) => void): void {
  root.addEventListener("click", (ev) => {
    const a = (ev.target as Element | null)?.closest?.("a");
    if (!a) return;
    ev.preventDefault();
    const href = a.getAttribute("href");
    if (isSafeHref(href)) open({ v: 1, type: "openLink", href });
  });
}

/**
 * ProseMirror takes every Escape in the text (it calls preventDefault), so a dialog or view around the editor never saw it
 * (A04-3, A05-2). With this host extension Escape is left to the page unless `popupOpen` says one of the host's popups
 * over the text (a suggestion list, the format menu) is open: that popup closes first.
 */
export const escapeLeaves = (popupOpen: () => boolean) => Extension.create({
  name: "schotyEscapeLeaves",
  addProseMirrorPlugins: () => [new Plugin({
    key: new PluginKey("schotyEscapeLeaves"),
    props: { handleDOMEvents: { keydown: (_view, event) => event.key === "Escape" && !event.isComposing && !popupOpen() } },
  })],
});
