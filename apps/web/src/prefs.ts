import { useEffect, useState } from "react";

/**
 * Per-device UI preferences. They hold no secrets and no canonical data, and the
 * app works when storage is unavailable (private windows, blocked site data).
 */
export function readPreference(key: string): string | undefined {
  try { return localStorage.getItem(`schoty:${key}`) ?? undefined; } catch { return undefined; }
}

export function writePreference(key: string, value: string | undefined) {
  try {
    if (value === undefined) localStorage.removeItem(`schoty:${key}`);
    else localStorage.setItem(`schoty:${key}`, value);
  } catch { /* Preferences are optional. */ }
}

/** `shared`: a change in another tab shows here too (the theme); a panel's width or fold belongs to its own tab until a reload. */
export function usePreference(key: string, fallback: string, shared = false): [string, (value: string) => void] {
  const [value, setValue] = useState(() => readPreference(key) ?? fallback);
  useEffect(() => {
    if (!shared) return;
    const changed = (event: StorageEvent) => { if (event.key === `schoty:${key}` || event.key === null) setValue(readPreference(key) ?? fallback); };
    addEventListener("storage", changed);
    return () => { removeEventListener("storage", changed); };
  }, [key, fallback, shared]);
  useEffect(() => { writePreference(key, value === fallback ? undefined : value); }, [key, value, fallback]);
  return [value, setValue];
}

export type Theme = "system" | "light" | "dark";

/** Puts the theme on <html>. public/theme.js does the same before the first paint, from the same key: keep them in step. */
export function applyTheme(theme: string) {
  if (theme === "light" || theme === "dark") document.documentElement.dataset.theme = theme;
  else delete document.documentElement.dataset.theme;
}
