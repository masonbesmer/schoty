import type { components } from "@schoty/sdk";
import type { Route } from "./route.ts";

export type SearchResult = components["schemas"]["SearchResult"];

/** The most characters a search may have (the server's rule). */
export const maxSearch = 200;

/** A search as it is sent, and why it cannot be: no words, or too many characters. */
export function searchable(text: string): { q: string; problem?: "empty" | "long" } {
  const q = text.trim();
  if (!q) return { q, problem: "empty" };
  return Array.from(q).length > maxSearch ? { q, problem: "long" } : { q };
}

/**
 * What Escape does in the search field: the first one closes the suggestions and keeps the text, the next one (or the only one,
 * when the list is closed) clears the field; with nothing typed and no list it is not the field's. `open` is whether the list
 * is open, `rows` how many rows it shows now. Text that can be searched counts as a list that is open, also in the moment
 * before its suggestions are asked for (they wait for a pause in the typing), so a quick Escape never clears what was typed.
 */
export function searchEscape({ open, rows, text }: { open: boolean; rows: number; text: string }): "close" | "clear" | undefined {
  if (open && (rows > 0 || !searchable(text).problem)) return "close";
  return text ? "clear" : undefined;
}

/**
 * Where a result leads: an issue opens over the page the search started from (V12-10), a project opens, a label or a
 * person shows the issues that have it: a project's label in that project, any other in every project (P03-003). `user` is the
 * reader, whose own issues are those assigned to "Me".
 */
export function resultRoute(route: Route, workspace: string, result: SearchResult, user: string): Route {
  if (result.kind === "issue") return { ...route, workspace, issue: result.key ?? result.id };
  if (result.kind === "project") return { workspace, project: result.id };
  const filter = JSON.stringify(result.kind === "user" && result.id === user ? { kind: "assigned-to-me" } : { kind: result.kind === "label" ? "label" : "assignee", id: result.id });
  return result.kind === "label" && result.projectId
    ? { workspace, project: result.projectId, tab: "issues", filter } : { workspace, page: "issues", filter };
}

const words = (text: string) => text.toLowerCase().split(/[^\p{L}\p{N}]+/u).filter(Boolean);

/** Text cut where a searched word starts and ends. A word of one or two letters counts only on its own, not inside others. */
export function marked(text: string, query: string): { text: string; match: boolean }[] {
  const patterns = [...new Set(words(query))].sort((a, b) => b.length - a.length)
    .map((word) => /^[a-z0-9]{1,2}$/u.test(word) ? `(?<![\\p{L}\\p{N}])${word}(?![\\p{L}\\p{N}])` : word);
  if (patterns.length === 0) return [{ text, match: false }];
  // Splitting at a capture puts every match at an odd place.
  return text.split(new RegExp(`(${patterns.join("|")})`, "giu")).map((part, at) => ({ text: part, match: at % 2 === 1 })).filter((part) => part.text);
}
