import type { components } from "@schoty/sdk";
import { readPreference, writePreference } from "./prefs.ts";

export { contrast } from "@schoty/design-tokens";

export type Accent = components["schemas"]["Accent"];
type Pair = { accent: string; onAccent: string };

/**
 * Accent colors per mode (ADR 0059). Each accent keeps WCAG AA contrast (4.5:1) as text on
 * every surface of its mode and under the text of filled controls; accent.test.ts checks it.
 */
export const accents: Record<Accent, { label: string; light: Pair; dark: Pair }> = {
  blue: { label: "Blue", light: { accent: "#0c66e4", onAccent: "#ffffff" }, dark: { accent: "#579dff", onAccent: "#1d2125" } },
  purple: { label: "Purple", light: { accent: "#6d28d9", onAccent: "#ffffff" }, dark: { accent: "#cdb8ff", onAccent: "#111a14" } },
  pink: { label: "Pink", light: { accent: "#be185d", onAccent: "#ffffff" }, dark: { accent: "#f9a8d4", onAccent: "#111a14" } },
  red: { label: "Red", light: { accent: "#b91c1c", onAccent: "#ffffff" }, dark: { accent: "#fca5a5", onAccent: "#111a14" } },
  orange: { label: "Orange", light: { accent: "#9a3412", onAccent: "#ffffff" }, dark: { accent: "#fdba74", onAccent: "#111a14" } },
  green: { label: "Green", light: { accent: "#22543d", onAccent: "#ffffff" }, dark: { accent: "#a5d4b0", onAccent: "#111a14" } },
  teal: { label: "Teal", light: { accent: "#0f5f58", onAccent: "#ffffff" }, dark: { accent: "#7fdcd0", onAccent: "#111a14" } },
  graphite: { label: "Graphite", light: { accent: "#3f4a54", onAccent: "#ffffff" }, dark: { accent: "#cbd5e1", onAccent: "#111a14" } },
};

/** Surfaces accent text appears on, as in @schoty/design-tokens (bg, panel, rail, sunken, notice, lane, overlay-bg). */
export const surfaces = {
  light: ["#ffffff", "#ffffff", "#f4f5f7", "#f4f5f7", "#eef3fd", "#f6f7f9", "#ffffff"],
  dark: ["#181a1f", "#181a1f", "#111316", "#111316", "#1a2333", "#15171b", "#23262d"],
};

export const isAccent = (value: string | undefined): value is Accent => value !== undefined && Object.hasOwn(accents, value);

/** Sets the accent's CSS variables; styles.css picks the light or dark pair for the theme. */
export function applyAccent(accent: Accent) {
  const { light, dark } = accents[accent];
  const style = document.documentElement.style;
  style.setProperty("--accent-light", light.accent);
  style.setProperty("--on-accent-light", light.onAccent);
  style.setProperty("--accent-dark", dark.accent);
  style.setProperty("--on-accent-dark", dark.onAccent);
}

/** Applies an accent and keeps it on this device, so the next page load starts with it. */
export function showAccent(accent: Accent) {
  applyAccent(accent);
  writePreference("accent", accent);
}

/** The accent this device last showed, before the account preference loads; undefined where nobody has signed in yet. */
export function cachedAccent(): Accent | undefined {
  const value = readPreference("accent");
  return isAccent(value) ? value : undefined;
}
