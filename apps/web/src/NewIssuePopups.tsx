import { useQuery } from "@tanstack/react-query";
import { useDeferredValue, useId, useRef, useState, type KeyboardEvent } from "react";
import { flushSync } from "react-dom";
import { api, data } from "./api.ts";
import { addDays, addMonths, dateAfter, isDay, monthPager, outside } from "./dates.ts";
import { CloseIcon } from "./icons/issue-chrome.tsx";
import { useKey, useScope } from "./issues.ts";
import { SelectPopup } from "./SelectPopup.tsx";
import { parseDate } from "./ux/forgiving.ts";
import "./css/select-popup.css";
import "./css/due-popup.css";
import { useMedia } from "./swipe.ts";
import { formatDay } from "./time.ts";
import { tip } from "./tooltip.ts";

const monthName = (day: string) => formatDay(day, { month: "long", year: "numeric" });
const longDate = (day: string) => formatDay(day, { dateStyle: "full" });
const weekdays = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const firstOf = (day: string) => `${day.slice(0, 7)}-01`;

/** Six weeks from the Sunday on or before the month's first day: a whole month in six rows. */
function weeksOf(month: string) {
  const start = addDays(month, -new Date(`${month}T00:00:00Z`).getUTCDay());
  return Array.from({ length: 6 }, (_, week) => Array.from({ length: 7 }, (__, day) => addDays(start, week * 7 + day)));
}

/**
 * The due date picker (ADR 0088): a 584px card over the dialog with a title and close button,
 * "Needs to be completed by this date" over a typed date, two months side by side (Sunday first, the second with the
 * month arrows; one month on a phone or in a short window) and Save. A click or Enter on a day picks it and closes; arrows move by day and week, Page Up/Down by
 * month, Home and End to the ends of the week; Save takes the typed date.
 *
 * `min` and `max` are the other end of the issue's dates (R03c-9): the start date for a due date card, the due date for a
 * start date card (`minName` / `maxName` say which, for the line under the typed date). Days outside them are muted and
 * `aria-disabled` (still reachable with the arrow keys, and they say why), the typed field carries the bounds, and
 * neither a day nor Save takes a date the server would refuse.
 *
 * Laws of UX: the date is typed freely (Postel: "tomorrow", "fri", "+3d", "12/31", "2027-03-01"; the line under the field says
 * which day it read before anything is taken, and what it could not read without clearing it), and the most picked days are
 * one press away (Hick, Parkinson: Today, Tomorrow, Next week, In 2 weeks). The value it replaces stays named (working memory).
 */
