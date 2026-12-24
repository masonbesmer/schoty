import { BlockedIcon, defaultStatusColor, onColor, PriorityIcon, StatusIcon, TypeIcon } from "@schoty/design-tokens";
import { useRef, type CSSProperties } from "react";
import { shortDate } from "./dates.ts";
import { useLabelFit } from "./labelFit.ts";
import { priorityLabel, statusName, typeName, workflowStatus, type Issue, type ProjectIssueType, type WorkflowStatus } from "./issues.ts";
import { PersonIcon } from "./icons/issue-chrome.tsx";
import { tip } from "./tooltip.ts";
import { initials } from "./initials.ts";

/** The fill of a lozenge whose status has a colour of its own. Any server default counts as none, so a status moved to another category takes that category's colours. */
export function statusFill(status: WorkflowStatus): CSSProperties | undefined {
  if (Object.values(defaultStatusColor).includes(status.color.toLowerCase())) return undefined;
  return { "--status-bg": status.color, "--status-fg": onColor(status.color) } as CSSProperties;
}

/**
 * A status label with its category icon and colour (ADR 0073). A status on its category's default colour takes the
 * themed category tokens (as does any other category's default); any other workflow colour fills the lozenge, with black or white text.
 */
export function StatusLozenge({ status, children }: { status: WorkflowStatus | undefined; children: string }) {
  if (!status) return <span className="lozenge">{children}</span>;
  return <span className={`lozenge status-${status.category}`} style={statusFill(status)}><StatusIcon category={status.category} />{children}</span>;
}

export function IssueStatus({ types, issue }: { types: ProjectIssueType[] | undefined; issue: Pick<Issue, "type" | "status"> }) {
  const status = workflowStatus(types, issue);
  return <StatusLozenge status={status}>{statusName(types, issue)}</StatusLozenge>;
}

export const PriorityLabel = ({ priority }: { priority: Issue["priority"] }) =>
  <span className={`priority priority-${priority}`}><PriorityIcon priority={priority} />{priorityLabel[priority]}</span>;

/** The type's icon and name; `iconOnly` keeps the name for assistive tech and the tooltip (cards). */
export function TypeLabel({ types, type, iconOnly = false }: { types: ProjectIssueType[] | undefined; type: string; iconOnly?: boolean }) {
  const icon = types?.find((item) => item.type.key === type)?.type.settings.icon ?? type;
  const name = typeName(types, type);
  return <span className="type" {...tip(iconOnly ? name : undefined)}><TypeIcon type={icon} />
    {iconOnly ? <span className="visually-hidden">{name}</span> : name}</span>;
}

/** A short date with the full date as its tooltip (docs/26, V12-4). */
export function DateText({ value, prefix = "", tooltip }: { value: string; prefix?: string; tooltip?: string | undefined }) {
  const { short, full } = shortDate(value);
  return <time dateTime={value} {...tip(tooltip ? `${tooltip} ${full}` : full)}>{prefix}{short}</time>;
}

/**
 * Assignee avatars (initials), at most `limit` circles, the last of them "+n" when there are more people. The avatars are decoration: the names are
 * visible beside them (`named`) or else read out from hidden text, and each avatar's tooltip names the person.
 * `full` gives the people's full names for initials and tooltips where `names` says "You". `beside`: `limit` counts the faces,
 * and the "+n" has a place of its own after them.
 */
export function Avatars({ names, full = names, limit = 3, named = false, beside = false }: { names: string[]; full?: string[]; limit?: number; named?: boolean; beside?: boolean }) {
  if (names.length === 0) return named ? <>—</> : null;
  // The counter takes one of the places (a face always stays), so the group keeps its column's width (R02-9).
  const kept = full.length > limit && !beside ? Math.max(1, limit - 1) : limit;
  const shown = full.slice(0, kept);
  const rest = full.slice(kept);
  return <span className="avatars">
    {shown.map((name, at) => <span key={at} className="avatar" {...tip(name)} aria-hidden="true">{initials(name) || "?"}</span>)}
    {rest.length > 0 && <span className="avatar" {...tip(rest.join(", "))} aria-hidden="true">+{rest.length}</span>}
    {named ? <span>{names.join(", ")}</span> : <span className="visually-hidden">Assignees: {names.join(", ")}</span>}
  </span>;
}

/**
 * Someone who may not be named here (hidden from this reader, or deleted): the neutral avatar with a person glyph, never
 * initials made from "Name not shown" or a "?". `size` as for any avatar: "sm" 20px, none 24px, "lg" 28px. Decoration only:
 * the text beside it says who it is not.
 */
export const UnknownAvatar = ({ size, className }: { size?: "sm" | "lg"; className?: string }) =>
  <span className={["avatar", "unknown", size, className].filter(Boolean).join(" ")} aria-hidden="true"><PersonIcon /></span>;

/** One of four tones, from the name, so a label keeps its colour wherever it is drawn (labels have no colour of their own): `data-tone` on a chip or a dot. */
export const labelTone = (name: string) => { let sum = 0; for (let at = 0; at < name.length; at++) sum += name.charCodeAt(at); return sum % 4; };

/**
 * Label chips, each name once (a project's and the workspace's may share one), at most `limit` and then "+n" with the others in
 * its tooltip. `fit`: in a row's one line only as many as there is room for (labelFit.ts).
 */
export function LabelChips({ names: all, limit = Infinity, fit = false }: { names: string[]; limit?: number; fit?: boolean }) {
  const names = [...new Set(all)];
  const group = useRef<HTMLSpanElement>(null);
  const kept = useLabelFit(group, Math.min(limit, names.length), names.length, fit);
  if (names.length === 0) return null;
  const rest = names.slice(kept);
  return <span ref={group} className="label-chips"><span className="visually-hidden">Labels: </span>
    {names.slice(0, limit).map((name, at) => <span key={at} className={at < kept ? "label-chip" : "label-chip folded"} data-tone={labelTone(name)}>{name}</span>)}
    {rest.length > 0 && <span className="label-chip more" {...tip(rest.join(", "))}>+{rest.length}<span className="visually-hidden"> more: {rest.join(", ")}</span></span>}
  </span>;
}

/** An open, readable issue blocks this one (ADR 0074). */
export const BlockedBadge = () => <span className="blocked"><BlockedIcon />Blocked</span>;
