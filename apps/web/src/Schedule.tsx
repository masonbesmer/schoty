import type { components } from "@schoty/sdk";
import { StatusIcon } from "@schoty/design-tokens";
import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type KeyboardEvent, type MouseEvent, type PointerEvent, type ReactNode } from "react";
import { flushSync } from "react-dom";
import { useOnScreen } from "./keep.tsx";
import { Dialog, DialogActions } from "./Dialog.tsx";
import { api, data, problemCode } from "./api.ts";
import { addDays, agenda, calendarRange, datesText, dayList, daysBetween, monthPager, resize, shift, span, step, timelineRange, weekStart,
  type AgendaMark, type CalendarMode, type Dates, type Range, type Zoom } from "./dates.ts";
import { focusLost, trigger } from "./focus.ts";
import { counted, issueCount } from "./naming.ts";
import { Alert, Form, FormError, useAction, val, type Action } from "./forms.tsx";
import { categoryLabel } from "./IssueRows.tsx";
import { may } from "./may.ts";
import { dateAfter, useKey, useRefresh, useScope, type SavedView } from "./issues.ts";
import { usePreference } from "./prefs.ts";
import { href, navigate, useRoute, follow } from "./route.ts";
import { CalendarIcon } from "./icons/issue-chrome.tsx";
import { ChevronLeft, ChevronRight } from "./icons/issue-view.tsx";
import { formatDay, formatDayRange } from "./time.ts";
import { MAX_DAY, withFieldErrors } from "./fieldErrors.ts";
import { cut, tip } from "./tooltip.ts";
import { SkeletonList, SkeletonTable } from "./ux/Skeleton.tsx";
import { EmptyState } from "./EmptyState.tsx";
import { LoadFailed } from "./LoadFailed.tsx";
import { useMedia } from "./swipe.ts";
import { axisTicks, zoomOf } from "./timelineAxis.ts";

export type Schedule = components["schemas"]["Schedule"];
type Item = components["schemas"]["ScheduleIssue"];
type Milestone = components["schemas"]["Milestone"];
type Preview = components["schemas"]["ReschedulePreview"];
type Reason = components["schemas"]["RescheduleConflict"]["reason"];

const reasonLabel: Record<Reason, string> = {
  closed: "Done or canceled",
  other_project: "In another project",
  no_dates: "Missing a start or due date",
  cycle: "On a dependency cycle",
  blocked_by_cycle: "Blocked by a dependency cycle",
};
const closed = (item: Item) => item.statusCategory === "done" || item.statusCategory === "canceled";
const longDate = (day: string) => formatDay(day, { weekday: "long", year: "numeric", month: "long", day: "numeric" });
const milestoneDay = (m: Milestone) => m.targetDate ?? m.startDate;
const dateLabels: Record<string, string> = { startDate: "Start date", dueDate: "Due date", body: "Dates" };
const dateCodes: Record<string, string> = { empty_patch: "are missing: choose a start or a due date", invalid_date: "is not a valid date (years 1 to 9999)",
  before_start_date: "is before the start date" };

/** Whether the reader may move an issue: only these are draggable and have a way to change their dates (P09-006). */
function useMovable() {
  const { projects } = useScope();
  const open = new Set(projects.filter((project) => may(project).edit).map((project) => project.id));
  return (item: Item) => open.has(item.projectId);
}

/** Issues drawn in one calendar day before "+n more" (A15-3). */
const DAY_CHIPS = 4;

function useSchedule(view: string, range: Range) {
  const { workspace } = useScope();
  const key = useKey();
  return useQuery({
    queryKey: key("schedule", view, range.from, range.to),
    placeholderData: keepPreviousData,
    queryFn: async ({ signal }) => data(await api.GET("/workspaces/{workspace}/schedule", {
      params: { path: { workspace }, query: { from: range.from, to: range.to, viewId: view } }, signal,
    })),
  });
}

/** Limits and redactions the server applied, so a short result is never mistaken for a complete one. */
export function ScheduleFlags({ schedule }: { schedule: Schedule }) {
  return <>
    {schedule.truncated && <p className="notice">Only the first 2,000 issues are shown. Narrow the dates or the view’s filter to see the rest.</p>}
    {schedule.milestonesTruncated && <p className="notice">Only the first 500 milestones are shown.</p>}
    {schedule.filterRedacted && <p className="notice">This view’s filter refers to things you can’t see; those conditions match nothing for you.</p>}
  </>;
}

function useOpen() {
  const route = useRoute();
  return (issue: { key: string }) => ({
    href: href({ ...route, issue: issue.key }),
    onClick: (event: MouseEvent) => { follow(event, { ...route, issue: issue.key }); },
  });
}

/**
 * Changes an issue's dates through the reschedule preview. A drag whose plan changes only that issue and reports no
 * conflicts is applied at once; any other plan, and every change from the Dates dialog's "Preview changes" (A08-8), is
 * shown with Apply and Cancel first.
 * `restore` puts focus back where the change started once it has been applied.
 */
