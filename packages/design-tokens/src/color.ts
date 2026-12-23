export type StatusCategory = "backlog" | "todo" | "active" | "done" | "canceled";
export const categories: StatusCategory[] = ["backlog", "todo", "active", "done", "canceled"];

/**
 * The colour the server gives a new status of each category (apps/server/internal/workflow/definition.go).
 * A status still on its default shows the themed category tokens in tokens.css; any other colour is the
 * lozenge fill, with onColor text.
 */
export const defaultStatusColor: Record<StatusCategory, string> = {
  backlog: "#64748b", todo: "#475569", active: "#2563eb", done: "#15803d", canceled: "#64748b",
};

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

/** Black or white, whichever reads better on a #rrggbb fill; either way at least 4.58:1. */
export const onColor = (fill: string) => contrast(fill, "#ffffff") >= contrast(fill, "#000000") ? "#ffffff" : "#000000";

/** `top` at `alpha` (0–1) over `base`, as #rrggbb: what a tint such as --hover or --accent-subtle looks like on a surface. */
export function tint(top: string, alpha: number, base: string): string {
  const part = (at: number) => Math.round(parseInt(top.slice(at, at + 2), 16) * alpha + parseInt(base.slice(at, at + 2), 16) * (1 - alpha));
  return `#${[1, 3, 5].map((at) => part(at).toString(16).padStart(2, "0")).join("")}`;
}
