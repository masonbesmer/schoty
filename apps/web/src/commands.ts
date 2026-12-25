/** A palette command; `aliases` are other words that find it, unseen. */
export type Command = { id: string; group: string; label: string; run: () => void; keys?: string[] | undefined; aliases?: string | undefined };

const words = (text: string) => text.toLowerCase().split(/[^\p{L}\p{N}]+/u).filter(Boolean);
const starts = (text: string, word: string) => words(text).some((part) => part.startsWith(word));

/** How well a command answers the words typed, 0 the best; undefined when a word is nowhere in it. */
function score(command: Command, typed: string[]): number | undefined {
  const label = words(command.label).join(" ");
  const phrase = typed.join(" ");
  let total = (label === phrase ? 0 : label.startsWith(phrase) ? 1 : ` ${label}`.includes(` ${phrase}`) ? 2 : 3) * 100;
  for (const word of typed) {
    if (starts(command.label, word)) total += 1;
    else if (starts(command.aliases ?? "", word)) total += 2;
    else if (starts(command.group, word)) total += 3;
    else if (label.includes(word)) total += 4;
    else return undefined;
  }
  return total;
}

/**
 * The commands to list for a text, best first (P03-012): the whole text at the start of a name, then its words at the
 * start of words of the name, an alias or the group, and last inside a word. Commands of one group stay together, under
 * the best of them. Without a text the first ones, as declared.
 */
export function rank(commands: Command[], text: string, limit = 30): Command[] {
  const typed = words(text);
  if (typed.length === 0) return text.trim() ? [] : commands.slice(0, limit);
  const found = commands.map((command) => ({ command, score: score(command, typed) }))
    .filter((item): item is { command: Command; score: number } => item.score !== undefined)
    .sort((a, b) => a.score - b.score).slice(0, limit).map((item) => item.command);
  return [...new Set(found.map((command) => command.group))].flatMap((group) => found.filter((command) => command.group === group));
}

/** An issue's key as typed, any case; the server's own form (openapi `IssueKey`), and no more digits than it can hold. */
const typedKey = /^([a-z][a-z0-9]{1,9})-([1-9]\d{0,17})$/iu;

/**
 * The key of the issue a text names (ADR 0196): `ATL-43` in any case, for a project the reader knows, or only its number while
 * a project is open. Nothing asks the server whether that issue exists; opening it says so.
 */
export function namedIssue(text: string, projects: { id: string; key: string }[], open?: string): { key: string; exact: boolean } | undefined {
  const typed = text.trim();
  const [, prefix, number] = typedKey.exec(typed) ?? [];
  if (prefix) {
    const project = projects.find((item) => item.key.toUpperCase() === prefix.toUpperCase());
    return project && { key: `${project.key}-${String(number)}`, exact: true };
  }
  const here = projects.find((item) => item.id === open);
  return here && /^[1-9]\d{0,17}$/u.test(typed) ? { key: `${here.key}-${typed}`, exact: false } : undefined;
}