function useReschedule(restore: (item: Item) => void) {
  const { workspace } = useScope();
  const refresh = useRefresh();
  const action = useAction();
  const [plan, setPlan] = useState<{ item: Item; dates: Dates; preview: Preview; refused?: "stale" | "invalid" }>();
  const [notice, setNotice] = useState("");
  const [applied, setApplied] = useState<Item>();
  // The Dates dialog stays open until its preview is accepted, so a refused value can be corrected.
  const [editing, setEditing] = useState<Item>();
  // What the change started from: the Dates dialog and the preview that follows it give focus back there (P09-002).
  const origin = useRef<HTMLElement>(undefined);
  useEffect(() => {
    // The dialog has returned focus to where the change started; this placement wins, unless the person has moved on since.
    if (applied && (focusLost() || document.activeElement === origin.current)) restore(applied);
  }, [applied]); // eslint-disable-line react-hooks/exhaustive-deps

  const preview = async (item: Item, dates: Dates) => {
    try {
      return data(await api.POST("/workspaces/{workspace}/issues/{issue}/reschedule-preview", { params: { path: { workspace, issue: item.id } }, body: dates }));
    } catch (error) {
      throw withFieldErrors(error, dateLabels, dateCodes);
    }
  };
  const apply = async (item: Item, token: string) => {
    data(await api.POST("/workspaces/{workspace}/issues/{issue}/reschedule", { params: { path: { workspace, issue: item.id } }, body: { token } }));
    // The preview closes once the new dates have arrived, so the next change starts from them.
    await refresh();
    setPlan(undefined);
    setNotice(`Rescheduled ${item.key}.`);
    setApplied(item);
  };
  const start = (item: Item, dates: Dates, confirmFirst = false) => {
    if (action.busy || plan) { setNotice("Wait for the current change to finish."); return; }
    if (!editing) origin.current = trigger();
    void action.run(async () => {
      setNotice("");
      setApplied(undefined);
      const next = await preview(item, dates);
      setEditing(undefined);
      if (next.changes.length === 0 && next.conflicts.length === 0) { setNotice("No dates changed."); return; }
      if (!confirmFirst && next.conflicts.length === 0 && next.changes.every((c) => c.issue.id === item.id)) await apply(item, next.token);
      else setPlan({ item, dates, preview: next });
    });
  };
  const confirm = () => void action.run(async () => {
    if (!plan) return;
    try {
      await apply(plan.item, plan.preview.token);
    } catch (error) {
      const code = problemCode(error);
      if (code !== "reschedule_plan_stale" && code !== "reschedule_plan_invalid") throw error;
      setPlan({ ...plan, refused: code === "reschedule_plan_stale" ? "stale" : "invalid" });
      await refresh();
    }
  });
  const retry = () => void action.run(async () => {
    if (!plan) return;
    const next = { ...plan, preview: await preview(plan.item, plan.dates) };
    delete next.refused;
    setPlan(next);
  });

  const dialog = plan && <Dialog title={`Reschedule ${plan.item.key}`} returnFocus={() => origin.current} onClose={() => { setPlan(undefined); }}>
    <RescheduleBody preview={plan.preview} />
    {plan.refused && <div className="notice error" role="alert">
      <p>{plan.refused === "stale" ? "Some of these issues changed after the preview, so nothing was applied." : "This preview expired or was already used, so nothing was applied. Preview again."}</p>
      {/* Outlined: the footer's Apply stays the dialog's one filled button (Von Restorff). */}
      <button type="button" className="secondary" onClick={retry} disabled={action.busy} aria-busy={action.busy || undefined}>Preview again</button>
    </div>}
    <Alert>{action.error}</Alert>
    <DialogActions>
      <button type="button" data-autofocus onClick={confirm} disabled={action.busy || Boolean(plan.refused)}>Apply {counted(plan.preview.changes.length, "change")}</button>
    </DialogActions>
  </Dialog>;
  const status = <>
    <p role="status" className={notice ? "notice" : "visually-hidden"}>{notice}</p>
    {!plan && !editing && <Alert>{action.error}</Alert>}
    {dialog}
    {editing && <DatesDialog item={editing} action={action} returnFocus={() => origin.current} onClose={() => { setEditing(undefined); }}
      onSubmit={(dates) => { start(editing, dates, true); }} />}
  </>;
  const edit = (item: Item) => { origin.current = trigger(); action.clear(); setEditing(item); };
  return { start, edit, notify: setNotice, busy: action.busy || Boolean(plan), status };
}

function RescheduleBody({ preview }: { preview: Preview }) {
  return <>
    {preview.changes.length > 0 ? <table className="issues">
      <caption>Changes</caption>
      <thead><tr><th scope="col">Issue</th><th scope="col">Now</th><th scope="col">After</th></tr></thead>
      <tbody>{preview.changes.map((c) => <tr key={c.issue.id}>
        <th scope="row"><code>{c.issue.key}</code> {c.issue.title}</th>
        <td>{datesText({ startDate: c.oldStartDate, dueDate: c.oldDueDate })}</td><td>{datesText(c)}</td>
      </tr>)}</tbody>
    </table> : <p>No issue changes.</p>}
    {preview.conflicts.length > 0 && <table className="issues">
      <caption>Not moved</caption>
      <thead><tr><th scope="col">Issue</th><th scope="col">Reason</th></tr></thead>
      <tbody>{preview.conflicts.map((c) => <tr key={`${c.issue.id}:${c.reason}`}>
        <th scope="row"><code>{c.issue.key}</code> {c.issue.title}</th><td>{reasonLabel[c.reason]}</td>
      </tr>)}</tbody>
    </table>}
  </>;
}

/**
 * Keyboard path for every date change: two typed dates ("fri", "+3d", "12/31", ISO: Postel's law), then the same preview.
 * `Form` reads them with `data-normalise="date"` and sends YYYY-MM-DD.
 */