export function DuePopup({ value, onPick, close, title = "Due date", caption = "Needs to be completed by this date", min = "", max = "", minName = "start date", maxName = "due date" }: {
  value: string; onPick: (day: string) => void; close: () => void; title?: string; caption?: string;
  min?: string | undefined; max?: string | undefined; minName?: string; maxName?: string;
}) {
  const today = dateAfter(0);
  const id = useId();
  // The card opens on the value, else on today, else (today being out of bounds) on the nearest day that can be picked.
  const start = value || (outside(today, min, max) === "before" ? min : outside(today, min, max) === "after" ? max : today);
  const [focus, setFocus] = useState(start);
  const [shownMonth, setShownMonth] = useState(firstOf(start));
  const [typed, setTyped] = useState(value);
  // The day the typed text stands for: any form parseDate reads, an ISO date included.
  const read = typed.trim() ? parseDate(typed, today) : undefined;
  // The day last pressed although it cannot be picked: its reason shows until another date is typed or pressed.
  const [refused, setRefused] = useState("");
  const wrong = outside(read ?? "", min, max) ?? outside(refused, min, max);
  // Only a real day within the bounds is taken (A04-1: a five-digit year reads as nothing).
  const valid = read !== undefined && isDay(read) && !outside(read, min, max);
  const unread = typed.trim() !== "" && read === undefined;
  const bounds = [min && `No earlier than the ${minName}, ${formatDay(min)}`, max && `No later than the ${maxName}, ${formatDay(max)}`].filter(Boolean).join(". ");
  const reason = wrong === "before" ? `Before the ${minName}, ${formatDay(min)}` : wrong === "after" ? `After the ${maxName}, ${formatDay(max)}`
    : unread ? "Could not read that date. Try 2027-03-01, 12/31, tomorrow, fri or +3d; nothing was changed."
      : read && read !== value ? `${longDate(read)}. Press Enter to choose it.` : bounds || (value ? `Now ${longDate(value)}.` : "Type a date or a word: tomorrow, fri, next week, +3d.");
  // The days most often wanted, one press each; one outside the bounds stays listed and says why when pressed.
  const quick = [["Today", "today"], ["Tomorrow", "tomorrow"], ["Next week", "next week"], ["In 2 weeks", "in 2 weeks"]].flatMap(([name = "", words = ""]) => {
    const day = parseDate(words, today);
    return day ? [{ name, day }] : [];
  });
  const grid = useRef<HTMLDivElement>(null);
  const [page] = useState(monthPager);
  // One month where two do not fit side by side, or not in the height (P11-007).
  const single = useMedia("(max-width: 40rem), (max-height: 34rem)");
  const months = single ? [shownMonth] : [shownMonth, addMonths(shownMonth, 1)];
  const pick = (day: string) => {
    if (outside(day, min, max)) { setRefused(day); return; }
    onPick(day);
    close();
  };
  const move = (day: string) => {
    // A day outside the months shown brings its month into view first, then takes focus.
    flushSync(() => {
      setFocus(day);
      if (day < shownMonth) setShownMonth(firstOf(day));
      else if (day >= addMonths(shownMonth, months.length)) setShownMonth(addMonths(firstOf(day), 1 - months.length));
    });
    grid.current?.querySelector<HTMLElement>(`[data-day="${day}"]:not(.other-month)`)?.focus();
  };
  const keys = (event: KeyboardEvent) => {
    const paged = { PageUp: -1, PageDown: 1 }[event.key];
    const weekday = new Date(`${focus}T00:00:00Z`).getUTCDay();
    const next = paged ? page(focus, paged) : ({
      ArrowLeft: addDays(focus, -1), ArrowRight: addDays(focus, 1), ArrowUp: addDays(focus, -7), ArrowDown: addDays(focus, 7),
      Home: addDays(focus, -weekday), End: addDays(focus, 6 - weekday),
    } as Record<string, string>)[event.key];
    if (!next) return;
    event.preventDefault();
    move(next);
  };
  return <div className="due-popup" data-single={single ? "" : undefined}>
    <div className="due-head">
      <strong>{title}</strong>
      <button type="button" className="quiet due-close" aria-label="Close" {...tip("Close", "Esc")} onClick={close}><CloseIcon /></button>
    </div>
    <div className="due-body">
      <div className="due-entry"><label className="due-label"><span>{caption}</span>
        <input type="text" className="due-input" value={typed} inputMode="text" autoComplete="off" spellCheck={false} enterKeyHint="done" placeholder="Type a date…"
          data-min={min || undefined} data-max={max || undefined} aria-invalid={(typed.trim() !== "" && !valid) || undefined} aria-describedby={`${id}-reason`}
          onChange={(event) => {
            const text = event.target.value;
            setTyped(text);
            setRefused("");
            const day = text.trim() ? parseDate(text, today) : undefined;
            if (day && isDay(day)) setShownMonth(firstOf(day));
          }}
          onKeyDown={(event) => { if (event.key === "Enter") { event.preventDefault(); if (valid && read) pick(read); } }} />
      </label>
      {/* One line, there from the start, so what it says (the day it read, why a date is refused) moves nothing. */}
      <p id={`${id}-reason`} className={wrong || unread ? "due-reason refused" : "due-reason"} role="status">{reason}</p>
      <div className="due-quick" role="group" aria-label="Quick dates">
        {quick.map(({ name, day }) => <button key={name} type="button" className="secondary" aria-disabled={outside(day, min, max) ? true : undefined}
          aria-pressed={day === value} aria-label={`${name}, ${longDate(day)}`} onClick={() => { setRefused(""); pick(day); }}>{name}</button>)}
      </div></div>
      <div className="due-months" ref={grid} onKeyDown={keys}>
        {months.map((month, at) => <div key={month} className="due-month">
          <div className="due-month-head">
            <strong aria-live={at === 0 ? "polite" : undefined}>{monthName(month)}</strong>
            {at === months.length - 1 && <span className="due-arrows">
              <button type="button" className="quiet" aria-label="Previous month" {...tip("Previous month", "Page Up")} onClick={() => { setShownMonth(addMonths(shownMonth, -1)); }}>←</button>
              <button type="button" className="quiet" aria-label="Next month" {...tip("Next month", "Page Down")} onClick={() => { setShownMonth(addMonths(shownMonth, 1)); }}>→</button>
            </span>}
          </div>
          <table role="grid" className="due-grid" aria-label={monthName(month)}>
            <thead><tr>{weekdays.map((day) => <th key={day} scope="col">{day}</th>)}</tr></thead>
            <tbody>{weeksOf(month).map((week) => <tr key={week[0]}>{week.map((day) => {
              const other = day.slice(0, 7) !== month.slice(0, 7);
              const barred = outside(day, min, max);
              return <td key={day}><button type="button" data-day={day} className={other ? "other-month" : undefined}
                tabIndex={!other && day === focus ? 0 : -1} data-autofocus={!other && day === focus ? true : undefined}
                aria-label={barred ? `${longDate(day)}, ${barred} the ${barred === "before" ? minName : maxName}` : longDate(day)} aria-disabled={barred ? true : undefined}
                aria-pressed={day === value} aria-current={day === today ? "date" : undefined}
                onFocus={() => { if (day !== focus) setFocus(day); }} onClick={() => { setRefused(""); pick(day); }}>{Number(day.slice(8))}</button></td>;
            })}</tr>)}</tbody>
          </table>
        </div>)}
      </div>
    </div>
    <div className="due-foot">
      {value && <button type="button" className="secondary apart" onClick={() => { pick(""); }}>Clear</button>}
      <button type="button" disabled={!valid} onClick={() => { if (valid && read) pick(read); }}>Save</button>
    </div>
  </div>;
}

