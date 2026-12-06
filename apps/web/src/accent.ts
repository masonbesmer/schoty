import type { components } from "@schoty/sdk";
import { readPreference, writePreference } from "./prefs.ts";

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

/** Surfaces accent text appears on, as in styles.css (bg, panel, rail, sunken, notice). */
export const surfaces = {
  light: ["#ffffff", "#ffffff", "#f7f8f9", "#f1f2f4", "#e9f2ff"],
  dark: ["#1d2125", "#22272b", "#1a1e21", "#161a1d", "#1c2b41"],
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
  writePreference("accent", accent === "blue" ? undefined : accent);
}

/** The accent this device last showed, before the account preference loads. */
export function cachedAccent(): Accent {
  const value = readPreference("accent");
  return isAccent(value) ? value : "blue";
}

const channel = (hex: string, at: number) => {
  const value = parseInt(hex.slice(at, at + 2), 16) / 255;
  return value <= 0.03928 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
};
const luminance = (hex: string) => 0.2126 * channel(hex, 1) + 0.7152 * channel(hex, 3) + 0.0722 * channel(hex, 5);

/** WCAG 2 contrast ratio of two #rrggbb colors. */
export function contrast(a: string, b: string): number {
  const [high, low] = [luminance(a), luminance(b)].sort((x, y) => y - x) as [number, number];
  return (high + 0.05) / (low + 0.05);
}