function DatesDialog({ item, action, returnFocus, onClose, onSubmit }: {
  item: Item; action: Action; returnFocus: () => Element | undefined; onClose: () => void; onSubmit: (dates: Dates) => void;
}) {
  return <Dialog title={`Dates for ${item.key}`} returnFocus={returnFocus} onClose={onClose}>
    <Form action={action} submit={(fields) => {
      const dates: Dates = { ...(val(fields, "startDate") && { startDate: val(fields, "startDate") }), ...(val(fields, "dueDate") && { dueDate: val(fields, "dueDate") }) };
      if (!dates.startDate && !dates.dueDate) { action.fail("Choose a start or a due date.", "startDate"); return; }
      onSubmit(dates);
    }}>
      <p className="instruction">{item.title}</p>
      <div className="row">
        <label className="field"><span>Start date</span><input type="text" name="startDate" data-normalise="date" autoComplete="off" spellCheck={false}
          placeholder="e.g. next mon" defaultValue={item.startDate} aria-describedby="dates-hint" data-autofocus /></label>
        <label className="field"><span>Due date</span><input type="text" name="dueDate" data-normalise="date" autoComplete="off" spellCheck={false}
          placeholder="e.g. 12/31 or +2w" defaultValue={item.dueDate} aria-describedby="dates-hint" /></label>
      </div>
      <p id="dates-hint" className="hint">Dates as 2026-12-31, 12/31, fri or +2w; up to {formatDay(MAX_DAY)}. Leave one empty to keep it unset.</p>
      <p className="instruction">Issues this one blocks may move too; you’ll see every change before it’s applied.</p>
      <FormError />
      <DialogActions><button type="submit">Preview changes</button></DialogActions>
    </Form>
  </Dialog>;
}

/**
 * The calendar's and timeline's one toolbar row: Previous · Today · Next, the period shown, then the zoom or "Show" choice.
 * Previous and Next are icon buttons with those names, so the row fits a folded phone with the period beside them.
 */
function PeriodNav({ label, short, waiting, onStep, onToday, children }: {
  label: string; /** The period on a phone, where the row has no room for more. */ short: string;
  /** The last period's issues are still drawn, dimmed, while this one's load (R05-10). */ waiting: boolean;
  onStep: (by: number) => void; onToday: () => void; children: ReactNode;
}) {
  return <div className="schedule-bar">
    <div className="schedule-step">
      <button type="button" className="secondary icon-only" aria-label="Previous" {...tip("Previous")} onClick={() => { onStep(-1); }}><ChevronLeft /></button>
      <button type="button" className="secondary schedule-today" onClick={onToday}>Today</button>
      <button type="button" className="secondary icon-only" aria-label="Next" {...tip("Next")} onClick={() => { onStep(1); }}><ChevronRight /></button>
    </div>
    <h3 aria-live="polite"><span className="period-long">{label}</span><span className="period-short">{short}</span></h3>
    {waiting && <span className="spinner schedule-wait" aria-hidden="true" />}
    {children}
  </div>;
}

/** The help line under the toolbar: one sentence for a mouse and keyboard, another for touch (only one shows). */
const Hint = ({ id, fine, touch }: { id?: string; fine: string; touch: string }) =>
  <p id={id} className="instruction schedule-hint"><span className="hint-fine">{fine}</span><span className="hint-touch">{touch}</span></p>;

/**
 * True while `element` is at most `rem` root ems wide, kept up to date as it resizes. The calendar measures instead of
 * relying on a container query alone because a narrow calendar renders different markup (an agenda list, not the grid
 * table): hiding one of two copies with CSS would still put every day and issue link in the page twice. It is measured
 * when the element attaches, before the first paint, so a phone never flashes the grid.
 */
function useNarrow(rem: number) {
  const [narrow, setNarrow] = useState(false);
  const observer = useRef<ResizeObserver>(undefined);
  const now = useRef<() => void>(undefined);
  const ref = useCallback((element: HTMLElement | null) => {
    observer.current?.disconnect();
    if (!element) return;
    const measure = () => {
      const root = Number.parseFloat(getComputedStyle(document.documentElement).fontSize) || 16;
      setNarrow(element.clientWidth <= rem * root);
    };
    observer.current = new ResizeObserver(() => { flushSync(measure); });
    observer.current.observe(element);
    measure();
    now.current = measure;
  }, [rem]);
  // Made off screen (keep.tsx) it has its size only now, and would be the agenda first.
  const on = useOnScreen();
  useLayoutEffect(() => { if (on) now.current?.(); }, [on]);
  return [narrow, ref] as const;
}

/** An issue's status before its key: the icon, with the category's name for a screen reader. */
const StatusMark = ({ item }: { item: Item }) =>
  <span className={`row-status status-${item.statusCategory}`}><StatusIcon category={item.statusCategory} /><span className="visually-hidden">{categoryLabel[item.statusCategory]}</span></span>;

const MilestoneRow = ({ name }: { name: string }) =>
  <li className="agenda-row agenda-milestone"><span className="agenda-diamond" aria-hidden="true">◆</span> Milestone: {name}</li>;

