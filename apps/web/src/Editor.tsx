import "katex/dist/katex.min.css";
import { HeadingOutline, caretUnderBlock, createSchotyEditor, escapeLeaves, insertCodeBlock, isSafeHref, linkHref, textColorName, TEXT_COLORS, toEditorContent, type DocumentLimit, type ImageSource, type OwnsAttachment, type ResolveIssueKey, type RichTextDoc as EditorDoc } from "@schoty/editor";
import { CodeBlockChrome } from "@schoty/editor/code-block";
import type { RichTextDoc } from "@schoty/sdk";
import type { JSONContent, Editor as Tiptap } from "@tiptap/core";
import { BubbleMenu } from "@tiptap/extension-bubble-menu";
import { Placeholder } from "@tiptap/extensions";
import { Fragment, useEffect, useId, useLayoutEffect, useReducer, useRef, useState, type ComponentProps, type ReactNode, type SyntheticEvent } from "react";
import { createPortal } from "react-dom";
import "./css/code.css";
import "./css/editor.css";
import "./css/insert-row.css";
import { announce } from "./announce.tsx";
import { Dialog, DialogActions } from "./Dialog.tsx";
import { EmojiPicker } from "./EmojiPicker.tsx";
import { AttachIcon, EmojiIcon, FormatLinkIcon, MentionIcon, MoreIcon, TableIcon } from "./icons/insert-row.tsx";
import { Menu, useMenuButton } from "./IssueMenu.tsx";
import { chord, enterKeys, shortcutKey } from "./keyboard.ts";
import { TextAreaField } from "./forms.tsx";
import { besideLine } from "./mentionPlace.ts";
import { onResize, pageWidth, visibleArea } from "./overlay.ts";
import { Picker, type Option } from "./Picker.tsx";
import { Popover } from "./Popover.tsx";
import { RichBoundary } from "./RichView.tsx";
import { href, navigate, plainClick, type Route } from "./route.ts";

/** Why a paste was not applied: the text would be over a limit of the server's (ADR 0125, A05-22). */
const pasteRefusal: Record<DocumentLimit, string> = {
  depth: "Not pasted: it is nested more deeply than Schoty can store (lists or quotes more than about 30 levels inside each other).",
  nodes: "Not pasted: the text would have more than 10,000 parts (paragraphs, list items, table cells and runs of text), more than Schoty can store. Paste less at a time, or attach it as a file.",
  bytes: "Not pasted: the text would be larger than 1 MB, more than Schoty can store. Paste less at a time, or attach it as a file.",
};

/** The people whose name contains what was typed after "@", at most eight. */
const matching = (people: Option[], query: string) => people.filter((person) => person.label.toLowerCase().includes(query.trim().toLowerCase())).slice(0, 8);
type Suggesting = { items: Option[]; command: (person: Option) => void; rect: DOMRect | null };
/** A formula being edited in the app's own dialog (A05-6): its LaTeX now and what applies a new one. */
type Formula = { latex: string; apply: (latex: string) => void };

/** Opens an address in a new tab without telling it where the reader came from. */
const openTab = (address: string) => { window.open(address, "_blank", "noopener,noreferrer"); };

/**
 * Escape in the Formula dialog, and leaving the file chooser without a file, are `cancel` events that React passes up to
 * the dialog an editor may stand in (Edit comment), which would close too: they end at the editor's root. Spread, as
 * React's types know `onCancel` on a <dialog> only.
 */
const ownCancel = { onCancel: (event: SyntheticEvent) => { event.stopPropagation(); } };

/**
 * Mounts the shared Tiptap schema (ADR 0085). Content is built from JSON nodes; no HTML is rendered.
 * Selecting text shows a format menu; `insert` adds the row of insert buttons under the text, with Attach when `onAttach`
 * is given (see InsertRow). Typing "@" suggests `people` at the caret (ADR 0109); `imageSource` says where images load
 * from (ADR 0108) and `resolveIssueKey` turns typed issue keys into references (ADR 0109). `ownsAttachment` names the
 * edited issue's own images, the only attachment images pasted text keeps; without it (the New issue dialog) none is kept (A05-14).
 * While `busy` the text cannot be typed in, as what is typed then would be lost, but the rest stays in place.
 * Each new `revision` replaces the text with `doc` in place, keeping focus and the caret where they were (A17-1).
 * A text the editor fails on shows as plain words (`RichBoundary`), so the page around it stays.
 */
export default function DescriptionEditor(props: ComponentProps<typeof TextEditor>) {
  return <RichBoundary doc={props.doc}><TextEditor {...props} /></RichBoundary>;
}

