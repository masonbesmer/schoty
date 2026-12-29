/**
 * Menus (Laws of UX: Hick's law, choice overload, Miller's law, serial position, Jakob's law, Fitts's law).
 *
 *   const menu = useMenuButton();
 *   <button {...menu.props} className="quiet">Sort</button>
 *   {menu.at && <Menu label="Sort" at={menu.at} trigger={menu.button} onClose={menu.close}>
 *     <MenuGroup label="Order">…menuitemradio buttons…</MenuGroup>
 *     <div role="separator" />
 *     <button type="button" role="menuitem" tabIndex={-1} className="danger">Delete…</button>
 *   </Menu>}
 *
 *   <MoreMenu label="More actions" items={[{ label: "Export CSV", run }, { label: "Delete…", run, danger: true }]} />
 *
 * Rules the primitives carry for you: rows are --row tall (32px, 44px for touch); a menu of more than seven items gets a
 * filter field at its top and typing filters it (fewer choices to scan); Escape, Tab and a press outside close it and focus
 * goes back to its button; arrows, Home, End and type-ahead move. What callers decide: put the most used item first and the
 * last-resort or destructive one last, apart, under a separator (serial position); group items of one kind under
 * `MenuGroup` headings of 5–9 items (chunking); keep the current choice marked (`menuitemradio` + `aria-checked`) and a
 * recommended one marked with `data-recommended` (its row says "Recommended").
 */
import { Children, Fragment, isValidElement, useId, useLayoutEffect, useRef, useState, type KeyboardEvent, type ReactNode, type RefObject } from "react";
import { createPortal } from "react-dom";
import { focusAfter } from "../focus.ts";
import { clearOf, fit, isShown, onResize, typeAhead, visibleArea } from "../overlay.ts";

/**
 * Where a Menu opens: its top left corner, or with `end` its top right corner (the menu then extends towards the start).
 * `anchored` says the point is the lower edge of the menu's own button: a menu that does not fit below it then opens above
 * the button, or beside it, instead of sliding up over it (R02b-22). A menu opened at the pointer leaves it out.
 */
export type MenuPoint = { x: number; y: number; end?: boolean; anchored?: boolean };

/**
 * A button that opens a Menu under itself; closing with focus returns it to the button (account, workspace, project and board
 * menus). `beside` (or `true`) opens the menu to the right of the button, bottom-aligned (the rail's account menu), instead of
 * below it. `end` opens it below the button ending at the button's end edge, for a button at the right end of a column, whose
 * menu would otherwise hang over what is beside the column. The default starts at the button's start edge.
 */
export function useMenuButton(how: boolean | { beside?: boolean; end?: boolean } = false) {
  const { beside = false, end = false } = typeof how === "boolean" ? { beside: how } : how;
  const button = useRef<HTMLButtonElement>(null);
  const [at, setAt] = useState<MenuPoint>();
  const close = (focus: boolean) => { setAt(undefined); if (focus) button.current?.focus(); };
  const toggle = () => {
    const rect = button.current?.getBoundingClientRect();
    setAt(at || !rect ? undefined : beside ? { x: rect.right + 8, y: rect.bottom } : end ? { x: rect.right, y: rect.bottom + 4, end: true, anchored: true }
      : { x: rect.left, y: rect.bottom + 4, anchored: true });
  };
  return { button, at, close, toggle, props: { ref: button, type: "button", "aria-haspopup": "menu", "aria-expanded": Boolean(at), onClick: toggle } as const };
}

/** More items than this and a menu gets its filter field (Hick's law; Miller's 7 ± 2). */
export const FILTER_AFTER = 7;

/**
 * The menu items among `children`, counted from the React tree (elements whose `role` starts with "menuitem"), through
 * Fragments, host elements and `MenuGroup`s. Items that other components draw are counted from the page once it is drawn.
 */
export function countItems(children: ReactNode): number {
  let count = 0;
  Children.forEach(children, (child) => {
    if (!isValidElement<{ role?: unknown; children?: ReactNode }>(child)) return;
    const { role, children: inner } = child.props;
    if (typeof role === "string" && role.startsWith("menuitem")) count += 1;
    else if (child.type === Fragment || typeof child.type === "string" || child.type === MenuGroup) count += countItems(inner);
  });
  return count;
}

const ITEMS = "[role^=menuitem]:not([data-filtered-out])";

