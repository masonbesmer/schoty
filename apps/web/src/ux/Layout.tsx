/**
 * Layout regions (Laws of UX: common region, proximity, chunking, Prägnanz, similarity, uniform connectedness).
 *
 *   <Section title="Members" description="People who can open this project." actions={<button className="secondary">Invite</button>}>…</Section>
 *   <Section title="Danger zone" tone="danger">…</Section>
 *   <FieldGroup legend="Notifications" hint="Sent to your account's email.">…fields…</FieldGroup>
 *   <Toolbar label="List tools" end={<Button>New issue</Button>}>…filters…</Toolbar>
 *   <Divider />
 *
 * Spacing encodes relation, always with the tokens: a label and its control `--gap-label` (6px) < one field and the next
 * `--gap-field` (16px) < one group and the next `--gap-group` (28px) < one section and the next `--gap-section` (35px).
 * A region (border or tint) holds only things that belong together: `Section tone="plain"` is a titled part of a page
 * separated by space, `bordered` a card with a hairline, `tinted` a sunken panel, `danger` the one destructive area of a
 * page. A Divider is used only where it separates two groups that space alone does not (Occam's razor): never decoration.
 */
import { useId, type ReactNode } from "react";

export type SectionTone = "plain" | "bordered" | "tinted" | "danger";

/**
 * A titled part of a page: `<section aria-labelledby>` with its heading (`level` 2 or 3), an optional one-line description and
 * actions at the end of the header row (the action sits next to what it acts on). `id` goes on the section.
 */
export function Section({ title, description, actions, tone = "plain", level = 2, id, headingId, className, role, children }: {
  title: ReactNode; description?: ReactNode; actions?: ReactNode; tone?: SectionTone; level?: 2 | 3; id?: string | undefined; className?: string | undefined;
  /** A stable id for the heading, which then takes focus by script (`tabIndex=-1`): where focus goes back to after an action, or an in-page link. */
  headingId?: string | undefined;
  /** "group": a part of something larger (a group of rows in a column) rather than a landmark region of the page. */
  role?: "group" | undefined; children?: ReactNode;
}) {
  const own = useId();
  const heading = headingId ?? own;
  const Heading = level === 2 ? "h2" : "h3";
  const Frame = role === "group" ? "div" : "section";
  return <Frame id={id} role={role} aria-labelledby={heading} className={["ux-section", tone !== "plain" && `ux-${tone}`, className].filter(Boolean).join(" ")}>
    <header className="ux-section-head">
      <div className="ux-section-title">
        <Heading id={heading} tabIndex={headingId ? -1 : undefined}>{title}</Heading>
        {description && <p className="ux-section-description">{description}</p>}
      </div>
      {actions && <div className="ux-section-actions">{actions}</div>}
    </header>
    {children !== undefined && <div className="ux-section-body">{children}</div>}
  </Frame>;
}

/**
 * A group of related fields: a fieldset with its legend and an optional hint, its fields `--gap-field` apart and the next group
 * `--gap-group` away. `bordered` draws it as a region of its own (for a group among other content, not inside a Section card).
 */
export function FieldGroup({ legend, hint, bordered = false, disabled, className, children }: {
  legend: ReactNode; hint?: ReactNode; bordered?: boolean; disabled?: boolean | undefined; className?: string | undefined; children: ReactNode;
}) {
  const said = useId();
  return <fieldset className={["ux-group", bordered && "ux-group-bordered", className].filter(Boolean).join(" ")} disabled={disabled} aria-describedby={hint ? said : undefined}>
    <legend>{legend}</legend>
    {hint && <p id={said} className="hint ux-group-hint">{hint}</p>}
    {children}
  </fieldset>;
}

/**
 * One row of tools over the content they act on (a list's filters, a view's options): a tinted frame, `start` tools first and
 * `end` ones (the primary action) at the far end (serial position: the first and last places are the ones remembered).
 * Separate targets in it stay --gap-inline (8px) apart. It is a group, not an ARIA toolbar (its controls keep Tab order).
 */
export function Toolbar({ label, children, end, plain = false, className }: { label: string; children?: ReactNode; end?: ReactNode; plain?: boolean; className?: string | undefined }) {
  return <div role="group" aria-label={label} className={["ux-toolbar", plain && "ux-toolbar-plain", className].filter(Boolean).join(" ")}>
    <div className="ux-toolbar-start">{children}</div>
    {end && <div className="ux-toolbar-end">{end}</div>}
  </div>;
}

/** A rule between two groups that space alone does not separate. `label` names a section break for assistive tech. */
export const Divider = ({ label }: { label?: string }) => label ? <hr className="ux-divider" aria-label={label} /> : <hr className="ux-divider" />;