function TextEditor({ doc, revision = 0, onChange, onBlur, editable = true, busy = false, label = "Description", autoFocus = false, placeholder, insert = false, people = [], onAttach,
  imageSource, ownsAttachment, resolveIssueKey, issueRoute, submit }: {
  /**
   * What Ctrl/⌘ Enter does where the editor stands ("creates the issue"), said under the text with what Enter does (Jakob's
   * law); without it the text saves by itself. A comment box, where Enter sends (Activity.tsx), is known by its place.
   */
  submit?: string | undefined;
  doc: RichTextDoc; revision?: number; onChange: (doc: RichTextDoc) => void; onBlur?: () => void; editable?: boolean; busy?: boolean; label?: string; autoFocus?: boolean;
  placeholder?: string | undefined; insert?: boolean; people?: Option[]; onAttach?: ((files: File[]) => Promise<AttachedLink[]>) | undefined;
  imageSource?: ImageSource | undefined; ownsAttachment?: OwnsAttachment | undefined; resolveIssueKey?: ResolveIssueKey | undefined;
  /** Where an issue reference in the text leads; without it a reference is not a link (the New issue dialog). */
  issueRoute?: ((key: string) => Route) | undefined;
}) {
  const element = useRef<HTMLDivElement>(null);
  const keysId = useId();
  // Where it stands decides what Enter does: in the comment box and a reply Enter sends, in Edit comment Enter saves (both
  // Activity.tsx's `enterSends`, Shift Enter breaks the line); elsewhere Enter breaks the line.
  const [box, setBox] = useState<"comment" | "edit">();
  useLayoutEffect(() => {
    const at = element.current;
    setBox(at?.closest("form.composer") ? "comment" : at?.closest(".edit-comment") ? "edit" : undefined);
  }, []);
  const keys = box ? enterKeys({ submit: box === "comment" ? "sends" : "saves", enterSends: true }) : enterKeys({ submit });
  // Tiptap places the menu next to the text while a selection is shown and detaches it otherwise.
  const [menuElement] = useState(() => Object.assign(document.createElement("div"), { className: "format-menu" }));
  const change = useRef(onChange);
  const blur = useRef(onBlur);
  const owns = useRef(ownsAttachment);
  const toIssue = useRef(issueRoute);
  useEffect(() => { change.current = onChange; blur.current = onBlur; owns.current = ownsAttachment; toIssue.current = issueRoute; }, [onChange, onBlur, ownsAttachment, issueRoute]);
  const [formula, setFormula] = useState<Formula>();
  const [editor, setEditor] = useState<Tiptap>();
  const [, render] = useReducer((n: number) => n + 1, 0);
  // Counts the presses of Ctrl/⌘+K over selected text: the format menu shows its link field for each (P03-023).
  const [linking, link] = useReducer((n: number) => n + 1, 0);
  // The "@" suggestion (ADR 0109): the people known now, the open list and its active row, and its keys.
  const known = useRef(people);
  useEffect(() => { known.current = people; }, [people]);
  const [suggesting, setSuggesting] = useState<Suggesting>();
  const [active, setActive] = useState(0);
  const suggestKey = useRef<(event: KeyboardEvent) => boolean>(() => false);
  const suggestOpen = useRef(false);
  // The "/" menu (Laws of UX: Hick, choice overload, paradox of the active user): its keys, its open state, and the place it
  // was closed at by Escape, so it stays closed there until the line changes.
  const slashKey = useRef<(event: KeyboardEvent) => boolean>(() => false);
  const slashOpen = useRef(false);
  // A layout effect: the text and, through `setEditor`, its insert row are in the page before its first paint, so what
  // stands under the editor does not move down a frame later (R03-1).
  useLayoutEffect(() => {
    if (!element.current) return;
    menuElement.setAttribute("role", "toolbar");
    menuElement.setAttribute("aria-label", "Formatting");
    const escape = (event: KeyboardEvent) => { if (event.key === "Escape") { event.preventDefault(); e.commands.focus(); } };
    menuElement.addEventListener("keydown", escape);
    const show = (props: { items: Option[]; command: (person: Option) => void; clientRect?: (() => DOMRect | null) | null }) => {
      suggestOpen.current = true;
      setSuggesting({ items: props.items, command: props.command, rect: props.clientRect?.() ?? null });
      setActive(0);
    };
    const e = createSchotyEditor({
      element: element.current, doc: doc as unknown as EditorDoc, editable, resolveIssueKey,
      // Without a source no image is fetched: each shows as a placeholder (an https one as a link, ADR 0108).
      imageSource: imageSource ?? (() => undefined),
      ownsAttachment: (id) => owns.current?.(id) ?? false,
      onPasteRefused: (limit) => { announce(pasteRefusal[limit], { failure: true }); },
      mentionSuggestion: {
        items: ({ query }) => matching(known.current, query),
        render: () => ({ onStart: show, onUpdate: show, onExit: () => { suggestOpen.current = false; setSuggesting(undefined); }, onKeyDown: ({ event }) => suggestKey.current(event) }),
      },
      onChange: (next) => { change.current(next as unknown as RichTextDoc); },
      extensions: [
        CodeBlockChrome,
        HeadingOutline,
        // Escape closes the "@" list or the format menu first; with neither open it is the dialog's or the view's (A04-3, A05-2).
        escapeLeaves(() => {
          if (suggestOpen.current || slashOpen.current) return true;
          if (!menuElement.isConnected) return false;
          e.view.dispatch(e.state.tr.setMeta("bubbleMenu", "hide"));
          return true;
        }),
        BubbleMenu.configure({
          element: menuElement, shouldShow: ({ editor: ed, view, from, to }) => ed.isEditable && from !== to && !ed.isActive("codeBlock") && (view.hasFocus() || menuElement.contains(document.activeElement)),
          // Inside the text's own width, so it never covers the sidebar or the properties column.
          // Kept inside the editor and its insert row: with no room above the first line it opens below, never over the title.
          options: { placement: "top-start", shift: { padding: 0, boundary: element.current },
            flip: { boundary: element.current.parentElement ?? element.current, fallbackPlacements: ["bottom-start"] } },
        }),
        ...(placeholder ? [Placeholder.configure({ placeholder })] : []),
      ],
    });
    e.view.dom.setAttribute("aria-label", label);
    e.view.dom.setAttribute("role", "textbox");
    e.view.dom.setAttribute("aria-multiline", "true");
    // A dialog that opens with this editor focuses it, not its Close button (Dialog's data-autofocus).
    if (autoFocus) e.view.dom.setAttribute("data-autofocus", "");
    // A text field matches :focus-visible on a click too; the borderless description marks focus that came from the
    // keyboard only, so a click does not draw a ring around the text (A15-7).
    let pointer = false;
    const press = () => { pointer = true; };
    const focus = () => { if (!pointer) e.view.dom.setAttribute("data-keyboard-focus", ""); pointer = false; };
    const leave = () => { e.view.dom.removeAttribute("data-keyboard-focus"); pointer = false; };
    e.view.dom.addEventListener("pointerdown", press);
    e.view.dom.addEventListener("focus", focus);
    e.view.dom.addEventListener("blur", leave);
    e.on("transaction", render);
    e.on("blur", ({ event }) => {
      if (menuElement.contains(event.relatedTarget as Node | null)) return;
      // Tiptap skips the hide on the first blur after a click in the menu; leaving the text always hides it.
      e.view.dispatch(e.state.tr.setMeta("bubbleMenu", "hide"));
      blur.current?.();
    });
    // A click on a formula edits its LaTeX in the app's dialog (A05-6). A link opens in a new tab: with a click where the
    // text is read-only, with Ctrl/⌘+click or a middle click where it is edited (a plain click places the caret there). An
    // issue reference opens its issue (A05-3).
    const edit = (event: MouseEvent) => {
      const target = event.target as Element;
      const reference = target.closest<HTMLElement>("[data-issue-ref]");
      const issueKey = reference?.querySelector(".issue-ref-key")?.textContent;
      const route = issueKey ? toIssue.current?.(issueKey) : undefined;
      if (route) {
        event.preventDefault();
        if (event.type === "click" && plainClick(event)) navigate(route);
        else openTab(href(route));
        return;
      }
      const link = target.closest<HTMLAnchorElement>("a[href]");
      if (link && e.view.dom.contains(link)) {
        const opens = !e.isEditable || event.type === "auxclick" || event.ctrlKey || event.metaKey;
        if (event.type === "auxclick" && event.button !== 1) return;
        if (!opens) return;
        event.preventDefault();
        const address = link.getAttribute("href");
        if (isSafeHref(address)) openTab(address);
        return;
      }
      if (event.type !== "click") return;
      const math = target.closest<HTMLElement>('[data-type="inline-math"], [data-type="block-math"]');
      if (!math || !e.isEditable) return;
      const pos = e.view.posAtDOM(math, 0);
      const inline = math.dataset.type === "inline-math";
      setFormula({ latex: math.dataset.latex ?? "", apply: (latex) => {
        if (inline) e.chain().focus().updateInlineMath({ latex, pos }).run();
        else e.chain().focus().updateBlockMath({ latex, pos }).run();
      } });
    };
    // Ctrl/⌘+K links the selected text, as in other editors; with nothing selected it stays the page's (Commands).
    const linkKey = (event: KeyboardEvent) => {
      if (!(event.ctrlKey || event.metaKey) || event.altKey || event.shiftKey || shortcutKey(event) !== "k") return;
      if (!e.isEditable || e.state.selection.empty || e.isActive("codeBlock")) return;
      event.preventDefault();
      // Escape may have hidden the menu, and a selection just made shows it a moment later: it shows now.
      e.view.dispatch(e.state.tr.setMeta("bubbleMenu", "show"));
      link();
    };
    // Alt+F10 goes to the format menu, as in other editors: Tab may first stop at a checkbox or a code block's language (P13-004).
    const menuKey = (event: KeyboardEvent) => {
      if (event.key !== "F10" || !event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
      if (!e.isEditable || e.state.selection.empty || e.isActive("codeBlock")) return;
      event.preventDefault();
      e.view.dispatch(e.state.tr.setMeta("bubbleMenu", "show"));
      requestAnimationFrame(() => { menuElement.querySelector<HTMLElement>('button[tabindex="0"], input')?.focus({ preventScroll: true }); });
    };
    e.view.dom.addEventListener("keydown", menuKey);
    // Before the editor's own keys (capture, on its element): while the "/" menu is open, arrows, Enter, Tab and Escape are its.
    const slashKeys = (event: KeyboardEvent) => { if (slashKey.current(event)) { event.preventDefault(); event.stopImmediatePropagation(); } };
    e.view.dom.addEventListener("keydown", slashKeys, true);
    menuElement.addEventListener("keydown", toolbarKeys);
    e.view.dom.addEventListener("keydown", linkKey);
    e.view.dom.addEventListener("click", edit);
    e.view.dom.addEventListener("auxclick", edit);
    // Turning or unfolding the phone moves the text: the line being typed stays in view (P15-011).
    const resized = onResize(() => { if (e.view.hasFocus()) e.commands.scrollIntoView(); });
    setEditor(e);
    return () => {
      resized();
      e.view.dom.removeEventListener("keydown", linkKey);
      e.view.dom.removeEventListener("keydown", menuKey);
      e.view.dom.removeEventListener("keydown", slashKeys, true);
      menuElement.removeEventListener("keydown", toolbarKeys);
      e.view.dom.removeEventListener("click", edit);
      e.view.dom.removeEventListener("auxclick", edit);
      e.view.dom.removeEventListener("pointerdown", press);
      e.view.dom.removeEventListener("focus", focus);
      e.view.dom.removeEventListener("blur", leave);
      menuElement.removeEventListener("keydown", escape);
      e.destroy();
      menuElement.remove();
    };
    // The editor owns its state after mount; a new document remounts it through the parent's key.
  }, []); // eslint-disable-line react-hooks/exhaustive-deps
  // After the layout effects of the commit that made the editor: a Dialog around it opens and focuses it in one of those,
  // which would put the caret back at the start.
  useEffect(() => { if (autoFocus && editor && !editor.isDestroyed) editor.commands.focus("end"); }, [editor]); // eslint-disable-line react-hooks/exhaustive-deps
  // The project can be archived, or access change, while the text is open; and a busy form takes no typing. Focus and caret stay.
  const writable = editable && !busy;
  // The keys said under an editable text describe it (Jakob's law).
  useEffect(() => {
    if (!editor) return;
    if (editable) editor.view.dom.setAttribute("aria-describedby", keysId); else editor.view.dom.removeAttribute("aria-describedby");
  }, [editor, editable, keysId]);
  const held = useRef(false);
  useEffect(() => {
    if (!editor) return;
    if (writable) editor.view.dom.removeAttribute("aria-readonly"); else editor.view.dom.setAttribute("aria-readonly", "true");
    if (editor.isEditable === writable) return;
    if (!writable) held.current = editor.view.hasFocus();
    editor.setEditable(writable, false);
    for (const box of editor.view.dom.querySelectorAll<HTMLInputElement>('li[data-checked] > label input[type="checkbox"]')) box.disabled = !writable;
    if (writable && held.current && (!document.activeElement || document.activeElement === document.body)) editor.view.focus();
  }, [editor, writable]);
  // Someone else's newer text replaces the shown one in place: the editor keeps focus and the caret, so typing goes on
  // landing in it (A17-1). Not an edit: no change event and no undo step.
  const shown = useRef(revision);
  useEffect(() => {
    if (!editor || shown.current === revision) return;
    shown.current = revision;
    const { from, to } = editor.state.selection;
    editor.chain().command(({ tr }) => { tr.setMeta("addToHistory", false); return true; })
      .setContent(toEditorContent(doc), { emitUpdate: false }).run();
    const end = editor.state.doc.content.size;
    editor.commands.setTextSelection({ from: Math.min(from, end), to: Math.min(to, end) });
  }, [editor, revision, doc]);
  const listId = useId();
  const slashId = useId();
  // Where Escape closed the menu ("from:query"): it stays closed there until what follows the "/" changes.
  const [slashClosed, setSlashClosed] = useState<string>();
  // The row the arrows are on, for the query it was moved on; a new query starts at the first match.
  const [slashPick, setSlashPick] = useState({ query: "", index: 0 });
  const typed = editor && !suggesting ? slashAt(editor) : undefined;
  const slash = typed && `${String(typed.from)}:${typed.query}` !== slashClosed ? typed : undefined;
  const slashItems = slash ? blocksFor(slash.query) : [];
  const slashActive = slash && slashPick.query === slash.query ? slashPick.index : 0;
  const slashCurrent = slashItems[Math.min(slashActive, slashItems.length - 1)];
  const slashActiveId = slashCurrent ? `${slashId}-${String(slashItems.indexOf(slashCurrent))}` : undefined;
  useEffect(() => { slashOpen.current = slash !== undefined; });
  const runBlock = (block: Block) => {
    if (!editor || !slash) return;
    block.run(editor.chain().focus().deleteRange({ from: slash.from, to: slash.to })).run();
  };
  useEffect(() => {
    slashKey.current = (event) => {
      if (!slash || event.isComposing) return false;
      const count = slashItems.length;
      if (event.key === "Escape") { setSlashClosed(`${String(slash.from)}:${slash.query}`); return true; }
      if (count === 0) return false;
      if (event.key === "ArrowDown") setSlashPick({ query: slash.query, index: (slashActive + 1) % count });
      else if (event.key === "ArrowUp") setSlashPick({ query: slash.query, index: (slashActive - 1 + count) % count });
      else if ((event.key === "Enter" || event.key === "Tab") && slashCurrent && !event.shiftKey) runBlock(slashCurrent);
      else return false;
      return true;
    };
  });
  const current = suggesting?.items[Math.min(active, suggesting.items.length - 1)];
  useEffect(() => {
    suggestKey.current = (event) => {
      if (!suggesting?.items.length) return false;
      const count = suggesting.items.length;
      if (event.key === "ArrowDown") setActive((active + 1) % count);
      else if (event.key === "ArrowUp") setActive((active - 1 + count) % count);
      else if ((event.key === "Enter" || event.key === "Tab") && current) suggesting.command(current);
      else return false;
      return true;
    };
  });
  // While people are listed, the text names the list and its active row; Enter picks (the comment box does not send).
  useEffect(() => {
    const dom = editor?.view.dom;
    if (!dom) return;
    if (suggesting?.items.length && current) {
      dom.setAttribute("aria-controls", listId);
      dom.setAttribute("aria-activedescendant", `${listId}-${current.id}`);
      dom.setAttribute("data-suggesting", "");
    } else if (slashActiveId) {
      // The comment box's Enter picks the block instead of sending (data-suggesting).
      dom.setAttribute("aria-controls", slashId);
      dom.setAttribute("aria-activedescendant", slashActiveId);
      dom.setAttribute("data-suggesting", "");
    } else for (const name of ["aria-controls", "aria-activedescendant", "data-suggesting"]) dom.removeAttribute(name);
  }, [editor, suggesting, current, listId, slashActiveId, slashId]);
  return <div className="rich-editor" {...ownCancel}>
    <div ref={element} className="editor" />
    {editor && createPortal(<FormatMenu editor={editor} menu={menuElement} linking={linking} />, menuElement)}
    {suggesting && <MentionSuggestions id={listId} suggesting={suggesting} current={current} />}
    {slash && editor && <SlashMenu id={slashId} rect={editor.view.coordsAtPos(slash.to)} items={slashItems} current={slashCurrent} onPick={runBlock} />}
    {insert && editable && editor && <InsertRow editor={editor} people={people} onAttach={onAttach} onFormula={setFormula} />}
    {editable && <p id={keysId} className="hint keys-hint editor-keys">{keys}</p>}
    {/* On the page's body: its form may not stand inside the comment box's or the New issue form. */}
    {formula && editor && createPortal(<FormulaDialog formula={formula} returnFocus={() => editor.view.dom} onClose={() => { setFormula(undefined); }} />, document.body)}
  </div>;
}

/**
 * The people matching what follows "@", under the caret in the top layer (above a dialog). Arrow keys move, Enter, Tab
 * or a click inserts the mention, Escape closes it; the text keeps focus throughout.
 */
function MentionSuggestions({ id, suggesting, current }: { id: string; suggesting: Suggesting; current: Option | undefined }) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const popover = ref.current;
    if (!popover) return;
    if (!popover.matches(":popover-open")) popover.showPopover();
    const rect = suggesting.rect;
    if (!rect) return;
    popover.style.inset = "auto";
    popover.style.left = `${String(Math.max(8, Math.min(rect.left, pageWidth() - popover.offsetWidth - 8)))}px`;
    // Beside the line being typed, never over it: a list taller than the room there scrolls.
    const list = popover.querySelector("ul");
    if (list) list.style.maxHeight = "";
    const { under, room } = besideLine(rect, popover.offsetHeight, visibleArea());
    if (list && popover.offsetHeight > room) list.style.maxHeight = `${String(Math.max(0, room - (popover.offsetHeight - list.offsetHeight)))}px`;
    popover.style.top = `${String(under ? rect.bottom + 4 : rect.top - 4 - popover.offsetHeight)}px`;
  }, [suggesting]);
  // The row the arrow keys are on stays in view (after the list has its place and height).
  useEffect(() => { if (current) document.getElementById(`${id}-${current.id}`)?.scrollIntoView({ block: "nearest" }); }, [id, current, suggesting]);
  return <div ref={ref} popover="manual" className="popover mention-suggest">
    {suggesting.items.length === 0 ? <p className="muted">No matching people</p>
      : <ul id={id} role="listbox" aria-label="Mention" className="picker-options">
        {suggesting.items.map((person) => <li key={person.id} id={`${id}-${person.id}`} role="option" aria-selected={person === current}
          className={person === current ? "active" : undefined} onMouseDown={(event) => { event.preventDefault(); }}
          onClick={() => { suggesting.command(person); }}>{person.label}</li>)}
      </ul>}
  </div>;
}

