import { normaliseIssueKey } from "./ux/forgiving.ts";

/** A palette command; `aliases` are other words that find it, unseen. */
export type Command = { id: string; group: string; label: string; run: () => void; keys?: string[] | undefined; aliases?: string | undefined };

const words = (text: string) => text.toLowerCase().split(/[^\p{L}\p{N}]+/u).filter(Boolean);
const starts = (text: string, word: string) => words(text).some((part) => part.startsWith(word));

/** Edits (insert, delete, change, or swap of two neighbours) from one short word to another. */
function distance(a: string, b: string): number {
  let before2: number[] = [];
  let before = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i++) {
    const row = [i];
    for (let j = 1; j <= b.length; j++) {
      const change = a[i - 1] === b[j - 1] ? 0 : 1;
      let best = Math.min((before[j] ?? 0) + 1, (row[j - 1] ?? 0) + 1, (before[j - 1] ?? 0) + change);
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) best = Math.min(best, (before2[j - 2] ?? 0) + 1);
      row.push(best);
    }
    before2 = before;
    before = row;
  }
  return before[b.length] ?? 0;
}

/**
 * A typed word of four letters or more that is one slip away from the start of a word of the text (Postel's law): "inbx",
 * "setings", "dahsboards". Shorter words must match exactly: one letter off in "go" is another word.
 */
export function nearly(text: string, word: string): boolean {
  if (word.length < 4) return false;
  return words(text).some((part) => [word.length - 1, word.length, word.length + 1]
    .some((size) => size <= part.length && distance(word, part.slice(0, size)) <= 1));
}

/** How well a command answers the words typed, 0 the best; undefined when a word is nowhere in it, not even with a slip. */
function score(command: Command, typed: string[]): number | undefined {
  const label = words(command.label).join(" ");
  const phrase = typed.join(" ");
  let total = (label === phrase ? 0 : label.startsWith(phrase) ? 1 : ` ${label}`.includes(` ${phrase}`) ? 2 : 3) * 100;
  for (const word of typed) {
    if (starts(command.label, word)) total += 1;
    else if (starts(command.aliases ?? "", word)) total += 2;
    else if (starts(command.group, word)) total += 3;
    else if (label.includes(word)) total += 4;
    else if (nearly(command.label, word) || nearly(command.aliases ?? "", word)) total += 6;
    else return undefined;
  }
  return total;
}

/**
 * The commands to list for a text, best first (P03-012): the whole text at the start of a name, then its words at the
 * start of words of the name, an alias or the group, then inside a word, and last a word typed with one slip. Commands of
 * one group stay together, under the best of them. Without a text the first ones, as declared.
 */
export function rank(commands: Command[], text: string, limit = 30): Command[] {
  const typed = words(text);
  if (typed.length === 0) return text.trim() ? [] : commands.slice(0, limit);
  const found = commands.map((command) => ({ command, score: score(command, typed) }))
    .filter((item): item is { command: Command; score: number } => item.score !== undefined)
    .sort((a, b) => a.score - b.score).slice(0, limit).map((item) => item.command);
  return [...new Set(found.map((command) => command.group))].flatMap((group) => found.filter((command) => command.group === group));
}

/** An issue's key in the server's own form (openapi `IssueKey`), and no more digits than it can hold. */
const typedKey = /^([a-z][a-z0-9]{1,9})-([1-9]\d{0,17})$/iu;

/**
 * The key of the issue a text names (ADR 0196): `ATL-43` in any case and however it is typed or pasted ("atl 43", "#ATL-43",
 * "atl_043", a link to it; Postel's law), for a project the reader knows, or only its number ("43", "#43") while a project is
 * open. Nothing asks the server whether that issue exists; opening it says so.
 */
export function namedIssue(text: string, projects: { id: string; key: string }[], open?: string): { key: string; exact: boolean } | undefined {
  const typed = text.trim();
  const [, prefix, number] = typedKey.exec(typed) ?? typedKey.exec(normaliseIssueKey(typed) ?? "") ?? [];
  if (prefix) {
    const project = projects.find((item) => item.key.toUpperCase() === prefix.toUpperCase());
    return project && { key: `${project.key}-${String(number)}`, exact: true };
  }
  const here = projects.find((item) => item.id === open);
  const digits = /^#?0*([1-9]\d{0,17})$/u.exec(typed)?.[1];
  return here && digits ? { key: `${here.key}-${digits}`, exact: false } : undefined;
}