/**
 * A menu at a point (V12-5): kept on screen with its first item focused. Arrow keys, Home and End move through its
 * menuitem, menuitemradio and menuitemcheckbox children, a letter goes to the next item that starts with it, Space picks
 * one; Escape and Tab close it with `onClose(true)` (the caller gives focus back) and a press outside it with
 * `onClose(false)`. A press on `trigger` is left to the trigger. `className` is added to the menu's own `menu` class.
 *
 * With more than seven items (or `filter`), a filter field stands at the top: any letter typed in the menu goes there and
 * the items that do not contain the text are left out; ArrowDown goes back to the first match, Enter picks it. `filter`
 * as a string sets the field's placeholder; `filter={false}` turns it off (a menu of a few fixed commands that grows).
 */
export function Menu({ label, at, trigger, onClose, className, children, filter }: {
  label: string; at: MenuPoint; trigger: RefObject<HTMLElement | null>; onClose: (focus: boolean) => void; className?: string | undefined; children: ReactNode;
  filter?: boolean | string | undefined;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const field = useRef<HTMLInputElement>(null);
  const id = useId();
  const [place, setPlace] = useState({ left: at.x, top: at.y });
  const [query, setQuery] = useState("");
  const count = useRef<HTMLSpanElement>(null);
  // Items drawn by components of their own are not in the tree `countItems` reads: the page counts them once drawn.
  const [drawn, setDrawn] = useState(0);
  useLayoutEffect(() => { setDrawn(list.current?.querySelectorAll("[role^=menuitem]").length ?? 0); }, [children]);
  const filtering = filter === false ? false : filter !== undefined || Math.max(countItems(children), drawn) > FILTER_AFTER;
  // A menu opened from inside a modal dialog belongs to it: the page behind is inert and painted under the top layer, so a
  // menu in the body could be neither seen nor used there (request F4-2). Fixed positioning still measures from the window.
  const [host] = useState<Element>(() => trigger.current?.closest("dialog[open]") ?? document.body);

  useLayoutEffect(() => {
    const menu = ref.current;
    if (!menu) return;
    // Keep the menu on screen (it scrolls when taller than the window), then focus its first item. When the window changes
    // size (a rotated or folded phone) it moves with its button, by the distance it opened at.
    const button = trigger.current;
    const from = button?.getBoundingClientRect();
    const keep = () => {
      const now = button?.getBoundingClientRect();
      const area = visibleArea();
      const width = menu.offsetWidth;
      const height = menu.offsetHeight;
      let left = at.x - (at.end ? width : 0) + (now && from ? now.left - from.left : 0);
      let top = at.y + (now && from ? now.top - from.top : 0);
      // A menu under its own button that would run past the bottom opens above the button, else beside it, so the button
      // and the pointer on it stay uncovered (R02b-22).
      const clear = at.anchored && now && top + height > area.bottom - 4 ? clearOf(now, width, height, area) : undefined;
      if (clear) { left = clear.left ?? left; top = clear.top; }
      setPlace({ left: fit(left, width, area.left + 4, area.right - 4), top: fit(top, height, area.top + 4, area.bottom - 4) });
    };
    keep();
    menu.querySelector<HTMLElement>("[role^=menuitem]")?.focus();
    // A press on the "…" button is left to its own toggle.
    const outside = (event: PointerEvent) => {
      const target = event.target as Node;
      if (!menu.contains(target) && !trigger.current?.contains(target)) onClose(false);
    };
    document.addEventListener("pointerdown", outside, true);
    const resized = onResize(() => {
      // The layout for the new size may not draw the button at all (the phone's top bar): then there is nothing to belong to.
      if (button?.isConnected && !isShown(button)) { onClose(true); focusAfter(); } else keep();
    });
    return () => {
      document.removeEventListener("pointerdown", outside, true);
      resized();
    };
    // Placed once when it opens; onClose changes every render.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [at]);

  // The filter leaves out what does not contain its text; with text in it the separators and headings go too (a flat list of matches).
  useLayoutEffect(() => {
    const menu = ref.current;
    if (!menu || !filtering) return;
    const wanted = query.trim().toLowerCase();
    let found = 0;
    for (const item of (list.current ?? menu).querySelectorAll<HTMLElement>("[role^=menuitem]")) {
      const hit = !wanted || item.textContent.toLowerCase().includes(wanted);
      item.toggleAttribute("data-filtered-out", !hit);
      if (hit) found += 1;
    }
    // Said to screen readers as the list narrows; nothing while the field is empty.
    if (count.current) count.current.textContent = !wanted ? "" : found === 0 ? "No matches" : `${String(found)} ${found === 1 ? "match" : "matches"}`;
  }, [query, filtering, children]);

  function keys(event: KeyboardEvent<HTMLDivElement>) {
    const all = [...event.currentTarget.querySelectorAll<HTMLElement>(ITEMS)];
    const current = all.indexOf(document.activeElement as HTMLElement);
    const go = (index: number) => { all[(index + all.length) % all.length]?.focus(); };
    const inField = event.target === field.current;
    if (inField) {
      // In the filter field only the keys that leave it or pick are the menu's; the rest type.
      switch (event.key) {
        case "ArrowDown": go(0); break;
        case "ArrowUp": go(all.length - 1); break;
        case "Enter": all[0]?.click(); break;
        case "Escape": if (query) setQuery(""); else onClose(true); break;
        case "Tab": onClose(true); return;
        default: return;
      }
      event.preventDefault();
      event.stopPropagation();
      return;
    }
    switch (event.key) {
      case "ArrowDown": go(current + 1); break;
      case "ArrowUp": go(current - 1); break;
      case "Home": go(0); break;
      case "End": go(all.length - 1); break;
      case "Escape": onClose(true); break;
      case " ": all[current]?.click(); break;
      // Tab leaves the menu from where it was opened, so the next stop follows the card or row.
      case "Tab": onClose(true); return;
      default: {
        // Type-ahead: one printable key, no modifier, not typed into a field inside the menu.
        if (event.key.length !== 1 || event.ctrlKey || event.metaKey || event.altKey || (event.target as HTMLElement).closest("input, textarea, select, [contenteditable]")) return;
        // A long menu filters instead: the letter goes into the field, which takes focus before the key types.
        if (filtering) { field.current?.focus(); event.stopPropagation(); return; }
        const found = typeAhead(all.map((item) => item.textContent), current, event.key);
        if (found < 0) return;
        go(found);
      }
    }
    event.preventDefault();
    event.stopPropagation();
  }

  // A menu owns menu items only (ARIA): the filter field stands beside the role="menu" list, in the same popup, not in it.
  // The popup (`.menu`) is the same element with or without the field, so the items are never drawn anew when it appears.
  return createPortal(<div ref={ref} className={className ? `menu ${className}` : "menu"} style={place} onKeyDown={keys} data-filtering={filtering && query.trim() ? "" : undefined}
    onContextMenu={(event) => { event.preventDefault(); }}>
    {filtering && <div className="menu-filter">
      <input ref={field} type="text" role="searchbox" aria-label={`Filter ${label.toLowerCase()}`} aria-controls={id} autoComplete="off" spellCheck={false}
        placeholder={typeof filter === "string" ? filter : "Type to filter…"} value={query} onChange={(event) => { setQuery(event.target.value); }} />
      <span ref={count} role="status" className="menu-filter-count" />
    </div>}
    <div ref={list} id={id} role="menu" aria-label={label} className="menu-list">{children}</div>
  </div>, host);
}

/** A labelled group of menu items with a heading (chunking). Its children are the items. */
export function MenuGroup({ label, children }: { label: string; children: ReactNode }) {
  const id = useId();
  return <div role="group" aria-labelledby={id} className="menu-group">
    <div id={id} className="menu-heading">{label}</div>
    {children}
  </div>;
}

/** One item of an overflow menu. `href` opens a link in a new tab; `danger` draws it in the danger ink and it is listed last. */
export type MoreItem = { label: string; run?: () => void; href?: string; danger?: boolean; disabled?: boolean; hint?: string };

/**
 * The "More" overflow (Hick's law, Pareto): rare actions of a toolbar or header behind one quiet "…" button, so the frequent
 * ones stay in view. Destructive items go last under a separator, whatever order they are given in.
 * `label` names the button and the menu ("More actions", "More project actions").
 */
export function MoreMenu({ label = "More actions", items, className = "quiet menu-button", end = true }: {
  label?: string; items: MoreItem[]; className?: string; end?: boolean;
}) {
  const menu = useMenuButton({ end });
  const safe = items.filter((item) => !item.danger);
  const risky = items.filter((item) => item.danger);
  const item = (entry: MoreItem) => entry.href
    ? <a key={entry.label} role="menuitem" tabIndex={-1} href={entry.href} target="_blank" rel="noopener noreferrer" onClick={() => { menu.close(true); }}>{entry.label}</a>
    : <button key={entry.label} type="button" role="menuitem" tabIndex={-1} className={entry.danger ? "danger" : undefined} aria-disabled={entry.disabled || undefined}
      onClick={() => { if (entry.disabled) return; menu.close(true); entry.run?.(); }}>
      <span>{entry.label}</span>{entry.hint && <span className="menu-hint">{entry.hint}</span>}
    </button>;
  return <>
    <button {...menu.props} className={className} aria-label={label}>…</button>
    {menu.at && <Menu label={label} at={menu.at} trigger={menu.button} onClose={menu.close}>
      {safe.map(item)}
      {risky.length > 0 && safe.length > 0 && <div role="separator" />}
      {risky.map(item)}
    </Menu>}
  </>;
}