/** A block the "/" menu inserts: its name, its group, and the change it makes to the line the "/" was typed on. */
type Block = { label: string; group: "Text" | "Lists" | "Insert"; words?: string; run: (chain: Chain) => Chain };
const BLOCKS: Block[] = [
  { label: "Heading 1", group: "Text", words: "title h1", run: (c) => c.setHeading({ level: 1 }) },
  { label: "Heading 2", group: "Text", words: "subtitle h2", run: (c) => c.setHeading({ level: 2 }) },
  { label: "Heading 3", group: "Text", words: "h3", run: (c) => c.setHeading({ level: 3 }) },
  { label: "Quote", group: "Text", words: "blockquote citation", run: (c) => c.setBlockquote() },
  { label: "Bulleted list", group: "Lists", words: "bullet unordered ul", run: (c) => c.toggleBulletList() },
  { label: "Numbered list", group: "Lists", words: "ordered ol", run: (c) => c.toggleOrderedList() },
  { label: "Checklist", group: "Lists", words: "todo task checkbox", run: (c) => c.toggleTaskList() },
  { label: "Code block", group: "Insert", words: "pre snippet", run: (c) => c.setCodeBlock() },
  { label: "Table", group: "Insert", words: "grid", run: (c) => c.insertTable({ rows: 3, cols: 3, withHeaderRow: true }) },
  { label: "Divider", group: "Insert", words: "rule line hr separator", run: (c) => c.setHorizontalRule() },
];

