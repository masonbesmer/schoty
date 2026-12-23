import { useId, useState, type KeyboardEvent, type ReactNode } from "react";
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

/**
 * The list inside a property chip's popover, laid out as a select popup (ADR 0088): an optional search field over
 * 36px rows of icon, name and a check on the chosen ones. It is a listbox driven from the search field (or the list
 * itself without one): arrows, Home and End move, Enter or a click picks. With `onQuery` the caller filters (a server
 * search); otherwise the rows are filtered by name here.
 */
export function SelectPopup({ label, items, selected, onPick, search, multi = false, onQuery, empty = "No matches", wide = false, disabled = false }: {
  label: string; items: SelectItem[]; selected: string[]; onPick: (id: string) => void; search?: string | undefined; multi?: boolean;
  onQuery?: ((query: string) => void) | undefined; empty?: string; wide?: boolean;
  /** Rows stay listed but cannot be picked (a status change waiting for the blocker confirmation). */
  disabled?: boolean;
}) {
  const id = useId();
  const [query, setQuery] = useState("");
  const [active, setActive] = useState(() => Math.max(0, items.findIndex((item) => selected.includes(item.id))));
  const wanted = query.trim().toLowerCase();
  const shown = onQuery || !wanted ? items : items.filter((item) => `${item.label} ${item.detail ?? ""} ${item.via ?? ""}`.toLowerCase().includes(wanted));
  const at = Math.min(active, shown.length - 1);
  const current = shown[at];
  const keys = (event: KeyboardEvent) => {
    const next = { ArrowDown: at + 1, ArrowUp: at - 1, Home: 0, End: shown.length - 1 }[event.key];
    if (next !== undefined && shown.length > 0) {
      event.preventDefault();
      const index = (next + shown.length) % shown.length;
      setActive(index);
      document.getElementById(`${id}-${String(index)}`)?.scrollIntoView({ block: "nearest" });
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
  return <div className={wide ? "select-popup wide" : "select-popup"}>
    {search !== undefined && <div className="select-head">
      <label className="select-search"><SearchIcon />
        <input role="combobox" aria-label={label} aria-controls={`${id}-list`} aria-expanded="true" aria-autocomplete="list" autoComplete="off"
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
          <li key={item.id} id={`${id}-${String(index)}`} role="option" aria-selected={selected.includes(item.id)} aria-disabled={disabled || item.disabled || undefined} className={index === at ? "active" : undefined}
            onMouseDown={(event) => { event.preventDefault(); }} onMouseMove={() => { if (index !== at) setActive(index); }} onClick={() => { if (!disabled && !item.disabled) onPick(item.id); }}>
            {item.icon && <span className="select-icon">{item.icon}</span>}
            {item.detail !== undefined && <span className="select-detail">{item.detail}</span>}
            <span className="select-text"><span className="select-label">{item.label}</span>
              {item.via !== undefined && <span className="select-via">{item.via}</span>}
              {item.note !== undefined && <span className="select-note">{item.note}</span>}</span>
            {selected.includes(item.id) && <CheckIcon />}
          </li>,
        ];
      })}
    </ul>
    {shown.length === 0 && <p className="select-empty" role="status">{empty}</p>}
  </div>;
}
