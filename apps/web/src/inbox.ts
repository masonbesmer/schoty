import { dayIn, formatDateTime, fromZonedInput, toZonedInput, today } from "./time.ts";
import { parseDateTime } from "./typedDate.ts";
import { parseDate } from "./ux/forgiving.ts";

/**
 * Notifications grouped for the inbox (A17-13): a run of `least` or more in a row by the same person, of the same kind,
 * each within `within` milliseconds of the run's first (an import or a bulk edit), is one group; the rest stay alone.
 * The order is kept (newest first, as listed).
 */
export function groupNotifications<T extends { actorId: string; kind: string; createdAt: string }>(items: T[], within = 5 * 60_000, least = 3): T[][] {
  const runs: T[][] = [];
  for (const item of items) {
    const run = runs.at(-1);
    const first = run?.[0];
    if (run && first && first.actorId === item.actorId && first.kind === item.kind
      && Math.abs(Date.parse(first.createdAt) - Date.parse(item.createdAt)) <= within) run.push(item);
    else runs.push([item]);
  }
  return runs.flatMap((run) => run.length >= least ? [run] : run.map((item) => [item]));
}

/** A run's issues in order, each once: its unread notification stands for it when it has one, else its newest. */
export function distinctIssues<T extends { issueId: string; readAt?: string | undefined }>(group: T[]): T[] {
  const issues = new Map<string, T>();
  for (const item of group) {
    const kept = issues.get(item.issueId);
    if (!kept || (kept.readAt && !item.readAt)) issues.set(item.issueId, item);
  }
  return [...issues.values()];
}

/**
 * Notifications marked read or unread at once, before the server answers (Doherty threshold, Flow): `ids` take the new state;
 * in a list of unread ones only (`unreadOnly`), those marked read leave it. The first page's counts follow, so the summary agrees.
 */
export function markInPages<P extends { items: { id: string; readAt?: string | undefined }[]; unreadCount: number; kindUnreadCount?: number | undefined }>(
  pages: P[], ids: ReadonlySet<string>, read: boolean, unreadOnly: boolean, now: string,
): P[] {
  type Item = P["items"][number];
  const changed = pages.flatMap((page) => page.items).filter((item) => ids.has(item.id) && Boolean(item.readAt) !== read).length;
  const delta = read ? -changed : changed;
  return pages.map((page, at) => {
    const items = page.items.flatMap((item): Item[] => {
      if (!ids.has(item.id)) return [item];
      if (read && unreadOnly) return [];
      const rest = { ...item };
      delete rest.readAt;
      return [read ? { ...rest, readAt: now } : rest];
    });
    if (at !== 0) return { ...page, items };
    return { ...page, items, unreadCount: Math.max(0, page.unreadCount + delta),
      ...(page.kindUnreadCount !== undefined && { kindUnreadCount: Math.max(0, page.kindUnreadCount + delta) }) };
  });
}

/**
 * Notifications that leave the list shown (snoozed, Done, or moved back to the inbox from Snoozed or Archived), before the
 * server answers (Doherty threshold): they go from every page, and the first page's total follows. Leaving the inbox
 * (`inbox`), an unread one leaves its counts too.
 */
export function leavePages<P extends { items: { id: string; readAt?: string | undefined }[]; unreadCount: number; kindUnreadCount?: number | undefined; total?: number | undefined }>(
  pages: P[], ids: ReadonlySet<string>, inbox: boolean,
): P[] {
  const gone = pages.flatMap((page) => page.items).filter((item) => ids.has(item.id));
  const unread = inbox ? gone.filter((item) => !item.readAt).length : 0;
  return pages.map((page, at) => {
    const items = page.items.filter((item) => !ids.has(item.id));
    if (at !== 0) return { ...page, items };
    return { ...page, items, unreadCount: Math.max(0, page.unreadCount - unread),
      ...(page.kindUnreadCount !== undefined && { kindUnreadCount: Math.max(0, page.kindUnreadCount - unread) }),
      ...(page.total !== undefined && { total: Math.max(0, page.total - gone.length) }) };
  });
}

/**
 * Where notifications were before a snooze, Done or move, as the changes that put them back (Undo, ADR 0212): archived, snoozed
 * until their own time while it is still to come, or in the inbox. Their read state was not touched, so it needs nothing.
 */
export function wereIn<T extends { snoozedUntil?: string | undefined; archivedAt?: string | undefined }>(group: T[], now = Date.now()) {
  const sleeping = (n: T) => !n.archivedAt && n.snoozedUntil !== undefined && Date.parse(n.snoozedUntil) > now;
  const archived = group.filter((n) => n.archivedAt);
  const inbox = group.filter((n) => !n.archivedAt && !sleeping(n));
  const times = [...new Set(group.filter(sleeping).map((n) => n.snoozedUntil ?? ""))];
  return [
    ...(archived.length > 0 ? [{ items: archived, change: { archived: true } }] : []),
    ...(inbox.length > 0 ? [{ items: inbox, change: { archived: false, snoozedUntil: null } }] : []),
    ...times.map((until) => ({ items: group.filter((n) => sleeping(n) && n.snoozedUntil === until), change: { snoozedUntil: until } })),
  ];
}