/** The blocks whose name or other words contain what follows the "/" (Postel: any case, any of its words). */
const blocksFor = (query: string): Block[] => {
  const wanted = query.trim().toLowerCase();
  return wanted ? BLOCKS.filter((block) => `${block.label} ${block.words ?? ""}`.toLowerCase().split(/\s+/u).some((word) => word.startsWith(wanted)) || block.label.toLowerCase().includes(wanted)) : BLOCKS;
};

/**
 * A "/" typed at the start of an empty line (or one holding only "/word"): where it stands and what follows it. Not in a code
 * block, and not with text selected; `to` is the caret.
 */
function slashAt(editor: Tiptap): { from: number; to: number; query: string } | undefined {
  const { selection } = editor.state;
  if (!editor.isEditable || !selection.empty || editor.isActive("codeBlock")) return undefined;
  const { $from } = selection;
  if (!$from.parent.isTextblock) return undefined;
  const before = $from.parent.textBetween(0, $from.parentOffset, "\n", "\ufffc");
  const match = /^\/([a-z0-9 ]{0,24})$/iu.exec(before);
  if (!match || $from.parentOffset !== $from.parent.content.size) return undefined;
  return { from: $from.pos - before.length, to: $from.pos, query: match[1] ?? "" };
}

/**
 * The blocks "/" offers, under the caret in the top layer, in three labelled groups (chunking); typing filters them, arrows
 * move, Enter or Tab inserts, Escape closes; the text keeps focus throughout (as the "@" list).
 */
