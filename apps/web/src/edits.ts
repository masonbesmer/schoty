import { useState } from "react";
import { sameDoc } from "./richtext.ts";

type State<V> = { version: number; base: V; value: V };

/**
 * What a refetch does to an edit. Without changes of one's own, or when only something else about the thing changed, the
 * new version is taken in and the edit goes on from it. When someone changed what is being edited, the edit keeps the
 * version it began with, so saving it cannot overwrite theirs unasked.
 */
export function rebase<V>(state: State<V>, version: number, current: V): State<V> {
  if (version <= state.version) return state;
  if (sameDoc(state.value, state.base)) return { version, base: current, value: sameDoc(current, state.base) ? state.value : current };
  return sameDoc(current, state.base) || sameDoc(current, state.value) ? { ...state, version, base: current } : state;
}

/**
 * The edits of a form over something that others can change meanwhile: `current` is what the last fetch says and `version`
 * its version. `behind` is true once someone changed the edited values: `Conflict` then offers `load` (theirs) or saving
 * over them. `saved` takes in a save of one's own.
 */
export function useEdits<V>(version: number, current: V) {
  const [state, setState] = useState<State<V>>({ version, base: current, value: current });
  const next = rebase(state, version, current);
  if (next !== state) setState(next);
  return {
    value: next.value, version: next.version, base: next.base,
    dirty: !sameDoc(next.value, next.base), behind: version > next.version,
    set: (value: V | ((now: V) => V)) => { setState((now) => ({ ...now, value: typeof value === "function" ? (value as (now: V) => V)(now.value) : value })); },
    load: () => { setState({ version, base: current, value: current }); },
    saved: (at: number, value: V) => { setState((now) => ({ version: at, base: value, value: sameDoc(now.value, next.value) ? value : now.value })); },
  };
}

/** Why a save that met a newer version did nothing, where the page has fetched that version since. */
export const changedMeanwhile = (what: string) =>
  new Error(`${what} changed since you opened it, in another tab or by someone else, so nothing was saved. Your edits are still here: check them and save again.`);