/** A quick snooze choice: its words, and the instant it ends (ISO). */
export type SnoozeChoice = { id: "later" | "tomorrow" | "week"; label: string; until: string };

const HOUR = 3_600_000;

/**
 * The quick snooze choices at `now` in `zone` (Hick's law: three, the recommended one marked by the caller): Later today (three
 * hours on, at the next full hour, offered only while that is still today), Tomorrow at 9:00 and Next week (Monday at 9:00).
 */
export function snoozeChoices(now: Date, zone: string): SnoozeChoice[] {
  const day = today(zone, now);
  const shift = (days: number) => { const date = new Date(`${day}T00:00:00Z`); date.setUTCDate(date.getUTCDate() + days); return date.toISOString().slice(0, 10); };
  const at9 = (on: string) => fromZonedInput(`${on}T09:00`, zone) ?? "";
  const soon = toZonedInput(new Date(now.getTime() + 3 * HOUR), zone);
  const hour = fromZonedInput(`${soon.slice(0, 13)}:00`, zone);
  const later = hour && (soon.endsWith(":00") ? hour : new Date(Date.parse(hour) + HOUR).toISOString());
  const weekday = new Date(`${day}T00:00:00Z`).getUTCDay();
  const choices: SnoozeChoice[] = [{ id: "tomorrow", label: "Tomorrow", until: at9(shift(1)) }, { id: "week", label: "Next week", until: at9(shift(((8 - weekday) % 7) || 7)) }];
  return later && dayIn(later, zone) === day ? [{ id: "later", label: "Later today", until: later }, ...choices] : choices;
}

/** When a snooze ends, as briefly as a row says it: "today 5:00 PM", "Tue 9:00 AM" within a week, else "Jan 12, 9:00 AM". */
export function snoozeWhen(until: string, zone: string, now = new Date()): string {
  const time = formatDateTime(until, { hour: "numeric", minute: "2-digit" }, zone);
  const day = dayIn(until, zone);
  if (day === today(zone, now)) return `today ${time}`;
  if (Date.parse(until) - now.getTime() < 6 * 24 * HOUR) return `${formatDateTime(until, { weekday: "short" }, zone)} ${time}`;
  return formatDateTime(until, { month: "short", day: "numeric", hour: "numeric", minute: "2-digit", ...(day.slice(0, 4) !== today(zone, now).slice(0, 4) && { year: "numeric" }) }, zone);
}

/** The longest a snooze may last, as the server takes it (ADR 0212). */
export const MAX_SNOOZE_DAYS = 366;

/**
 * A snooze time typed in words (Postel's law: "tomorrow 9:00", "fri 3pm", "2027-01-04 08:30"), read in `zone`: the instant, or
 * why it cannot be taken. A day without a time is taken at 9:00, the hour the quick choices use.
 */
export function readSnooze(text: string, zone: string, now = new Date()): { until: string } | { refused: string } {
  const typed = text.trim();
  if (!typed) return { refused: "Type when it should come back, like tomorrow 9:00 or fri 3pm." };
  const local = parseDateTime(typed, today(zone, now));
  if (!local) return { refused: "Could not read that. Try tomorrow 9:00, fri 3pm or 2027-01-04 08:30." };
  // Read as a day alone, it has no time of its own.
  const dayOnly = parseDate(typed, today(zone, now)) !== undefined;
  const until = fromZonedInput(dayOnly ? `${local.slice(0, 10)}T09:00` : local, zone);
  if (!until) return { refused: "Could not read that. Try tomorrow 9:00, fri 3pm or 2027-01-04 08:30." };
  if (Date.parse(until) <= now.getTime()) return { refused: "That time has passed. Choose a time still to come." };
  if (Date.parse(until) > now.getTime() + MAX_SNOOZE_DAYS * 24 * HOUR) return { refused: "Choose a time within a year." };
  return { until };
}

/**
 * My work's assigned issues, each once and most urgent first (Pareto, serial position): overdue, then those in progress
 * (`active`), then the rest by due date. An overdue issue in progress stays overdue: that is what needs the person.
 */
export function workBuckets<T>(d: { overdue: T[]; dueToday: T[]; upcoming: T[]; later: T[] }, active: (issue: T) => boolean) {
  const rest = (list: T[]) => list.filter((issue) => !active(issue));
  return { overdue: d.overdue, active: [...d.dueToday, ...d.upcoming, ...d.later].filter(active), today: rest(d.dueToday), week: rest(d.upcoming), later: rest(d.later) };
}

/** What is in `items` and was not among `before`: what arrived since the list was last drawn, to cue (selective attention). */
export const arrived = <T extends { id: string }>(before: ReadonlySet<string> | undefined, items: readonly T[]): T[] =>
  before === undefined ? [] : items.filter((item) => !before.has(item.id));