/** An issue picked by key; `undefined` for none. */
export type IssueRef = { id: string; key: string };

/**
 * A searchable list of issues: the recent issues of `project` until the user types, then the workspace's matching
 * issues (only those the user can read), as key and title. With `sameProject` only `project`'s issues are offered,
 * as a parent must be in the same project (ADR 0016; A04-3). `exclude` leaves out issues that cannot be picked (the
 * issue itself). With `clear`, a first row picks nothing ("No parent").
 */
export function IssueSearch({ project, sameProject = false, exclude = [], label, search, value, clear, onPick }: {
  project: string; sameProject?: boolean; exclude?: string[]; label: string; search: string; value: IssueRef | undefined; clear?: string | undefined;
  onPick: (value: IssueRef | undefined) => void;
}) {
  const { workspace } = useScope();
  const key = useKey();
  const [query, setQuery] = useState("");
  const q = useDeferredValue(query.trim());
  const recent = useQuery({
    queryKey: key("new-issue", "parents", project),
    staleTime: 30_000,
    queryFn: async ({ signal }) => data(await api.POST("/workspaces/{workspace}/issues/query", {
      params: { path: { workspace }, query: { limit: 50 } }, signal, body: { filter: { kind: "project", id: project } },
    })).items,
  });
  // Up to 50 matches, so other projects' issues seldom crowd the project's out of a same-project list.
  const found = useQuery({
    queryKey: key("search", q, 50, "issue"),
    enabled: q.length > 0 && q.length <= 200,
    staleTime: 10_000,
    queryFn: async ({ signal }) => data(await api.GET("/workspaces/{workspace}/search", { params: { path: { workspace }, query: { q, kind: "issue", limit: 50 } }, signal })).items,
  });
  const items = (q
    ? (found.data ?? []).filter((item) => !sameProject || item.projectId === project).map((item) => ({ id: item.id, detail: item.key ?? "", label: item.name }))
    : (recent.data ?? []).map((item) => ({ id: item.id, detail: item.key, label: item.title }))).filter((item) => !exclude.includes(item.id));
  const loading = q ? found.isFetching : recent.isFetching;
  return <SelectPopup label={label} search={search} wide onQuery={setQuery} selected={value ? [value.id] : []}
    empty={loading ? "Searching…" : sameProject && q ? "No issues in this project" : "No issues"}
    items={[...(value && clear ? [{ id: "", label: clear }] : []), ...items]}
    onPick={(id) => {
      const item = items.find((entry) => entry.id === id);
      onPick(item ? { id: item.id, key: item.detail } : undefined);
    }} />;
}

/**
 * "Set parent issue…" (ADR 0088): a 640px list over the dialog with a search field; it lists the
 * project's issues, or the project's issues matching the search.
 */
export function ParentPopup({ project, value, onPick, close }: {
  project: string; value: IssueRef | undefined; onPick: (value: IssueRef | undefined) => void; close: () => void;
}) {
  return <IssueSearch project={project} sameProject label="Parent issue" search="Set parent issue…" value={value} clear="No parent"
    onPick={(picked) => { onPick(picked); close(); }} />;
}