/** One issue of a day, in the agenda and in the panel under the month: its link, `mark` at the end, then its "Change dates" button. */
function DayRow({ item, mark, link, onDates }: { item: Item; mark: string; link: ReturnType<ReturnType<typeof useOpen>>; onDates: ((from: HTMLElement) => void) | undefined }) {
  return <li className={closed(item) ? "agenda-row closed" : "agenda-row"}>
    <a className="agenda-link" {...link}>
      <StatusMark item={item} />
      <code>{item.key}</code>
      <span className="agenda-title" {...cut(item.title)}>{item.title}</span>
      <span className="agenda-mark">{mark}</span>
    </a>
    {onDates && <button type="button" className="quiet icon-only agenda-dates" aria-label={`Change dates for ${item.key}`} {...tip("Change dates")}
      onClick={(event) => { onDates(event.currentTarget); }}><CalendarIcon /></button>}
  </li>;
}

export const markLabel: Record<AgendaMark, string> = { start: "Starts", due: "Due", both: "Starts and due", ongoing: "Continues" };

const keySteps: Record<string, (day: string) => string> = {
  ArrowLeft: (day) => addDays(day, -1), ArrowRight: (day) => addDays(day, 1),
  ArrowUp: (day) => addDays(day, -7), ArrowDown: (day) => addDays(day, 7),
  Home: weekStart, End: (day) => addDays(weekStart(day), 6),
};

