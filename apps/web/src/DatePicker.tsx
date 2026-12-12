import { useId, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { flushSync } from "react-dom";
import { addDays, addMonths, calendarRange, dateAfter, dayList } from "./dates.ts";
import { Popover } from "./Popover.tsx";

const longDate = (day: string) => new Date(`${day}T00:00:00Z`).toLocaleDateString(undefined, { timeZone: "UTC", dateStyle: "full" });
const monthName = (day: string) => new Date(`${day}T00:00:00Z`).toLocaleDateString(undefined, { timeZone: "UTC", month: "long", year: "numeric" });
const weekdays = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];

/**
 * An app-styled date property (V12-6): the button shows the date, and its popover holds a month grid.
 * Arrows move by day and week, Page Up/Down by month, Home/End to the week's ends; Enter or a click picks.
 */
/** A property's value, or its faint placeholder when it is not set. */
export function Value({ id, text, placeholder }: { id: string; text: string; placeholder: string }) {
  return <span id={id} className={text ? undefined : "placeholder"}>{text || placeholder}</span>;
}

export function DateChoice({ label, value, onChange, disabled = false, placeholder = "None", icon }: {
  label: string; value: string; onChange: (value: string) => void; disabled?: boolean; placeholder?: string; icon?: ReactNode;
}) {
  const id = useId();
  const anchor = useRef<HTMLButtonElement>(null);
  const grid = useRef<HTMLTableElement>(null);
  const [focus, setFocus] = useState(value || dateAfter(0));
  const today = dateAfter(0);
  const range = calendarRange("month", focus);
  const weeks = dayList(range.from, range.to).reduce<string[][]>((rows, day, at) => { if (at % 7 === 0) rows.push([]); rows.at(-1)?.push(day); return rows; }, []);
  const pick = (day: string) => {
    anchor.current?.focus();
    document.getElementById(`${id}-pop`)?.hidePopover();
    if (day !== value) onChange(day);
  };
  // The grid re-renders first (another month may come into view), then focus moves, before the next key.
  const move = (day: string) => {
    flushSync(() => { setFocus(day); });
    grid.current?.querySelector<HTMLElement>(`[data-day="${day}"]`)?.focus();
  };
  const keys = (event: KeyboardEvent) => {
    const steps: Record<string, string> = {
      ArrowLeft: addDays(focus, -1), ArrowRight: addDays(focus, 1), ArrowUp: addDays(focus, -7), ArrowDown: addDays(focus, 7),
      PageUp: addMonths(focus, -1), PageDown: addMonths(focus, 1),
      Home: addDays(focus, -((new Date(`${focus}T00:00:00Z`).getUTCDay() + 6) % 7)),
      End: addDays(focus, 6 - ((new Date(`${focus}T00:00:00Z`).getUTCDay() + 6) % 7)),
    };
    const next = steps[event.key];
    if (!next) return;
    event.preventDefault();
    move(next);
  };
  return <div className="prop">
    <span className="prop-label" id={`${id}-label`}>{label}</span>
    <button ref={anchor} type="button" className="prop-value" disabled={disabled} popoverTarget={`${id}-pop`} aria-labelledby={`${id}-label ${id}-value`}
      onClick={() => { setFocus(value || today); }}>
      {icon}<Value id={`${id}-value`} text={value ? new Date(`${value}T00:00:00Z`).toLocaleDateString(undefined, { timeZone: "UTC", dateStyle: "medium" }) : ""}
        placeholder={disabled ? "" : placeholder} />
    </button>
    <Popover id={`${id}-pop`} anchor={anchor} label={label}>
      <div className="date-head">
        <button type="button" className="quiet" aria-label="Previous month" onClick={() => { setFocus(addMonths(focus, -1)); }}>‹</button>
        <strong aria-live="polite">{monthName(focus)}</strong>
        <button type="button" className="quiet" aria-label="Next month" onClick={() => { setFocus(addMonths(focus, 1)); }}>›</button>
      </div>
      <table ref={grid} role="grid" className="date-grid" aria-label={monthName(focus)} onKeyDown={keys}>
        <thead><tr>{weekdays.map((day) => <th key={day} scope="col" abbr={day}>{day.slice(0, 2)}</th>)}</tr></thead>
        <tbody>{weeks.map((week) => <tr key={week[0]}>{week.map((day) => <td key={day}>
          <button type="button" data-day={day} tabIndex={day === focus ? 0 : -1} data-autofocus={day === focus ? true : undefined}
            aria-label={longDate(day)} aria-pressed={day === value} aria-current={day === today ? "date" : undefined}
            className={day.slice(0, 7) === focus.slice(0, 7) ? undefined : "other-month"} onClick={() => { pick(day); }}>{Number(day.slice(8))}</button>
        </td>)}</tr>)}</tbody>
      </table>
      <div className="actions">
        <button type="button" className="secondary" onClick={() => { pick(today); }}>Today</button>
        {value && <button type="button" className="secondary" onClick={() => { anchor.current?.focus(); document.getElementById(`${id}-pop`)?.hidePopover(); onChange(""); }}>Clear</button>}
      </div>
    </Popover>
  </div>;
}

/** An app-styled single choice (priority, milestone): a button with a popover of options. */
export function Choice({ label, value, options, onChange, disabled = false, placeholder = "None", icon }: {
  label: string; value: string; options: { id: string; label: string }[]; onChange: (value: string) => void; disabled?: boolean; placeholder?: string; icon?: ReactNode;
}) {
  const id = useId();
  const anchor = useRef<HTMLButtonElement>(null);
  const keys = (event: KeyboardEvent<HTMLDivElement>) => {
    const all = [...event.currentTarget.querySelectorAll<HTMLElement>("button")];
    const at = all.indexOf(document.activeElement as HTMLElement);
    const next = { ArrowDown: at + 1, ArrowUp: at - 1, Home: 0, End: all.length - 1 }[event.key];
    if (next === undefined) return;
    event.preventDefault();
    all[(next + all.length) % all.length]?.focus();
  };
  return <div className="prop">
    <span className="prop-label" id={`${id}-label`}>{label}</span>
    <button ref={anchor} type="button" className="prop-value" disabled={disabled} popoverTarget={`${id}-pop`} aria-labelledby={`${id}-label ${id}-value`}>
      {icon}<Value id={`${id}-value`} text={value ? options.find((option) => option.id === value)?.label ?? "None" : ""} placeholder={disabled ? "" : placeholder} />
    </button>
    <Popover id={`${id}-pop`} anchor={anchor} label={label}>
      <div className="choices" onKeyDown={keys}>{options.map((option) => <button key={option.id} type="button" aria-pressed={option.id === value}
        data-autofocus={option.id === value ? true : undefined} onClick={() => {
          anchor.current?.focus();
          document.getElementById(`${id}-pop`)?.hidePopover();
          if (option.id !== value) onChange(option.id);
        }}>{option.label}</button>)}</div>
    </Popover>
  </div>;
}
