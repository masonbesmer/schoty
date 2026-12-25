import { useState } from "react";
import { sameDoc } from "./richtext.ts";

/** `missed`: a save of these edits met a newer version and did nothing. */
type State<V> = { version: number; base: V; value: V; missed?: boolean };
type Merge<V> = (base: V, mine: V, theirs: V) => V | undefined;

/**
 * What a refetch does to an edit. Without changes of one's own, or when only something else about the thing changed, the
 * new version is taken in and the edit goes on from it. When someone changed what is being edited, the edit keeps the
 * version it began with, so saving it cannot overwrite theirs unasked. `merge` may put both changes together, where neither loses
 * anything; it gives nothing when they contradict each other.
 */
export function rebase<V>(state: State<V>, version: number, current: V, merge?: Merge<V>): State<V> {
  if (version <= state.version) return state;
  if (sameDoc(state.value, state.base)) return { version, base: current, value: sameDoc(current, state.base) ? state.value : current };
  if (sameDoc(current, state.base) || sameDoc(current, state.value)) return { ...state, version, base: current };
  const merged = merge?.(state.base, state.value, current);
  return merged ? { ...state, version, base: current, value: merged } : state;
}

/**
 * The edits of a form over something that others can change meanwhile: `current` is what the last fetch says and `version`
 * its version. `behind` is true once someone changed the edited values: `Conflict` then offers `load` (theirs) or saving
 * over them. `saved` takes in a save of one's own. `refused` is for a save that met a newer version, called once that version
 * was asked for: `Behind` (Conflict.tsx) then says it once, as the choice when the edited values differ, else as `missed`.
 * Only saving over a version that changed yet again is an error of its own.
 */
export function useEdits<V>(version: number, current: V, merge?: Merge<V>) {
  const [state, setState] = useState<State<V>>({ version, base: current, value: current });
  const next = rebase(state, version, current, merge);
  if (next !== state) setState(next);
  const dirty = !sameDoc(next.value, next.base);
  return {
    value: next.value, version: next.version, base: next.base,
    dirty, behind: version > next.version, missed: dirty && Boolean(next.missed),
    set: (value: V | ((now: V) => V)) => { setState(({ version: at, base, value: now }) => ({ version: at, base, value: typeof value === "function" ? (value as (now: V) => V)(now) : value })); },
    load: () => { setState({ version, base: current, value: current }); },
    refused: (sent: number, what: string) => {
      if (sent !== next.version) throw new Error(changedMeanwhile(what));
      setState((now) => ({ ...now, missed: true }));
    },
    saved: (at: number, value: V) => { setState((now) => ({ version: at, base: value, value: sameDoc(now.value, next.value) ? value : now.value })); },
  };
}

/** Why a save that met a newer version did nothing. */
export const changedMeanwhile = (what: string) =>
  `${what} changed meanwhile, in another tab or by someone else, so nothing was saved. Your edits are still here: check them and save again.`;