function SlashMenu({ id, rect, items, current, onPick }: { id: string; rect: { left: number; top: number; bottom: number }; items: Block[]; current: Block | undefined; onPick: (block: Block) => void }) {
  const ref = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const popover = ref.current;
    if (!popover) return;
    if (!popover.matches(":popover-open")) popover.showPopover();
    popover.style.inset = "auto";
    popover.style.left = `${String(Math.max(8, Math.min(rect.left, pageWidth() - popover.offsetWidth - 8)))}px`;
    const { under } = besideLine(rect, popover.offsetHeight, visibleArea());
    popover.style.top = `${String(under ? rect.bottom + 4 : rect.top - 4 - popover.offsetHeight)}px`;
  });
  useEffect(() => { if (current) document.getElementById(`${id}-${String(items.indexOf(current))}`)?.scrollIntoView({ block: "nearest" }); }, [id, current, items]);
  const groups = (["Text", "Lists", "Insert"] as const).map((group) => ({ group, blocks: items.filter((block) => block.group === group) })).filter((entry) => entry.blocks.length > 0);
  return <div ref={ref} popover="manual" className="popover mention-suggest slash-menu">
    {items.length === 0 ? <p className="muted">No block matches. Keep typing, or press Escape.</p>
      : <div id={id} role="listbox" aria-label="Insert a block" className="picker-options">
        {groups.map(({ group, blocks }) => <div key={group} role="group" aria-label={group}>
          <div className="slash-group" aria-hidden="true">{group}</div>
          {blocks.map((block) => <div key={block.label} id={`${id}-${String(items.indexOf(block))}`} role="option" aria-selected={block === current}
            className={block === current ? "slash-option active" : "slash-option"} onMouseDown={(event) => { event.preventDefault(); }}
            onClick={() => { onPick(block); }}>{block.label}</div>)}
        </div>)}
      </div>}
    <p className="slash-hint muted" aria-hidden="true">Type to filter · Enter to insert · Esc to close</p>
  </div>;
}

/** The formula's LaTeX in the app's own dialog (A05-6), in place of the browser's prompt. */
function FormulaDialog({ formula, returnFocus, onClose }: { formula: Formula; returnFocus: () => Element; onClose: () => void }) {
  const [latex, setLatex] = useState(formula.latex);
  return <Dialog title="Formula" returnFocus={returnFocus} onClose={onClose}>
    <form onSubmit={(event) => {
      event.preventDefault();
      event.stopPropagation();
      const value = latex.trim();
      onClose();
      if (value) formula.apply(value);
    }}>
      <TextAreaField label="LaTeX" submit="applies the formula" rows={3} value={latex} data-autofocus spellCheck={false} onChange={(event) => { setLatex(event.target.value); }} />
      <DialogActions><button type="submit" disabled={!latex.trim()}>Apply</button></DialogActions>
    </form>
  </Dialog>;
}

