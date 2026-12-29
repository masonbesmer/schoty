import { formatDay } from "./time.ts";

/** One audited change of an issue, as far as folding needs it (`IssueActivity`). */
type Entry = { kind: string; occurredAt: string; changes?: { field: string }[] | undefined };

/**
 * An edit of the description alone. The description saves itself a second after typing stops (ADR 0085) and every save
 * is one audited change that carries no value (ADR 0111), so a few minutes of writing left a column of identical
 * "Description edited" lines (R03b-15).
 */
const descriptionOnly = (entry: Entry) => entry.kind === "issue.updated" && entry.changes?.length === 1 && entry.changes[0]?.field === "description";

/** A line of a change group: `entry` is the change (the newest of a folded run), `count` how many it stands for, `first` when the oldest of them was made. */
export type HistoryLine<E extends Entry> = { entry: E; count: number; first: string };

/**
 * The lines of one change group (one person, five minutes, newest first): consecutive description-only edits become
 * one line that stands for all of them. Nothing else is folded: other changes carry values, and two title changes are
 * two deliberate acts. The audit log keeps one record per save; only this list is shortened.
 */
export function foldEdits<E extends Entry>(entries: readonly E[]): HistoryLine<E>[] {
  const lines: HistoryLine<E>[] = [];
  for (const entry of entries) {
    const last = lines.at(-1);
    if (last && descriptionOnly(entry) && descriptionOnly(last.entry)) { last.count += 1; last.first = entry.occurredAt; }
    else lines.push({ entry, count: 1, first: entry.occurredAt });
  }
  return lines;
}

/** The day a row of the activity belongs to, as its separator says it: "Today", "Yesterday", else the date. */
export function dayLabel(day: string, now: string): string {
  if (day === now) return "Today";
  const yesterday = new Date(`${now}T00:00:00Z`);
  yesterday.setUTCDate(yesterday.getUTCDate() - 1);
  if (day === yesterday.toISOString().slice(0, 10)) return "Yesterday";
  return formatDay(day, { weekday: "short", month: "short", day: "numeric", ...(day.slice(0, 4) !== now.slice(0, 4) && { year: "numeric" }) });
}
