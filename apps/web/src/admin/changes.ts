import { useState } from "react";

/** A form's fields as it was opened with them, and as they are now. */
export type Draft<T extends object> = { opened: T; value: T };

/** What the person changed, and nothing else: a save that sends only this cannot undo what others changed meanwhile. */
export const changesOf = <T extends object>({ opened, value }: Draft<T>): Partial<T> =>
  Object.fromEntries(Object.entries(value).filter(([name, item]) => item !== (opened as Record<string, unknown>)[name])) as Partial<T>;

/** Takes newer stored values into the fields the person has not changed; a changed one stays, and stays a change. */
export function takeIn<T extends object>({ opened, value }: Draft<T>, stored: T): Draft<T> {
  const next = { opened: { ...opened }, value: { ...value } };
  for (const name of Object.keys(stored) as (keyof T)[]) {
    if (value[name] !== opened[name] && value[name] !== stored[name]) continue;
    next.opened[name] = next.value[name] = stored[name];
  }
  return next;
}

const same = (a: object, b: object) => Object.entries(a).every(([name, item]) => item === (b as Record<string, unknown>)[name]);

/**
 * The fields of a form over something without a version to check (plain values only). `stored` is what the last read says.
 * `changes` is what to send. `saved` takes in a save of one's own, `undo` puts back what the form was opened with.
 */
export function useChanges<T extends object>(stored: T) {
  const [seen, setSeen] = useState(stored);
  const [draft, setDraft] = useState<Draft<T>>({ opened: stored, value: stored });
  if (!same(stored, seen)) { setSeen(stored); setDraft(takeIn(draft, stored)); }
  return {
    value: draft.value, opened: draft.opened, changes: changesOf(draft),
    set: (change: Partial<T>) => { setDraft((now) => ({ ...now, value: { ...now.value, ...change } })); },
    saved: (change: Partial<T>) => { setDraft((now) => ({ ...now, opened: { ...now.opened, ...change } })); },
    undo: (...names: (keyof T)[]) => { setDraft((now) => ({ ...now, value: { ...now.value, ...Object.fromEntries(names.map((name) => [name, now.opened[name]])) } })); },
  };
}