/** Month or week calendar of a saved view's dated issues and milestones. */
export function Calendar({ view }: { view: SavedView }) {
  const [mode, setMode] = usePreference("calendar-mode", "month");
  const period: CalendarMode = mode === "week" ? "week" : "month";
  const [selected, setSelected] = useState(() => dateAfter(0));
  // The month or week on screen. A click on a greyed day of the next or last month shows that day below and keeps the
  // month (P09-019); every other way to a day goes to its month.
  const [anchor, setAnchor] = useState(selected);
  const goTo = (day: string) => { setSelected(day); setAnchor(day); };
  const [page] = useState(monthPager);
  const range = calendarRange(period, anchor);
  const schedule = useSchedule(view.id, range);
  const s = schedule.data;
  const grid = useRef<HTMLTableElement>(null);
  // Under 46rem (a phone, or an unfolded one in portrait) the grid's seven columns are at most 90px each, too narrow for an
  // issue's key and title: the period is shown as an agenda of days instead (P09-005). A phone on its side is wide enough
  // but shows a week and a third of the grid, so a short touch screen gets the agenda too (R05-37).
  const [slim, measure] = useNarrow(46);
  const low = useMedia("(max-height: 500px) and (pointer: coarse)");
  const narrow = slim || low;
  const list = useRef<HTMLOListElement>(null);
  // The agenda's "Change dates" button that opened the Dates dialog, so focus goes back to it after the change.
  const trigger = useRef<HTMLElement>(null);
  const toToday = useRef(false);
  const movable = useMovable();
  const reschedule = useReschedule(() => {
    if (!narrow) grid.current?.querySelector<HTMLElement>(`[data-day="${selected}"]`)?.focus();
    else if (trigger.current?.isConnected) trigger.current.focus();
  });
  const open = useOpen();
  const moved = useRef(false);
  useEffect(() => {
    if (!moved.current) return;
    moved.current = false;
    grid.current?.querySelector<HTMLElement>(`[data-day="${selected}"]`)?.focus();
  }, [selected]);

  const days = dayList(range.from, range.to);
  const onDay = new Map<string, Item[]>();
  for (const item of s?.issues ?? []) {
    const occupied = span(item);
    if (!occupied) continue;
    for (const day of dayList(occupied.from < range.from ? range.from : occupied.from, occupied.to > range.to ? range.to : occupied.to)) {
      onDay.set(day, [...onDay.get(day) ?? [], item]);
    }
  }
  const milestonesOn = (day: string) => (s?.milestones ?? []).filter((m) => milestoneDay(m) === day);
  // One-day items come before long ones, which would otherwise take a line of every day they pass (P09-020).
  const length = (item: Item) => { const occupied = span(item); return occupied ? daysBetween(occupied.from, occupied.to) : 0; };
  for (const [day, items] of onDay) onDay.set(day, items.toSorted((a, b) => length(a) - length(b)));
  const month = anchor.slice(0, 7);
  const today = dateAfter(0);
  const selectedItems = onDay.get(selected) ?? [];
  const waiting = schedule.isPlaceholderData;
  const stale = waiting ? " stale" : "";
  // The agenda lists the month itself (or the week), not the grid's leading and trailing days of other months.
  const shown = timelineRange(period, anchor);
  // While the next period loads the agenda keeps the days of the one it has issues for, rather than none of the new one's.
  const listed = waiting && s ? timelineRange(zoomOf(s), addDays(s.from, Math.floor(daysBetween(s.from, s.to) / 2))) : shown;
  const milestoneDays = (s?.milestones ?? []).flatMap((m) => milestoneDay(m) ?? []);
  const agendaDays = narrow && s ? agenda(s.issues, listed, today, milestoneDays) : [];
  const agendaEmpty = agendaDays.every((d) => d.entries.length === 0 && milestonesOn(d.day).length === 0);
  useEffect(() => {
    // "Today" in the agenda brings today's day into view (the grid always shows the whole month).
    if (!narrow || !toToday.current || !s) return;
    toToday.current = false;
    list.current?.querySelector(`[data-agenda-day="${today}"]`)?.scrollIntoView({ block: "start" });
  });
  const keyboard = (event: KeyboardEvent, day: string) => {
    const paged = { PageUp: -1, PageDown: 1 }[event.key];
    const next = paged ? page(day, paged) : keySteps[event.key]?.(day);
    if (!next) return;
    event.preventDefault();
    moved.current = true;
    goTo(next);
  };

  return <section aria-labelledby="calendar-title" className="schedule" ref={measure}>
    {/* The page header names the view and the mode; this heading stays for the outline and names the grid. */}
    <h2 id="calendar-title" className="visually-hidden">{view.name} · Calendar</h2>
    <PeriodNav label={period === "month" ? formatDay(anchor, { month: "long", year: "numeric" }) : formatDayRange(shown.from, shown.to, rangeFormat.week)}
      short={period === "month" ? formatDay(anchor, { month: "short", year: "numeric" }) : shortWeek(shown)} waiting={waiting}
      onStep={(by) => { goTo(step(period, anchor, by)); }} onToday={() => { toToday.current = true; goTo(today); }}>
      <label className="switcher"><span className="switcher-label">Show</span><select value={period} onChange={(event) => { setMode(event.target.value); }}>
        <option value="month">Month</option><option value="week">Week</option>
      </select></label>
    </PeriodNav>
    {narrow
      ? <Hint id="calendar-help" fine="Days with issues, in order. Choose an issue to open it, or its calendar button to change its dates."
        touch="Days with issues, in order. Tap an issue to open it, or its calendar button to change its dates." />
      : <Hint id="calendar-help" fine="Arrow keys move between days, Page Up and Page Down between months. Drag an issue to another day, or choose a day and change its dates below."
        touch="Tap a day’s number to list its issues below and change their dates." />}
    {s && <ScheduleFlags schedule={s} />}
    {schedule.error && <LoadFailed what="The calendar" error={schedule.error} busy={schedule.isFetching} onRetry={() => schedule.refetch()} />}
    {/* A month's grid of days while it loads (Doherty threshold): the calendar lands where its outline stood. */}
    {!s && !schedule.error && (narrow ? <SkeletonList label="Loading calendar…" rows={6} /> : <SkeletonTable label="Loading calendar…" columns={7} rows={5} />)}
    {reschedule.status}
    {/* Nothing of the period is drawn before its issues are known: an empty month would claim there are none (R05-1, R05-9). */}
    {s && (narrow ? agendaEmpty
      ? <p className={`muted agenda-empty${stale}`}>No issues between {formatDay(listed.from, { day: "numeric", month: "short" })} and {formatDay(listed.to, { day: "numeric", month: "short", year: "numeric" })}.</p>
      : <ol className={`agenda${stale}`} ref={list} role="list" aria-label={`${view.name} · Agenda`} aria-busy={schedule.isFetching || reschedule.busy}>
        {agendaDays.map(({ day, entries }) => <li key={day} className="agenda-day" data-agenda-day={day}>
          <h3 className="agenda-date" aria-current={day === today ? "date" : undefined}>
            {formatDay(day, { weekday: "short", day: "numeric", month: "short" })}
            {day === today && <span className="agenda-today"><CalendarIcon /> Today</span>}
          </h3>
          <ul className="agenda-items">
            {milestonesOn(day).map((m) => <MilestoneRow key={m.id} name={m.name} />)}
            {entries.length === 0 && milestonesOn(day).length === 0 && <li className="agenda-row agenda-none">No issues on this day.</li>}
            {entries.map(({ item, mark }) => <DayRow key={item.id} item={item} mark={markLabel[mark]} link={open(item)}
              onDates={movable(item) ? (from) => { trigger.current = from; reschedule.edit(item); } : undefined} />)}
          </ul>
        </li>)}
      </ol>
    : <>
    <table className={`calendar${stale}`} ref={grid} aria-labelledby="calendar-title" aria-busy={schedule.isFetching || reschedule.busy}>
      <thead><tr>{days.slice(0, 7).map((day) => <th key={day} scope="col">{formatDay(day, { weekday: "short" })}</th>)}</tr></thead>
      <tbody>{Array.from({ length: days.length / 7 }, (_, week) => <tr key={week}>{days.slice(week * 7, week * 7 + 7).map((day) => {
        const items = onDay.get(day) ?? [];
        const marks = milestonesOn(day);
        return <td key={day} className={day.startsWith(month) || period === "week" ? undefined : "outside"}
          onDragOver={(event) => { event.preventDefault(); }}
          onDrop={(event) => {
            event.preventDefault();
            const [id, from] = event.dataTransfer.getData("text/plain").split("|");
            const item = s.issues.find((i) => i.id === id);
            if (item && from && from !== day) reschedule.start(item, shift(item, daysBetween(from, day)));
          }}>
          <button type="button" className="day" data-day={day} tabIndex={day === selected ? 0 : -1} aria-pressed={day === selected}
            aria-current={day === today ? "date" : undefined} aria-describedby="calendar-help"
            aria-label={`${longDate(day)}, ${issueCount(items.length)}${marks.length ? `, ${counted(marks.length, "milestone")}` : ""}`}
            onClick={() => { setSelected(day); }} onKeyDown={(event) => { keyboard(event, day); }}><span>{Number(day.slice(8))}</span></button>
          <ul className="chips-day">
            {marks.map((m) => <li key={m.id} className="milestone" {...cut(m.name)}>◆ {m.name}</li>)}
            {items.slice(0, DAY_CHIPS).map((item) => <li key={item.id} className={closed(item) ? "day-chip closed" : "day-chip"} draggable={movable(item) && !closed(item)} {...cut(`${item.key} ${item.title}`)}
              onDragStart={(event) => { event.dataTransfer.setData("text/plain", `${item.id}|${day}`); event.dataTransfer.effectAllowed = "move"; }}>
              <a tabIndex={-1} draggable={false} {...open(item)}>{item.key} {item.title}</a>
            </li>)}
            {/* A busy day shows its first few issues and a count; the day's panel below lists them all (A15-3). */}
            {items.length > DAY_CHIPS && <li className="day-more"><button type="button" className="link" tabIndex={-1}
              onClick={() => { setSelected(day); document.getElementById("day-title")?.scrollIntoView({ block: "nearest" }); }}
              aria-label={`${String(items.length - DAY_CHIPS)} more on ${longDate(day)}`} {...tip(`${String(items.length - DAY_CHIPS)} more`)}>+{items.length - DAY_CHIPS}</button></li>}
          </ul>
        </td>;
      })}</tr>)}</tbody>
    </table>
    <section aria-labelledby="day-title" className={`panel${stale}`}>
      <h3 id="day-title">{longDate(selected)}</h3>
      {selectedItems.length === 0 && milestonesOn(selected).length === 0 ? <p className="muted">No issues on this day.</p> :
        <ul className="agenda-items day-list">
          {milestonesOn(selected).map((m) => <MilestoneRow key={m.id} name={m.name} />)}
          {selectedItems.map((item) => <DayRow key={item.id} item={item} mark={datesText(item)} link={open(item)}
            onDates={movable(item) ? () => { reschedule.edit(item); } : undefined} />)}
        </ul>}
    </section>
    </>)}
  </section>;
}

