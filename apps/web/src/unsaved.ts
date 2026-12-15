/**
 * Text kept only in this tab's memory (a description edit not saved yet, an unsent comment) is lost on reload or when the
 * tab closes. While any is held, the browser asks before leaving the page (A05-2, A05-3); nothing is stored on disk.
 */
const holders = new Set<() => boolean>();

/** Registers a check that says whether unsaved text is held; returns its removal. */
export function holdUnsaved(check: () => boolean): () => void {
  holders.add(check);
  return () => { holders.delete(check); };
}

export const hasUnsaved = () => [...holders].some((check) => check());

addEventListener("beforeunload", (event) => {
  if (!hasUnsaved()) return;
  event.preventDefault();
});