/** The buttons of a toolbar that can be pressed now, in order. */
const toolbarButtons = (bar: Element) => [...bar.querySelectorAll<HTMLElement>(":scope > button")].filter((item) => !item.matches(":disabled"));
/** Makes the toolbar one Tab stop: its last used button, else the first (P16-017). Run after each render, as buttons come and go. */
function oneStop(bar: Element | null | undefined) {
  if (!bar) return;
  const buttons = toolbarButtons(bar);
  const stop = buttons.find((item) => item === document.activeElement) ?? buttons.find((item) => item.tabIndex === 0) ?? buttons[0];
  for (const item of buttons) item.tabIndex = item === stop ? 0 : -1;
}
/** Left and right arrows, Home and End move through a toolbar (WAI-ARIA toolbar); keys inside its popovers are not its own. */
function toolbarKeys(event: { key: string; target: EventTarget | null; currentTarget: EventTarget | null; preventDefault: () => void }) {
  const bar = event.currentTarget as Element;
  const buttons = toolbarButtons(bar);
  const at = buttons.indexOf(event.target as HTMLElement);
  const next = at < 0 ? undefined : { ArrowRight: at + 1, ArrowLeft: at - 1, Home: 0, End: buttons.length - 1 }[event.key];
  if (next === undefined) return;
  event.preventDefault();
  buttons[(next + buttons.length) % buttons.length]?.focus();
  oneStop(bar);
}

type Mode = "format" | "link" | "color" | "more";

/**
 * A format button; mousedown is cancelled so the text selection survives the click. `keys` is its keyboard shortcut, shown in
 * its tooltip as this device writes it (Laws of UX: paradox of the active user, guidance where it is used).
 */
function Button({ name, active, onPress, keys, children }: { name: string; active?: boolean; onPress: () => void; keys?: string; children: ReactNode }) {
  // A glyph that is not part of its name ("H1" for Heading 1) is drawn by CSS, so it is not read as the label.
  if (typeof children === "string") children = <span className="glyph" data-glyph={children} />;
  return <button type="button" className="format-button" aria-label={name} data-tooltip={name} {...(keys && { "data-tooltip-keys": chord(keys), "aria-keyshortcuts": keys.replaceAll("Ctrl", "Control").replaceAll(" ", "+") })}
    {...(active !== undefined && { "aria-pressed": active })} onMouseDown={(event) => { event.preventDefault(); }} onClick={onPress}>{children}</button>;
}

/** A text colour by the name people know it by ("Red"), not its stored hex (R03b-4); a colour without a name keeps the hex. */
const colorLabel = (color: string) => { const name = textColorName(color); return name ? name.charAt(0).toUpperCase() + name.slice(1) : color; };

/**
 * The toolbar (Laws of UX: Hick, Pareto, serial position, chunking): the formats used most come first, in small groups (marks
 * and link; lists; headings; quote and code block), and the rare ones (underline, highlight, colour, sub- and superscript,
 * alignment, a third heading level, math) wait behind "More formats" at the end, which swaps the row for them and back.
 */