/** Day width before the timeline is measured; then a day takes its share of the free width, within these bounds (below the least, the timeline scrolls inside itself). */
const dayWidth: Record<Zoom, number> = { week: 96, month: 32, quarter: 10 };
const dayBounds: Record<Zoom, [number, number]> = { week: [24, 144], month: [6, 48], quarter: [2, 16] };
const rangeFormat: Record<Zoom, Intl.DateTimeFormatOptions> = {
  week: { day: "numeric", month: "short", year: "numeric" }, month: { month: "long", year: "numeric" }, quarter: { month: "short", year: "numeric" },
};

/** A week for a phone's toolbar: "Dec 21 – 27"; "Dec 28 – Jan 3" over a new year too, where a range alone would name both years. */
function shortWeek({ from, to }: Range) {
  const day = { day: "numeric", month: "short" } as const;
  return from.slice(0, 4) === to.slice(0, 4) ? formatDayRange(from, to, day) : `${formatDay(from, day)} – ${formatDay(to, day)}`;
}

/** The width the timeline's track may take: the timeline's own width less its label column, kept up to date. */
function useTrackRoom() {
  const [room, setRoom] = useState(0);
  const observer = useRef<ResizeObserver>(undefined);
  const now = useRef<() => void>(undefined);
  const ref = useCallback((element: HTMLDivElement | null) => {
    observer.current?.disconnect();
    if (!element) return;
    const measure = () => {
      const label = element.querySelector<HTMLElement>(".timeline-label");
      setRoom(Math.max(0, element.clientWidth - (label?.offsetWidth ?? 0)));
    };
    observer.current = new ResizeObserver(() => { flushSync(measure); });
    observer.current.observe(element);
    measure();
    now.current = measure;
  }, []);
  const on = useOnScreen();
  useLayoutEffect(() => { if (on) now.current?.(); }, [on]);
  return [room, ref] as const;
}
const ROW = 44;
type Drag = { id: string; edge: "move" | "start" | "due"; x: number; days: number };

