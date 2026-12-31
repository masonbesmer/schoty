import { Fragment, useEffect, useId, useRef, useState, type KeyboardEvent } from "react";
import { useRecent } from "./ux/remember.ts";

/** `keywords` are matched by the search too, unseen (a time zone's old name, A02-3); options with a `group` are listed under it. */
export type Option = { id: string; label: string; keywords?: string; group?: string };

/** Search text compared without case, an underscore matching a space ("New_York" finds "America/New York"). */
const searchable = (text: string) => text.toLowerCase().replaceAll("_", " ");

/** The options a search finds, those with the searched text as a whole word before the ones that only contain it ("EST" is New York before Bucharest). */
export function searchOptions(options: Option[], query: string): Option[] {
  const wanted = searchable(query.trim());
  if (!wanted) return options;
  const found = options.map((option) => ({ option, text: searchable(`${option.label} ${option.keywords ?? ""}`) })).filter((item) => item.text.includes(wanted));
  const whole = (text: string) => ` ${text.replace(/[^\p{L}\p{N}]+/gu, " ")} `.includes(` ${wanted} `);
  return [...found.filter((item) => whole(item.text)), ...found.filter((item) => !whole(item.text))].map((item) => item.option);
}

/** With nothing typed, the `recent` options first under "Recent" (newest first), then the rest as given. */
export function recentFirst(options: Option[], recent: readonly string[] | undefined): Option[] {
  if (!recent?.length) return options;
  const first = recent.flatMap((id) => options.find((option) => option.id === id) ?? []).map((option) => ({ ...option, group: "Recent" }));
  if (first.length === 0 || first.length === options.length) return options;
  const taken = new Set(first.map((option) => option.id));
  return [...first, ...options.filter((option) => !taken.has(option.id))];
}

/**
 * Picking people, labels and other long lists (Laws of UX: choice overload, Hick's law, working memory, Postel's law). The
 * search field is always there and matches case-insensitively, whole words first; `recent` ids are listed first under
 * "Recent" while nothing is typed; options with a `group` are listed under its heading; what is chosen stays in view as
 * chips with a remove button each and is checked in the list; `recommended` marks one option "Recommended" in words.
 *
 * Keyboard-accessible combobox (ARIA 1.2, list autocomplete) for picking people or labels.
 * Arrow keys move through the matches, Enter toggles one, Escape closes the list; chosen
 * items are listed with a remove button each. With `single`, picking replaces the choice.
 *
 * `inline` draws the list in flow under the field and keeps it shown, for a popover or a one-field dialog whose whole
 * content is this choice (R02b-2, R12-1): nothing has to be focused or tapped to see the options, the surface has its
 * final height from the start, and Escape is left to the popover or dialog.
 */
