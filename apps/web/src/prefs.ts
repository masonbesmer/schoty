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

export function usePreference(key: string, fallback: string): [string, (value: string) => void] {
  const [value, setValue] = useState(() => readPreference(key) ?? fallback);
  useEffect(() => { writePreference(key, value === fallback ? undefined : value); }, [key, value, fallback]);
  return [value, setValue];
}

export type Theme = "system" | "light" | "dark";

export function applyTheme(theme: string) {
  if (theme === "light" || theme === "dark") document.documentElement.dataset.theme = theme;
  else delete document.documentElement.dataset.theme;
}
