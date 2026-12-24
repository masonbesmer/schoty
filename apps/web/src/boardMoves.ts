/**
 * A board column's loaded card pages, changed by a move's own answer (ADR 0176 §2): the moved card is taken out of the column
 * it left and put into the one it reached in one pass, so it is on the board in every frame between the answer and the
 * refetched columns (R04-9). The refetch that follows replaces these pages, so a place that is only nearly right corrects itself.
 */
type Page<T> = { items: T[]; total: number };
type Pages<T, P extends Page<T>> = { pages: P[]; pageParams: unknown[] };

/** The column's pages without the card. */
export function withoutCard<T extends { id: string }, P extends Page<T>>(old: Pages<T, P>, id: string): Pages<T, P> {
  const had = old.pages.some((page) => page.items.some((item) => item.id === id));
  if (!had) return old;
  return { ...old, pages: old.pages.map((page) => ({ ...page, items: page.items.filter((item) => item.id !== id), total: Math.max(0, page.total - 1) })) };
}

/**
 * The column's pages with the card after `previousId`, else before `nextId`, else (no neighbour named, or neither is loaded)
 * at the end of what is loaded. A copy the column already holds is replaced, so a reorder is the same call.
 */
export function withCard<T extends { id: string }, P extends Page<T>>(old: Pages<T, P>, card: T, place: { previousId?: string | undefined; nextId?: string | undefined } = {}): Pages<T, P> {
  const rest = withoutCard(old, card.id);
  const has = (id: string | undefined) => id !== undefined && rest.pages.some((page) => page.items.some((item) => item.id === id));
  const after = has(place.previousId) ? place.previousId : undefined;
  const before = after === undefined && has(place.nextId) ? place.nextId : undefined;
  const last = rest.pages.length - 1;
  const pages = rest.pages.map((page, index) => {
    const at = after !== undefined ? page.items.findIndex((item) => item.id === after) + 1
      : before !== undefined ? page.items.findIndex((item) => item.id === before)
      : index === last ? page.items.length : -1;
    // findIndex gives -1 on a page without the neighbour: +1 makes that 0 for `after`, so it is told apart here.
    const here = after !== undefined ? at > 0 : at >= 0;
    return { ...page, items: here ? [...page.items.slice(0, at), card, ...page.items.slice(at)] : page.items, total: page.total + 1 };
  });
  return { ...rest, pages };
}
