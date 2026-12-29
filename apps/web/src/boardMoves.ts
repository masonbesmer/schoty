import type { InfiniteData, QueryClient, QueryKey } from "@tanstack/react-query";

/**
 * A board column's loaded card pages, changed by a move's own answer (ADR 0176 §2): the moved card is taken out of the column
 * it left and put into the one it reached in one pass, so it is on the board in every frame between the answer and the
 * refetched columns (R04-9). The refetch that follows replaces these pages, so a place that is only nearly right corrects itself.
 */
type Page<T> = { items: T[]; total: number };
type Pages<T, P extends Page<T>> = { pages: P[]; pageParams: unknown[] };
type Versioned = { id: string; version: number };
type Place = { previousId?: string | undefined; nextId?: string | undefined };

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
export function withCard<T extends { id: string }, P extends Page<T>>(old: Pages<T, P>, card: T, place: Place = {}): Pages<T, P> {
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

/** A card whose move is on its way to the server: the column and the place it waits in. */
export type Held<T> = { card: T; column: string; place: Place };

/**
 * A column's pages while a move is being sent: the card stands in the column and place it is going to (an optimistic move:
 * Laws of UX, Doherty threshold) and in no other. The columns are read one by one, so one read before the server made the move
 * and one read after it would show the card twice or not at all. A card already in its place leaves the pages as they are.
 */
export function withHeld<T extends { id: string }, P extends Page<T>>(old: Pages<T, P>, column: string, held: Held<T>): Pages<T, P> {
  if (column !== held.column) return withoutCard(old, held.card.id);
  const items = old.pages.flatMap((page) => page.items);
  const at = items.findIndex((item) => item.id === held.card.id);
  if (at >= 0) {
    const { previousId, nextId } = held.place;
    const placed = previousId !== undefined ? items[at - 1]?.id === previousId : nextId !== undefined ? items[at + 1]?.id === nextId : true;
    if (placed) return old;
  }
  return withCard(old, held.card, held.place);
}

/**
 * Draws a move's answer: the card leaves every column of the board (`board` is the start of its query keys) but `to`, in one
 * pass. A read still under way began before the move, so it is dropped: landing later it would put the card back where it was.
 * The caller reads the board again right after this. A copy newer than the answer (someone changed the card again, and that was
 * read first) stays, and only older ones go.
 */
export function drawAnswer(client: QueryClient, board: QueryKey, card: Versioned, to: string, place: Place) {
  type Cards = InfiniteData<Page<Versioned>>;
  const cards = [...board, "cards"], filtered = [...board, "filtered"];
  void client.cancelQueries({ queryKey: cards });
  void client.cancelQueries({ queryKey: filtered });
  const columns = client.getQueriesData<Cards>({ queryKey: cards });
  const newest = Math.max(card.version, ...columns.flatMap(([, old]) => old?.pages.flatMap((page) => page.items.filter((item) => item.id === card.id).map((item) => item.version)) ?? []));
  for (const [key, old] of columns) {
    if (!old) continue;
    const own = old.pages.flatMap((page) => page.items).find((item) => item.id === card.id);
    client.setQueryData<Cards>(key, newest > card.version ? own && own.version < newest ? withoutCard(old, card.id) : old
      : key.at(-1) === to ? withCard(old, card, place) : withoutCard(old, card.id));
  }
  // A filtered or sorted board is one list whose cards stand by their status.
  client.setQueriesData<Cards>({ queryKey: filtered }, (old) => old && { ...old, pages: old.pages.map((page) => ({ ...page,
    items: page.items.map((item) => item.id === card.id && item.version <= card.version ? { ...item, ...card } : item) })) });
}

/**
 * What a move's answer says about its target column's work-in-progress limit (ADR 0209), as a sentence to add to the move's
 * message: the move was made either way, so this only says how the column now stands. Empty without a limit or under it.
 */
export function limitNote(column: string, limit: number | undefined, count: number | undefined): string {
  if (limit === undefined || count === undefined || count < limit) return "";
  return count > limit ? `${column} is over its limit of ${String(limit)}.` : `${column} is now at its limit of ${String(limit)}.`;
}