function FormatMenu({ editor, menu, linking }: { editor: Tiptap; menu: HTMLElement; linking: number }) {
  const [mode, setMode] = useState<Mode>("format");
  const [href, setHref] = useState("");
  const [refused, setRefused] = useState(false);
  const errorId = useId();
  const editLink = () => { setHref(String(editor.getAttributes("link")["href"] ?? "")); setRefused(false); setMode("link"); };
  const [linked, setLinked] = useState(linking);
  if (linked !== linking) { setLinked(linking); editLink(); }
  useEffect(() => { oneStop(menu); });
  // The menu is one element for the editor's life, shown and hidden by Tiptap, so a mode left open would meet the next
  // selection (R03b-3): it goes back to the formats on Escape, on a new selection, and when the text loses focus to
  // anything but the menu. Opening a mode changes no selection (Text color cancels its mousedown, the link field and
  // Ctrl/⌘+K keep it), so the modes still open.
  useEffect(() => {
    const reset = () => { setMode("format"); setRefused(false); };
    const escape = (event: KeyboardEvent) => { if (event.key === "Escape") reset(); };
    const left = ({ event }: { event: FocusEvent }) => { if (!menu.contains(event.relatedTarget as Node | null)) reset(); };
    editor.on("selectionUpdate", reset);
    editor.on("blur", left);
    menu.addEventListener("keydown", escape);
    return () => { editor.off("selectionUpdate", reset); editor.off("blur", left); menu.removeEventListener("keydown", escape); };
  }, [editor, menu]);
  // The menu is placed when the selection changes, not when it changes its own size: the link field and the line saying
  // why a link was refused are placed anew, so they do not cover the selected text (R03b-7).
  useLayoutEffect(() => { if (!editor.isDestroyed) editor.view.dispatch(editor.state.tr.setMeta("bubbleMenu", "updatePosition")); }, [editor, mode, refused]);
  // While the link field has focus the browser draws no selection in the text, so the words being linked are painted
  // (R03b-7) with the CSS Custom Highlight API: no decoration, no change to the document. Browsers without it show none.
  useEffect(() => {
    if (mode !== "link" || editor.isDestroyed || !("highlights" in CSS)) return;
    const { from, to } = editor.state.selection;
    const start = editor.view.domAtPos(from), end = editor.view.domAtPos(to);
    const range = document.createRange();
    range.setStart(start.node, start.offset);
    range.setEnd(end.node, end.offset);
    CSS.highlights.set("link-target", new Highlight(range));
    return () => { CSS.highlights.delete("link-target"); };
  }, [editor, mode]);
  const run = (command: (c: ReturnType<Tiptap["chain"]>) => ReturnType<Tiptap["chain"]>) => { command(editor.chain().focus()).run(); };
  const math = (block: boolean) => {
    const { from, to } = editor.state.selection;
    const latex = editor.state.doc.textBetween(from, to, " ");
    run((c) => block ? c.deleteSelection().insertBlockMath({ latex }).command(caretUnderBlock) : c.deleteSelection().insertInlineMath({ latex }));
  };
  // An address without a scheme gets https://; a scheme links may not have is refused with a reason (A05-4).
  if (mode === "link") return <form className="format-link" onSubmit={(event) => {
    event.preventDefault();
    // The comment box and the New issue dialog are forms around this one: applying a link must not send them.
    event.stopPropagation();
    const address = href.trim() ? linkHref(href) : "";
    if (address === undefined) { setRefused(true); return; }
    run((c) => address ? c.extendMarkRange("link").setLink({ href: address }) : c.extendMarkRange("link").unsetLink());
    setMode("format");
  }}>
    <input aria-label="Link address" placeholder="https://" value={href} autoFocus aria-invalid={refused} aria-describedby={refused ? errorId : undefined}
      onChange={(event) => { setHref(event.target.value); setRefused(false); }} />
    <button type="button" className="secondary" onClick={() => { setMode("format"); setRefused(false); editor.commands.focus(); }}>Cancel</button>
    <button type="submit">Apply</button>
    {refused && <p id={errorId} className="format-link-error" role="alert">Links can be https, http or mailto addresses.</p>}
  </form>;
  if (mode === "color") return <>
    {TEXT_COLORS.map((color) => <Button key={color} name={`Text color: ${colorLabel(color)}`} active={editor.isActive("textStyle", { color })}
      onPress={() => { run((c) => c.setColor(color)); setMode("format"); }}><span className="swatch" style={{ background: `var(--text-${textColorName(color) ?? "grey"})` }} /></Button>)}
    <Button name="Default color" onPress={() => { run((c) => c.unsetColor()); setMode("format"); }}><span className="swatch swatch-default" /></Button>
  </>;
  const sep = <span className="format-divider" aria-hidden="true" />;
  // Swapping the row from the keyboard keeps focus in it: the button pressed is gone, so its first button takes the focus.
  const swap = (next: Mode) => {
    const inside = menu.contains(document.activeElement);
    setMode(next);
    if (inside) requestAnimationFrame(() => { menu.querySelector<HTMLElement>("button")?.focus(); });
  };
  const heading = (level: 1 | 2 | 3) => <Button key={level} name={`Heading ${String(level)}`} active={editor.isActive("heading", { level })} keys={`Ctrl Alt ${String(level)}`}
    onPress={() => { run((c) => c.toggleHeading({ level })); }}>{`H${"₁₂₃"[level - 1] ?? ""}`}</Button>;
  if (mode === "more") return <>
    <Button name="Back to the main formats" onPress={() => { swap("format"); }}><span aria-hidden="true">‹</span></Button>
    {sep}
    <Button name="Underline" active={editor.isActive("underline")} keys="Ctrl U" onPress={() => { run((c) => c.toggleUnderline()); }}><u>U</u></Button>
    <Button name="Highlight" active={editor.isActive("highlight")} keys="Ctrl Shift H" onPress={() => { run((c) => c.toggleHighlight()); }}><mark>H</mark></Button>
    <Button name="Text color" active={editor.isActive("textStyle")} onPress={() => { swap("color"); }}><span className="text-color">A</span></Button>
    <Button name="Subscript" active={editor.isActive("subscript")} keys="Ctrl ," onPress={() => { run((c) => c.toggleSubscript()); }}>x₂</Button>
    <Button name="Superscript" active={editor.isActive("superscript")} keys="Ctrl ." onPress={() => { run((c) => c.toggleSuperscript()); }}>x²</Button>
    {sep}
    {heading(3)}
    {(["left", "center", "right"] as const).map((side) => <Button key={side} name={`Align ${side}`} active={editor.isActive({ textAlign: side })}
      onPress={() => { run((c) => c.setTextAlign(side)); }}><span className={`align-glyph align-${side}`} /></Button>)}
    {sep}
    <Button name="Math" onPress={() => { math(false); }}>∑</Button>
    <Button name="Math block" onPress={() => { math(true); }}>∑∑</Button>
  </>;
  return <>
    <Button name="Bold" active={editor.isActive("bold")} keys="Ctrl B" onPress={() => { run((c) => c.toggleBold()); }}><b>B</b></Button>
    <Button name="Italic" active={editor.isActive("italic")} keys="Ctrl I" onPress={() => { run((c) => c.toggleItalic()); }}><i>I</i></Button>
    <Button name="Strikethrough" active={editor.isActive("strike")} keys="Ctrl Shift S" onPress={() => { run((c) => c.toggleStrike()); }}><s>S</s></Button>
    <Button name="Code" active={editor.isActive("code")} keys="Ctrl E" onPress={() => { run((c) => c.toggleCode()); }}><code>{"<>"}</code></Button>
    <Button name="Link" active={editor.isActive("link")} keys="Ctrl K" onPress={editLink}><FormatLinkIcon /></Button>
    {sep}
    <Button name="Bulleted list" active={editor.isActive("bulletList")} keys="Ctrl Shift 8" onPress={() => { run((c) => c.toggleBulletList()); }}>•</Button>
    <Button name="Numbered list" active={editor.isActive("orderedList")} keys="Ctrl Shift 7" onPress={() => { run((c) => c.toggleOrderedList()); }}>1.</Button>
    <Button name="Checklist" active={editor.isActive("taskList")} keys="Ctrl Shift 9" onPress={() => { run((c) => c.toggleTaskList()); }}>☑</Button>
    {sep}
    {heading(1)}
    {heading(2)}
    {sep}
    <Button name="Quote" active={editor.isActive("blockquote")} keys="Ctrl Shift B" onPress={() => { run((c) => c.toggleBlockquote()); }}>❝</Button>
    <Button name="Code block" active={editor.isActive("codeBlock")} keys="Ctrl Alt C" onPress={() => { run((c) => c.toggleCodeBlock()); }}><code>{"{}"}</code></Button>
    {sep}
    {/* Active when one of the formats behind it is on, so a format in use is never hidden without a sign (Zeigarnik). */}
    <Button name="More formats" active={["underline", "highlight", "textStyle", "subscript", "superscript", "inlineMath"].some((name) => editor.isActive(name)) || editor.isActive("heading", { level: 3 })}
      onPress={() => { swap("more"); }}><span aria-hidden="true">⋯</span></Button>
  </>;
}

/**
 * An uploaded file, inserted where the cursor is: a PNG, JPEG or GIF as an image of the attachment (ADR 0108), anything
 * else as a link to it.
 */
export type AttachedLink = { name: string; href: string; image?: string | undefined };