/** Gantt-style timeline: one row per issue, bars from start to due, `blocks` arrows and milestone markers. */
export function Timeline({ view }: { view: SavedView }) {
  const [zoomPreference, setZoom] = usePreference("timeline-zoom", "month");
  const zoom: Zoom = zoomPreference === "week" || zoomPreference === "quarter" ? zoomPreference : "month";
  const [anchor, setAnchor] = useState(() => dateAfter(0));
  const wanted = timelineRange(zoom, anchor);
  const schedule = useSchedule(view.id, wanted);
  const s = schedule.data;
  // While the next period loads, the last one's issues stay on their own axis, dimmed: cut against the new one the bars
  // would jump twice (R05-10).
  const waiting = schedule.isPlaceholderData;
  const stale = waiting ? " stale" : "";
  const range = waiting && s ? { from: s.from, to: s.to } : wanted;
  const rowsRef = useRef<HTMLOListElement>(null);
  const movable = useMovable();
  const reschedule = useReschedule((item) => { rowsRef.current?.querySelector<HTMLElement>(`[data-dates="${item.id}"]`)?.focus(); });
  const open = useOpen();
  const route = useRoute();
  const [drag, setDrag] = useState<Drag>();
  const [room, trackRef] = useTrackRoom();
  const days = dayList(range.from, range.to);
  // The whole period fits the free width when it can, so the axis runs from the first day to the last (it stopped at the 11th).
  const drawn = zoomOf(range);
  const [least, most] = dayBounds[drawn];
  const px = room > 0 ? Math.min(most, Math.max(least, Math.floor(room / days.length * 100) / 100)) : dayWidth[drawn];
  const width = days.length * px;
  const rows = (s?.issues ?? []).filter((item) => span(item));
  const row = new Map(rows.map((item, at) => [item.id, at]));
  const datesOf = (item: Item) => {
    if (drag?.id !== item.id) return item;
    return drag.edge === "move" ? shift(item, drag.days) : resize(item, drag.edge, drag.days);
  };
  /** A bar cut to the period: an issue running past either end stops at that edge, square there and without that end's handle. */
  const bar = (item: Item) => {
    const occupied = span(datesOf(item));
    if (!occupied) return { left: 0, width: 0, cutStart: false, cutEnd: false };
    const start = daysBetween(range.from, occupied.from);
    const end = daysBetween(range.from, occupied.to) + 1;
    const from = Math.max(0, start);
    const to = Math.min(days.length, end);
    return { left: from * px, width: Math.max(0, to - from) * px, cutStart: start < 0, cutEnd: end > days.length };
  };
  const today = dateAfter(0);
  // A milestone's diamond and line only inside the period: one outside it widened the scroll past the axis.
  const inRange = (day: string | undefined): day is string => day !== undefined && day >= range.from && day <= range.to;
  const keyOf = new Map(rows.map((item) => [item.id, item.key]));
  const blocks = (item: Item) => (s?.dependencies ?? []).filter((d) => d.fromIssueId === item.id).map((d) => keyOf.get(d.toIssueId)).filter(Boolean);

  const down = (event: PointerEvent<HTMLElement>, item: Item) => {
    if (event.button !== 0 || !movable(item)) return;
    // Touch has no hover to find "Dates": tapping a bar opens it there, even for a closed issue that cannot be dragged.
    if (closed(item)) { if (event.pointerType !== "mouse") reschedule.edit(item); return; }
    if (reschedule.busy) { reschedule.notify("Wait for the current change to finish."); return; }
    event.currentTarget.setPointerCapture(event.pointerId);
    const edge = (event.target as HTMLElement).dataset.edge;
    setDrag({ id: item.id, edge: edge === "start" || edge === "due" ? edge : "move", x: event.clientX, days: 0 });
  };
  const moveTo = (event: PointerEvent) => {
    if (!drag) return;
    const dx = event.clientX - drag.x;
    // A finger wobbles a few pixels in a tap, more than a day is wide on a phone: under 10px it is still a tap.
    setDrag({ ...drag, days: event.pointerType !== "mouse" && Math.abs(dx) < 10 ? 0 : Math.round(dx / px) });
  };
  const up = (event: PointerEvent, item: Item) => {
    if (!drag) return;
    setDrag(undefined);
    if (drag.days === 0) {
      // A click opens the issue (its label does too); a tap opens the issue's dates, the touch path to "Dates".
      if (event.pointerType !== "mouse") reschedule.edit(item);
      else if (drag.edge === "move") navigate({ ...route, issue: item.key });
      return;
    }
    reschedule.start(item, drag.edge === "move" ? shift(item, drag.days) : resize(item, drag.edge, drag.days));
  };

  return <section aria-labelledby="timeline-title" className="schedule">
    <h2 id="timeline-title" className="visually-hidden">{view.name} · Timeline</h2>
    <PeriodNav label={zoom === "month" ? formatDay(wanted.from, rangeFormat.month) : formatDayRange(wanted.from, wanted.to, rangeFormat[zoom])}
      short={zoom === "month" ? formatDay(wanted.from, { month: "short", year: "numeric" }) : zoom === "week" ? shortWeek(wanted) : formatDayRange(wanted.from, wanted.to, { month: "short" })}
      waiting={waiting} onStep={(by) => { setAnchor(step(zoom, anchor, by)); }} onToday={() => { setAnchor(dateAfter(0)); }}>
      <label className="switcher"><span className="switcher-label">Zoom</span><select value={zoom} onChange={(event) => { setZoom(event.target.value); }}>
        <option value="week">Week</option><option value="month">Month</option><option value="quarter">Quarter</option>
      </select></label>
    </PeriodNav>
    <Hint fine="Drag a bar to move an issue, or its ends to change the start or due date. To type dates, point at a row or Tab to it and choose “Dates”."
      touch="Tap a bar to change its dates, or drag it to move the issue." />
    {s && <ScheduleFlags schedule={s} />}
    {schedule.error && <LoadFailed what="The timeline" error={schedule.error} busy={schedule.isFetching} onRetry={() => schedule.refetch()} />}
    {!s && !schedule.error && <SkeletonList label="Loading timeline…" rows={6} />}
    {reschedule.status}
    {s && rows.length === 0 && <EmptyState icon="today" title="No dated issues in this period." className={stale.trim() || undefined}
      action={(today < wanted.from || today > wanted.to) && <button type="button" className="secondary" onClick={(event) => {
        // This button goes with the empty state; the toolbar's Today does the same and stays.
        event.currentTarget.closest(".schedule")?.querySelector<HTMLElement>(".schedule-today")?.focus();
        setAnchor(today);
      }}>Today</button>}>
      An issue shows here once it has a start or a due date.
    </EmptyState>}
    {rows.length > 0 && <div className={`timeline${stale}`} ref={trackRef} style={{ "--track": `${String(width)}px`, "--timeline-row": `${String(ROW)}px` } as CSSProperties} aria-busy={schedule.isFetching || reschedule.busy}>
      <div className="timeline-row timeline-head" aria-hidden="true">
        <div className="timeline-label">Issue</div>
        <div className="timeline-track">
          {days.map((day, at) => at > 0 && day.endsWith("-01") && <span key={day} className="month-line" style={{ left: at * px }} />)}
          {axisTicks(range, px, today).map((tick) => <span key={tick.day} className={`tick${tick.centred ? " centred" : ""}${tick.today ? " today" : ""}`}
            style={{ left: tick.left, width: tick.width }}>{tick.text}</span>)}
          {s?.milestones.map((m) => { const day = milestoneDay(m); return inRange(day) && <span key={m.id} className="milestone-mark" style={{ left: daysBetween(range.from, day) * px + px / 2 }} {...tip(m.name)}>◆</span>; })}
        </div>
      </div>
      {/* The today line, the milestones' lines and the arrows come before the rows, so the bars and their keys are drawn over them. */}
      {inRange(today) && <div className="today-line" style={{ insetInlineStart: `calc(var(--label) + ${String(daysBetween(range.from, today) * px + px / 2)}px)` }} />}
      <svg className="timeline-links" width={width} height={rows.length * ROW} aria-hidden="true">
        <defs><marker id="arrow" viewBox="0 0 8 8" refX="7" refY="4" markerWidth="8" markerHeight="8" orient="auto"><path d="M0 0 8 4 0 8z" /></marker></defs>
        {s?.milestones.map((m) => { const day = milestoneDay(m); return inRange(day) && <line key={m.id} className="milestone-line" x1={daysBetween(range.from, day) * px + px / 2} x2={daysBetween(range.from, day) * px + px / 2} y1={0} y2={rows.length * ROW} />; })}
        {s?.dependencies.map((d) => {
          const from = rows.find((item) => item.id === d.fromIssueId);
          const to = rows.find((item) => item.id === d.toIssueId);
          if (!from || !to) return null;
          const a = bar(from);
          const b = bar(to);
          const y1 = (row.get(from.id) ?? 0) * ROW + ROW / 2;
          const y2 = (row.get(to.id) ?? 0) * ROW + ROW / 2;
          const x1 = a.left + a.width;
          // The arrow turns down in the gap before the blocked bar and its head stops at the bar's edge, not under it (P09-021).
          // Where the next bar starts too soon for that, the arrow comes down onto its top or bottom edge.
          if (b.left - x1 < 14) {
            const x = Math.max(b.left + 6, Math.min(x1 + 6, b.left + b.width - 6));
            return <path key={`${d.fromIssueId}:${d.toIssueId}`} d={`M${String(x1)} ${String(y1)} H${String(x)} V${String(y2 + (y2 > y1 ? -1 : 1) * (ROW / 2 - 8))}`} markerEnd="url(#arrow)" />;
          }
          return <path key={`${d.fromIssueId}:${d.toIssueId}`} d={`M${String(x1)} ${String(y1)} h6 V${String(y2)} H${String(b.left - 1)}`} markerEnd="url(#arrow)" />;
        })}
      </svg>
      <ol className="timeline-rows" ref={rowsRef}>
        {rows.map((item) => {
          const geometry = bar(item);
          const dates = datesOf(item);
          const dragged = drag?.id === item.id ? drag : undefined;
          const others = blocks(item);
          return <li key={item.id} className={closed(item) ? "timeline-row closed" : "timeline-row"}>
            <div className="timeline-label">
              <StatusMark item={item} />
              <a {...open(item)} {...cut(`${item.key} ${item.title}`)}><code>{item.key}</code> {item.title}</a>
              <span className="visually-hidden">{datesText(dates)}{others.length > 0 && `, blocks ${others.join(", ")}`}</span>
              {/* Out of sight until pointed at or focused, so the bars keep the row's width; a tap on the bar is the touch path. */}
              {movable(item) && <button type="button" className="quiet timeline-dates" aria-label={`Dates for ${item.key}`} data-dates={item.id} {...tip("Dates")}
                onClick={() => { reschedule.edit(item); }}><CalendarIcon /></button>}
            </div>
            <div className="timeline-track">
              <div className={`bar${closed(item) ? " closed" : ""}${movable(item) ? "" : " fixed"}${geometry.cutStart ? " cut-start" : ""}${geometry.cutEnd ? " cut-end" : ""}${dragged ? dragged.edge === "move" ? " dragging" : " dragging resizing" : ""}`} data-issue={item.key}
                style={{ left: geometry.left, width: geometry.width }} aria-hidden="true"
                onPointerDown={(event) => { down(event, item); }} onPointerMove={moveTo} onPointerUp={(event) => { up(event, item); }} onPointerCancel={() => { setDrag(undefined); }}
                // Nothing to drag here: a press on the bar opens the issue, as its label does.
                onClick={movable(item) ? undefined : () => { navigate({ ...route, issue: item.key }); }}>
                <span className="handle" data-edge="start" />
                <span className="bar-text">{"\u200B"}<span>{item.key}</span></span>
                <span className="handle" data-edge="due" />
                {/* The dates a drop would set, at the bar's end nearest the middle of the axis, so they never widen it. */}
                {dragged && dragged.days !== 0 && <span className={geometry.left + geometry.width / 2 > width / 2 ? "bar-dates end" : "bar-dates"}>{datesText(dates)}</span>}
              </div>
            </div>
          </li>;
        })}
      </ol>
    </div>}
    {s && s.milestones.length > 0 && <section aria-labelledby="milestones-title" className={stale.trim() || undefined}>
      <h3 id="milestones-title">Milestones in this period</h3>
      <ul>{s.milestones.map((m) => <li key={m.id}>{m.name}: {datesText({ startDate: m.startDate, dueDate: m.targetDate }, "Target")}</li>)}</ul>
    </section>}
  </section>;
}
