import { useQuery } from "@tanstack/react-query";
import { useDeferredValue, useRef, useState, type KeyboardEvent } from "react";
import { flushSync } from "react-dom";
import { api, data } from "./api.ts";
import { addDays, addMonths, dateAfter, isDay, monthPager } from "./dates.ts";
import { CloseIcon } from "./icons/issue-chrome.tsx";
import { useKey, useScope } from "./issues.ts";
import { SelectPopup } from "./SelectPopup.tsx";
import "./css/select-popup.css";
import { useMedia } from "./swipe.ts";
import { formatDay } from "./time.ts";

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
 * month; Save takes the typed date.
 */
export function DuePopup({ value, onPick, close, title = "Due date", caption = "Needs to be completed by this date" }: {
  value: string; onPick: (day: string) => void; close: () => void; title?: string; caption?: string;
}) {
  const today = dateAfter(0);
  const [focus, setFocus] = useState(value || today);
  const [shownMonth, setShownMonth] = useState(firstOf(value || today));
  const [typed, setTyped] = useState(value);
  // A date field hands over a five-digit year as typed (A04-1): the months follow, and Save takes, only a real date.
  const valid = isDay(typed);
  const grid = useRef<HTMLDivElement>(null);
  const [page] = useState(monthPager);
  // One month where two do not fit side by side, or not in the height (P11-007).
  const single = useMedia("(max-width: 40rem), (max-height: 34rem)");
  const months = single ? [shownMonth] : [shownMonth, addMonths(shownMonth, 1)];
  const pick = (day: string) => { onPick(day); close(); };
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
    const next = paged ? page(focus, paged) : ({ ArrowLeft: addDays(focus, -1), ArrowRight: addDays(focus, 1), ArrowUp: addDays(focus, -7), ArrowDown: addDays(focus, 7) } as Record<string, string>)[event.key];
    if (!next) return;
    event.preventDefault();
    move(next);
  };
  return <div className="due-popup" data-single={single ? "" : undefined}>
    <div className="due-head">
      <strong>{title}</strong>
      <button type="button" className="due-close" aria-label="Close" title="Close" onClick={close}><CloseIcon /></button>
    </div>
    <div className="due-body">
      <label className="due-label"><span>{caption}</span>
        <input type="date" className="due-input" value={typed} max="9999-12-31" aria-invalid={typed !== "" && !valid}
          onChange={(event) => { setTyped(event.target.value); if (isDay(event.target.value)) setShownMonth(firstOf(event.target.value)); }}
          onKeyDown={(event) => { if (event.key === "Enter") { event.preventDefault(); if (valid) pick(typed); } }} />
      </label>
      <div className="due-months" ref={grid} onKeyDown={keys}>
        {months.map((month, at) => <div key={month} className="due-month">
          <div className="due-month-head">
            <strong aria-live={at === 0 ? "polite" : undefined}>{monthName(month)}</strong>
            {at === months.length - 1 && <span className="due-arrows">
              <button type="button" aria-label="Previous month" title="Previous month" onClick={() => { setShownMonth(addMonths(shownMonth, -1)); }}>←</button>
              <button type="button" aria-label="Next month" title="Next month" onClick={() => { setShownMonth(addMonths(shownMonth, 1)); }}>→</button>
            </span>}
          </div>
          <table role="grid" className="due-grid" aria-label={monthName(month)}>
            <thead><tr>{weekdays.map((day) => <th key={day} scope="col">{day}</th>)}</tr></thead>
            <tbody>{weeksOf(month).map((week) => <tr key={week[0]}>{week.map((day) => {
              const outside = day.slice(0, 7) !== month.slice(0, 7);
              return <td key={day}><button type="button" data-day={day} className={outside ? "other-month" : undefined}
                tabIndex={!outside && day === focus ? 0 : -1} data-autofocus={!outside && day === focus ? true : undefined}
                aria-label={longDate(day)} aria-pressed={day === value} aria-current={day === today ? "date" : undefined}
                onFocus={() => { if (day !== focus) setFocus(day); }} onClick={() => { pick(day); }}>{Number(day.slice(8))}</button></td>;
            })}</tr>)}</tbody>
          </table>
        </div>)}
      </div>
    </div>
    <div className="due-foot">
      {value && <button type="button" className="secondary" onClick={() => { pick(""); }}>Clear</button>}
      <button type="button" disabled={!valid} onClick={() => { pick(typed); }}>Save</button>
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
