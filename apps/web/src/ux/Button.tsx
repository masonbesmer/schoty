/**
 * One button system (Laws of UX: Von Restorff effect, similarity, Fitts's law, Doherty threshold, aesthetic-usability).
 *
 *   <Button variant="primary" busy={action.busy} busyLabel="Saving…" type="submit">Save</Button>
 *   <Button variant="secondary" onClick={…}>Cancel</Button>
 *   <Button variant="quiet" icon={<NavIcon name="filter" />}>Filter</Button>
 *   <Button variant="tinted" icon={<NavIcon name="plus" />}>New issue</Button>   the shell's create action, never a page's
 *   <Button variant="danger" onClick={…}>Delete project</Button>        the filled red one, in a confirmation only
 *   <Button variant="danger-quiet" onClick={…}>Remove</Button>          a row's remove: neutral at rest, red on hover/focus
 *   <IconButton label="Close" icon="×" />                               a square target of --target, its name in a tooltip
 *
 * Hierarchy: exactly ONE `primary` (filled) per view or dialog, at the end of its row; everything else `secondary` (outlined)
 * or `quiet` (no edge). `tinted` (accent tint, accent ink and edge) is the shell's persistent create action only (New issue):
 * global chrome that stays distinct without competing with the view's fill. `danger` replaces the primary only where the action destroys. The same classes work on a plain
 * `<button>` or an `<a className="button …">`: `primary` (or no class), `secondary`, `quiet`, `danger-fill`, `quiet danger`.
 *
 * Busy: pressed, it shows a spinner and `busyLabel` at once, keeps its width (the two labels share one cell, so nothing
 * moves), says `aria-busy`, and stays focusable but inert (`aria-disabled`) so keyboard focus is not dropped. Every target is
 * at least 32 x 32 (44 x 44 on touch); `size="lg"` is the 36px header and dialog-footer size.
 */
import type { ButtonHTMLAttributes, ReactNode } from "react";
import { tip } from "../tooltip.ts";

export type Variant = "primary" | "secondary" | "tinted" | "quiet" | "danger" | "danger-quiet";
const classes: Record<Variant, string> = { primary: "primary", secondary: "secondary", tinted: "tinted", quiet: "quiet", danger: "danger-fill", "danger-quiet": "quiet danger" };

/** The class names of a variant, for a link drawn as a button: `<a className={buttonClass("secondary")}>`. */
export const buttonClass = (variant: Variant = "primary", size: "md" | "lg" = "md") => `button ${classes[variant]}${size === "lg" ? " button-lg" : ""}`;

export function Button({ variant = "primary", size = "md", busy = false, busyLabel, icon, className, children, onClick, type = "button", ...rest }: Omit<ButtonHTMLAttributes<HTMLButtonElement>, "type"> & {
  variant?: Variant; size?: "md" | "lg"; busy?: boolean; busyLabel?: ReactNode; icon?: ReactNode; type?: "button" | "submit" | "reset";
}) {
  const names = [classes[variant], size === "lg" && "button-lg", "ux-button", className].filter(Boolean).join(" ");
  return <button {...rest} type={type} className={names} aria-busy={busy || undefined} aria-disabled={busy || rest["aria-disabled"] || undefined}
    onClick={(event) => { if (busy) { event.preventDefault(); return; } onClick?.(event); }}>
    <span className="ux-button-cell">
      <span className="ux-button-label" aria-hidden={busy || undefined}>{icon}{children}</span>
      {/* Laid in the same cell, so the button is as wide as the wider of the two and does not move when it turns busy. */}
      <span className="ux-button-busy" aria-hidden={!busy || undefined}><span className="spinner" aria-hidden="true" />{busyLabel ?? children}</span>
    </span>
  </button>;
}

/**
 * A square button whose only content is an icon: `label` is its accessible name and its tooltip (with `shortcut` as a key hint).
 * `variant` defaults to quiet.
 */
export function IconButton({ label, icon, shortcut, variant = "quiet", className, ...rest }: Omit<ButtonHTMLAttributes<HTMLButtonElement>, "children" | "aria-label"> & {
  label: string; icon: ReactNode; shortcut?: string | undefined; variant?: Variant;
}) {
  return <button type="button" {...rest} {...tip(label, shortcut)} aria-label={label}
    className={[classes[variant], "icon-only", className].filter(Boolean).join(" ")}>{icon}</button>;
}
