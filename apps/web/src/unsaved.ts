import { leavingSession } from "./session.ts";

/**
 * Text kept only in this tab's memory (a description edit not saved yet, an unsent comment) is lost on reload or when the
 * tab closes. While any is held, the browser asks before leaving the page (A05-2, A05-3); nothing is stored on disk.
 */
const holders = new Set<() => boolean>();
/** Text that was typed and not saved, by what it was for ("Comment on ATL-9") and the issue's id if it is one's, as plain text. */
export type Unsent = { label: string; text: string; issue?: string | undefined };
const listers = new Set<() => Unsent[]>();

/**
 * Registers a check that says whether unsaved text is held, and optionally what it is, so a tab whose session ended can
 * offer it for copying (A01-1, A09-3); returns its removal.
 */
export function holdUnsaved(check: () => boolean, list?: () => Unsent[]): () => void {
  holders.add(check);
  if (list) listers.add(list);
  return () => { holders.delete(check); if (list) listers.delete(list); };
}

/** Every unsaved text this tab holds. */
export const unsentTexts = () => [...listers].flatMap((list) => list()).filter((item) => item.text.trim());

export const hasUnsaved = () => [...holders].some((check) => check());

addEventListener("beforeunload", (event) => {
  if (!hasUnsaved() || leavingSession()) return;
  event.preventDefault();
});
