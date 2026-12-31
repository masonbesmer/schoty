import { useId, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { typeAhead } from "./overlay.ts";
import { useRecent } from "./ux/remember.ts";
import { FILTER_AFTER } from "./ux/Menu.tsx";
import "./css/select-popup.css";

/** One row of a select popup; rows with the same `group` are listed under that heading, groups split by a line. */
export type SelectItem = { id: string; label: string; icon?: ReactNode; detail?: string; group?: string;
  /** Quieter text after the label (the transition that leads to a status). */
  via?: string;
  /** A row listed but not pickable (A07-10). `note` stands on a line of its own: why not, or what picking it asks for. */
  disabled?: boolean; note?: string };

const SearchIcon = () => <svg className="icon" width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5"
  strokeLinecap="round" aria-hidden="true" focusable="false"><circle cx="7" cy="7" r="4.5" /><path d="M10.5 10.5 14 14" /></svg>;
const CheckIcon = () => <svg className="icon select-check" width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5"
  strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" focusable="false"><path d="M3.5 8.5 6.5 11.5 12.5 4.5" /></svg>;

/** The rows in the order shown: with no search text, the `recent` ones first under "Recent" (newest first), then the others as given. */
export function withRecentFirst(items: readonly SelectItem[], recent: readonly string[] | undefined): SelectItem[] {
  if (!recent?.length) return [...items];
  const first = recent.flatMap((id) => items.find((item) => item.id === id && !item.disabled) ?? []).map((item) => ({ ...item, group: "Recent" }));
  if (first.length === 0 || first.length === items.length) return [...items];
  const taken = new Set(first.map((item) => item.id));
  return [...first, ...items.filter((item) => !taken.has(item.id))];
}

/**
 * Choosing from a list (Laws of UX: Hick's law, choice overload, serial position, working memory). A list of more than seven
 * rows gets a filter field at its top even without `search`; `recent` ids are listed first under "Recent"; the current value
 * carries a check (and `aria-selected`); `recommended` marks one row "Recommended" in words (drawn as a tag, heard as the row's
 * description, so the row's name and text stay its label). Group rows of one kind with
 * `group` (headings split by a line).
 *
 * The list inside a property chip's popover, laid out as a select popup (ADR 0088): an optional search field over
 * 36px rows of icon, name and a check on the chosen ones. It is a listbox driven from the search field (or the list
 * itself without one): arrows, Home and End move, Enter or a click picks; in a list without a search field, typed letters
 * go to the next row that starts with them (R03c-20). With `onQuery` the caller filters (a server search); otherwise the
 * rows are filtered by name here. The row the keys are on is ringed (`data-keys`), the row under the pointer only tinted (R03c-1).
 */
export function SelectPopup({ label, items, selected, onPick: picked, search: asked, multi = false, onQuery, empty = "No matches", wide = false, disabled = false, recent: given, recentKey, recommended, query: start = "", searchLabel }: {
  label: string; items: SelectItem[]; selected: string[]; onPick: (id: string) => void; search?: string | undefined; multi?: boolean;
  onQuery?: ((query: string) => void) | undefined; empty?: string; wide?: boolean;
  /** Rows stay listed but cannot be picked (a status change waiting for the blocker confirmation). */
  disabled?: boolean;
  /** Ids picked lately (`useRecent` in ux/remember.ts), listed first while nothing is typed. */
  recent?: readonly string[] | undefined;
  /** Remembers what is picked under this key (`recent:<what>[:<scope>]`, this device) and lists it first: `recent` without the bookkeeping. */
  recentKey?: string | undefined;
  /** The text the filter field starts with (a letter typed on the closed control that opened it). */
  query?: string | undefined;
  /** The id of the row to suggest; it says "Recommended". */
  recommended?: string | undefined;
  /** The search field's own name, when the list's name is also the name of the control that opened it (a SearchSelect's button). */
  searchLabel?: string | undefined;
}) {
  const id = useId();
  const [remembered, remember] = useRecent(recentKey ?? "recent:unused");
  const recent = given ?? (recentKey ? remembered : undefined);
  const onPick = (value: string) => { if (recentKey) remember(value); picked(value); };
  // A long list is filtered rather than scanned (Hick's law): it gets a search field of its own.
  const search = asked ?? (items.length > FILTER_AFTER ? "Filter…" : undefined);
  const [query, setQuery] = useState(search === undefined ? "" : start);
  const ordered = query.trim() ? items : withRecentFirst(items, recent);
  const [active, setActive] = useState(() => Math.max(0, ordered.findIndex((item) => selected.includes(item.id))));
  // Whether the active row was last moved by a key (ringed) or by the pointer (tinted only).
  const [byKeys, setByKeys] = useState(false);
  // Letters typed in quick succession (within half a second of each other) are looked for together.
  const typed = useRef({ text: "", at: 0 });
  const wanted = query.trim().toLowerCase();
  const shown = onQuery || !wanted ? ordered : items.filter((item) => `${item.label} ${item.detail ?? ""} ${item.via ?? ""}`.toLowerCase().includes(wanted));
  const at = Math.min(active, shown.length - 1);
  const current = shown[at];
  const keys = (event: KeyboardEvent) => {
    const next = { ArrowDown: at + 1, ArrowUp: at - 1, Home: 0, End: shown.length - 1 }[event.key];
    const go = (index: number) => {
      setActive(index);
      setByKeys(true);
      document.getElementById(`${id}-${String(index)}`)?.scrollIntoView({ block: "nearest" });
    };
    if (next !== undefined && shown.length > 0) {
      event.preventDefault();
      go((next + shown.length) % shown.length);
    } else if (search === undefined && event.key.length === 1 && !event.ctrlKey && !event.metaKey && !event.altKey && (event.key !== " " || typed.current.text !== "")) {
      event.preventDefault();
      const text = event.timeStamp - typed.current.at > 500 ? event.key : typed.current.text + event.key;
      typed.current = { text, at: event.timeStamp };
      // One letter, pressed again, goes on to the next row that starts with it; several letters stay on a row that matches them.
      const same = text === event.key.repeat(text.length);
      const found = typeAhead(shown.map((item) => item.label), same ? at : at - 1, same ? event.key : text);
      if (found >= 0) go(found);
    } else if (event.key === "Enter") {
      // Enter never submits the surrounding form.
      event.preventDefault();
      if (current && !disabled && !current.disabled) onPick(current.id);
    }
  };
  const list = {
    role: "listbox", id: `${id}-list`, "aria-label": label, "aria-multiselectable": multi || undefined,
    "aria-activedescendant": current ? `${id}-${String(at)}` : undefined,
  } as const;
  return <div className={wide ? "select-popup wide" : "select-popup"} data-keys={byKeys ? "" : undefined}>
    {search !== undefined && <div className="select-head">
      <label className="select-search"><SearchIcon />
        <input role="combobox" aria-label={searchLabel ?? label} aria-controls={`${id}-list`} aria-expanded="true" aria-autocomplete="list" autoComplete="off"
          aria-activedescendant={list["aria-activedescendant"]} placeholder={search} value={query} data-autofocus onKeyDown={keys}
          onChange={(event) => { setQuery(event.target.value); setActive(0); onQuery?.(event.target.value); }} />
      </label>
    </div>}
    {/* An empty list is hidden (a listbox needs options); the message says why. */}
    <ul className="select-list" hidden={shown.length === 0} {...list} {...(search === undefined && { tabIndex: 0, "data-autofocus": true, onKeyDown: keys })}>
      {shown.map((item, index) => {
        const heading = item.group !== undefined && item.group !== shown[index - 1]?.group;
        return [
          heading && index > 0 && <li key={`${item.group ?? ""}-line`} role="presentation" className="select-line" />,
          heading && <li key={`${item.group ?? ""}-head`} role="presentation" className="select-group">{item.group}</li>,
          <li key={item.id} id={`${id}-${String(index)}`} role="option" aria-selected={selected.includes(item.id)} aria-describedby={item.id === recommended ? `${id}-recommended` : undefined} aria-disabled={disabled || item.disabled || undefined} className={index === at ? "active" : undefined}
            onMouseDown={(event) => { event.preventDefault(); }} onMouseMove={() => { if (byKeys) setByKeys(false); if (index !== at) setActive(index); }} onClick={() => { if (!disabled && !item.disabled) onPick(item.id); }}>
            {item.icon && <span className="select-icon">{item.icon}</span>}
            {item.detail !== undefined && <span className="select-detail">{item.detail}</span>}
            <span className="select-text"><span className="select-label">{item.label}</span>
              {item.via !== undefined && <span className="select-via">{item.via}</span>}
              {item.id === recommended && <span className="select-tag" data-tag="Recommended" aria-hidden="true" />}
              {item.note !== undefined && <span className="select-note">{item.note}</span>}</span>
            {selected.includes(item.id) && <CheckIcon />}
          </li>,
        ];
      })}
    </ul>
    {shown.length === 0 && <p className="select-empty" role="status">{empty}</p>}
    {/* The recommended row is heard as "To do, Recommended": its name stays the status alone, the word is its description. */}
    {recommended !== undefined && <span id={`${id}-recommended`} hidden>Recommended</span>}
  </div>;
}
