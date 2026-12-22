/** Text colors the toolbar offers; the server accepts any #rrggbb (ADR 0085). */
export const TEXT_COLORS = ["#e5484d", "#f76b15", "#ffc53d", "#46a758", "#0090ff", "#8e4ec6", "#8b8d98"] as const;

const colorNames = ["red", "orange", "yellow", "green", "blue", "purple", "grey"] as const;

/**
 * One of TEXT_COLORS by name, else undefined. One hex cannot read on both a white and a near-black page, so what is stored
 * stays and the page draws `data-text-color="<name>"` in the theme's own shade (`--text-<name>`, ADR 0170).
 */
export function textColorName(color: unknown): typeof colorNames[number] | undefined {
  const at = typeof color === "string" ? (TEXT_COLORS as readonly string[]).indexOf(color.toLowerCase()) : -1;
  return colorNames[at];
}