export function Picker({ label, options, selected, onChange, single = false, nameOf, invalid = false, inline = false, recent: given, recentKey, recommended }: {
  label: string; options: Option[]; selected: string[]; onChange: (ids: string[]) => void; single?: boolean; nameOf?: (id: string) => string; invalid?: boolean;
  inline?: boolean; recent?: readonly string[] | undefined;
  /** Remembers what is chosen under this key (`recent:<what>[:<scope>]`, this device) and lists it first: `recent` without the bookkeeping. */
  recentKey?: string | undefined; recommended?: string | undefined;
}) {
  const id = useId();
  const [remembered, remember] = useRecent(recentKey ?? "recent:unused");
  const recent = given ?? (recentKey ? remembered : undefined);
  const [query, setQuery] = useState("");
  const [opened, setOpen] = useState(false);
  const open = opened || inline;
  const [active, setActive] = useState(0);
  const picked = useRef(false);
  // An opened list is scrolled into view, so one under the last control of a page is not cut off (A02-4).
  useEffect(() => { if (opened && !inline) document.getElementById(`${id}-list`)?.scrollIntoView({ block: "nearest" }); }, [opened, inline, id]);
  const matches = query.trim() ? searchOptions(options, query) : recentFirst(options, recent);
  const current = matches[Math.min(active, matches.length - 1)];
  // The option the arrow keys are on stays in view in a list that scrolls.
  const byKey = useRef(false);
  const currentId = current?.id;
  useEffect(() => {
    if (!byKey.current || currentId === undefined) return;
    byKey.current = false;
    document.getElementById(`${id}-${currentId}`)?.scrollIntoView({ block: "nearest" });
  }, [currentId, id]);
  const name = (value: string) => options.find((option) => option.id === value)?.label ?? nameOf?.(value) ?? "Unknown";
  const toggle = (value: string) => {
    if (recentKey && !selected.includes(value)) remember(value);
    if (single) onChange(selected.includes(value) ? [] : [value]);
    else onChange(selected.includes(value) ? selected.filter((item) => item !== value) : [...selected, value]);
    setQuery("");
    if (single) { setOpen(false); picked.current = true; }
  };
  const onKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    switch (event.key) {
      case "ArrowDown": event.preventDefault(); byKey.current = true; if (open) setActive(Math.min(active + 1, matches.length - 1)); else { setOpen(true); setActive(0); } break;
      case "ArrowUp": event.preventDefault(); byKey.current = true; setActive(Math.max(active - 1, 0)); break;
      // Enter never submits the surrounding form; it picks only an active match.
      case "Enter": event.preventDefault(); if (open && current) toggle(current.id); break;
      case "Escape": if (opened && !inline) { event.preventDefault(); event.stopPropagation(); setOpen(false); } break;
      default:
    }
  };
  return <div className={inline ? "picker inline" : "picker"}>
    <label htmlFor={`${id}-input`}>{label}</label>
    {selected.length > 0 && <ul className="picked" aria-label={`Chosen ${label.toLowerCase()}`}>{selected.map((value) => <li key={value}>
      {name(value)}<button type="button" className="quiet" aria-label={`Remove ${name(value)}`} onClick={(event) => {
        // Focus moves to the next chip's remove button, else to the input, never to the page.
        const next = event.currentTarget.closest("li")?.nextElementSibling?.querySelector("button");
        onChange(selected.filter((item) => item !== value));
        requestAnimationFrame(() => { (next ?? document.getElementById(`${id}-input`))?.focus(); });
      }}>×</button>
    </li>)}</ul>}
    <input id={`${id}-input`} role="combobox" autoComplete="off" aria-invalid={invalid || undefined} aria-autocomplete="list" aria-expanded={open} aria-controls={`${id}-list`}
      aria-activedescendant={open && current ? `${id}-${current.id}` : undefined} value={query} placeholder={inline ? "Search…" : single ? "Choose…" : "Add…"}
      onChange={(event) => { setQuery(event.target.value); setOpen(true); setActive(0); }} onKeyDown={onKeyDown}
      // A dialog that opens on this field keeps the list closed until it is used (Dialog). Focus coming back after a single pick (a save re-enables the form) does not reopen the list; a click does (A02-4).
      onFocus={(event) => { if (picked.current) picked.current = false; else if (!event.currentTarget.closest("[data-opening]")) setOpen(true); }} onClick={() => { setOpen(true); }} onBlur={() => { setOpen(false); }} />
    <ul id={`${id}-list`} role="listbox" aria-label={label} aria-multiselectable={!single} hidden={!open} className="picker-options"
      // A scrolling list is a tab stop in Chromium; focus stays in the input (aria-activedescendant).
      tabIndex={-1}>
      {matches.map((option, at) => <Fragment key={option.id}>
        {option.group !== undefined && option.group !== matches[at - 1]?.group && <li role="presentation" className="picker-group">{option.group}</li>}
        <li id={`${id}-${option.id}`} role="option" aria-selected={selected.includes(option.id)} aria-describedby={option.id === recommended ? `${id}-recommended` : undefined}
          className={option === current ? "active" : undefined} onMouseDown={(event) => { event.preventDefault(); }} onClick={() => { toggle(option.id); }}>
          {option.label}
          {option.id === recommended && <span className="select-tag" data-tag="Recommended" aria-hidden="true" />}
        </li>
      </Fragment>)}
      {matches.length === 0 && <li className="muted" role="presentation">No matches</li>}
    </ul>
    {recommended !== undefined && <span id={`${id}-recommended`} hidden>Recommended</span>}
  </div>;
}
