import { NavIcon, type NavIconName } from "@schoty/design-tokens";
import type { ReactNode } from "react";
import { focusAfter, pageHeading } from "./focus.ts";
import "./css/lists.css";

/**
 * Empty states (Laws of UX: paradox of the active user, Zeigarnik effect, peak-end rule, Flow): say what the thing is and
 * what belongs here in one sentence, and offer the one action that starts it, so nobody needs a manual or a tour. A filtered
 * list that is empty says so and offers "Clear filters" (no dead end).
 *
 * A page or list with nothing in it (ADR 0166's `.plan-empty` block, one recipe for every page): an icon tile, one bold
 * line that says what is empty, one muted sentence on why or what belongs here, and at most one way out. It sits at the
 * top left of the content, in the page's column.
 *
 * `title` is the bold line, a full sentence with its stop ("No issues yet."). `children` is the muted sentence (optional).
 * `action` is one `secondary` button or `a.button.secondary`, never a filled one: the page header keeps the primary.
 * `icon` is a `NavIcon` name for what the page lists ("issues", "epics", "milestones", "inbox", "search" …).
 */
export function EmptyState({ icon, title, children, action, id, className }: {
  icon: NavIconName; title: ReactNode; children?: ReactNode; action?: ReactNode; id?: string | undefined; className?: string | undefined;
}) {
  return <div id={id} className={className ? `plan-empty empty-state ${className}` : "plan-empty empty-state"}>
    <span className="plan-empty-icon" aria-hidden="true"><NavIcon name={icon} /></span>
    <p><strong>{title}</strong>{children && <> {children}</>}</p>
    {action}
  </div>;
}

/**
 * For an empty state's "Clear filters" button: the button goes with the empty state, so focus moves to the page's Filter
 * button, where the header's own Clear filters leaves it. Call it after the chips are cleared.
 */
export const focusFilter = () => { focusAfter(() => document.querySelector("#main-content .filter-add"), pageHeading); };