type Chain = ReturnType<Tiptap["chain"]>;
/** What the Table button offers with the cursor in a table (A05-7); an action the table cannot take now is disabled. */
const tableActions: { label: string; run: (chain: Chain) => Chain; can: (editor: Tiptap) => boolean; deletes?: true }[] = [
  { label: "Add row below", run: (c) => c.addRowAfter(), can: (e) => e.can().addRowAfter() },
  { label: "Add column to the right", run: (c) => c.addColumnAfter(), can: (e) => e.can().addColumnAfter() },
  { label: "Remove row", run: (c) => c.deleteRow(), can: (e) => e.can().deleteRow() },
  { label: "Remove column", run: (c) => c.deleteColumn(), can: (e) => e.can().deleteColumn() },
  { label: "Delete table", run: (c) => c.deleteTable(), can: (e) => e.can().deleteTable(), deletes: true },
];

/** An insert-row icon button; mousedown is cancelled so the cursor stays in the text. */
const insertButton = (name: string, tooltip = name) => ({ type: "button", className: "quiet insert-button", "aria-label": name, "data-tooltip": tooltip,
  onMouseDown: (event: { preventDefault: () => void }) => { event.preventDefault(); } }) as const;

/**
 * The icon row under the text, in this order (ADR 0086): Attach | Table | Mention, Emoji | More. Attach shows only when
 * `onAttach` is given; it resolves to links for the files that uploaded (the caller reports the rest) and those are
 * inserted at the cursor.
 */
function InsertRow({ editor, people, onAttach, onFormula }: {
  editor: Tiptap; people: Option[]; onAttach?: ((files: File[]) => Promise<AttachedLink[]>) | undefined; onFormula: (formula: Formula) => void;
}) {
  const id = useId();
  const mention = useRef<HTMLButtonElement>(null);
  const emoji = useRef<HTMLButtonElement>(null);
  const file = useRef<HTMLInputElement>(null);
  const [uploading, setUploading] = useState(false);
  const more = useMenuButton();
  const table = useMenuButton();
  const inTable = editor.isActive("table");
  const sep = <span className="insert-divider" aria-hidden="true" />;
  const attach = (files: File[]) => {
    if (!onAttach || !files.length) return;
    setUploading(true);
    onAttach(files).then((links) => {
      if (!links.length) return;
      editor.chain().focus().insertContent(links.flatMap((link): JSONContent[] => link.image
        ? [{ type: "image", attrs: { src: `schoty-attachment:${link.image}`, alt: link.name } }]
        : [{ type: "text", text: link.name, marks: [{ type: "link", attrs: { href: link.href } }] }, { type: "text", text: " " }])).command(caretUnderBlock).run();
    }, () => undefined).finally(() => { setUploading(false); });
  };
  const inserts: { label: string; run: () => void }[] = [
    // Below the line being typed, so its text and mentions stay (A17-1).
    { label: "Code block", run: () => { insertCodeBlock(editor); } },
    { label: "Math block", run: () => {
      const { from, to } = editor.state.selection;
      onFormula({ latex: editor.state.doc.textBetween(from, to, " "), apply: (latex) => { editor.chain().focus().insertContentAt({ from, to }, { type: "blockMath", attrs: { latex } }).command(caretUnderBlock).run(); } });
    } },
    { label: "Divider", run: () => { editor.chain().focus().setHorizontalRule().run(); } },
    { label: "Checklist", run: () => { editor.chain().focus().toggleTaskList().run(); } },
  ];
  const row = useRef<HTMLDivElement>(null);
  useEffect(() => { oneStop(row.current); });
  return <div ref={row} className="insert-row" role="toolbar" aria-label="Insert" onKeyDown={toolbarKeys}>
    {onAttach && <>
      <button {...insertButton("Attach files", "Attach")} disabled={uploading} aria-busy={uploading} onClick={() => { file.current?.click(); }}>{uploading ? <span className="spinner" aria-hidden="true" /> : <AttachIcon />}</button>
      <input ref={file} type="file" multiple hidden onChange={(event) => {
        const chosen = [...(event.currentTarget.files ?? [])];
        event.currentTarget.value = "";
        attach(chosen);
      }} />
      {sep}
    </>}
    {/* In a table the button opens the table's own actions (A05-7); elsewhere it inserts a 3×3 table with a header row. */}
    {inTable ? <>
      <button {...insertButton("Table actions", "Table")} {...table.props}><TableIcon /></button>
      {table.at && <Menu label="Table" at={table.at} trigger={table.button} onClose={table.close}>
        {tableActions.map((item) => <Fragment key={item.label}>
          {item.deletes && <div role="separator" />}
          <button type="button" role="menuitem" tabIndex={-1} className={item.deletes && "danger"} disabled={!item.can(editor)}
            onClick={() => { table.close(false); item.run(editor.chain().focus()).run(); }}>{item.label}</button>
        </Fragment>)}
      </Menu>}
    </> : <button {...insertButton("Table", "Table (or type / on a new line)")} onClick={() => { editor.chain().focus().insertTable({ rows: 3, cols: 3, withHeaderRow: true }).run(); }}><TableIcon /></button>}
    {sep}
    <button ref={mention} {...insertButton("Mention", "Mention someone (or type @)")} popoverTarget={`${id}-mention`} disabled={!people.length}><MentionIcon /></button>
    <Popover id={`${id}-mention`} anchor={mention} label="Mention">
      <Picker label="Mention" single inline options={people} selected={[]} onChange={([person]) => {
        const label = people.find((option) => option.id === person)?.label;
        if (!person || !label) return;
        document.getElementById(`${id}-mention`)?.hidePopover();
        editor.chain().focus().insertContent([{ type: "mention", attrs: { id: person, label } }, { type: "text", text: " " }]).run();
      }} />
    </Popover>
    <button ref={emoji} {...insertButton("Emoji")} popoverTarget={`${id}-emoji`}><EmojiIcon /></button>
    <Popover id={`${id}-emoji`} anchor={emoji} label="Emoji">
      <EmojiPicker onPick={(char) => {
        document.getElementById(`${id}-emoji`)?.hidePopover();
        editor.chain().focus().insertContent(char).run();
      }} />
    </Popover>
    {sep}
    <button {...insertButton("More inserts")} {...more.props}><MoreIcon /></button>
    {more.at && <Menu label="More inserts" at={more.at} trigger={more.button} onClose={more.close}>
      {inserts.map((item) => <button key={item.label} type="button" role="menuitem" tabIndex={-1}
        onClick={() => { more.close(false); item.run(); }}>{item.label}</button>)}
    </Menu>}
  </div>;
}
