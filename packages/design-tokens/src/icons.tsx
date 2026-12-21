import type { ReactNode } from "react";
import type { StatusCategory } from "./color.ts";

export type Priority = "urgent" | "high" | "medium" | "low" | "none";

/** A 16px stroke icon in the current text colour. Icons are never the only signal (ADR 0073), so they are hidden from assistive tech. */
function Icon({ children }: { children: ReactNode }) {
  return <svg className="icon" width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5"
    strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" focusable="false">{children}</svg>;
}

const status: Record<StatusCategory, ReactNode> = {
  backlog: <circle cx="8" cy="8" r="6" strokeDasharray="2 2.7" />,
  todo: <circle cx="8" cy="8" r="6" />,
  active: <><circle cx="8" cy="8" r="6" /><path d="M8 4.5a3.5 3.5 0 0 1 0 7z" fill="currentColor" stroke="none" /></>,
  done: <><circle cx="8" cy="8" r="6" /><path d="M5.5 8.2l1.7 1.7 3.3-3.6" /></>,
  canceled: <><circle cx="8" cy="8" r="6" /><path d="M6 6l4 4M10 6l-4 4" /></>,
};

const priority: Record<Exclude<Priority, "none">, ReactNode> = {
  urgent: <path d="M4 8l4-4 4 4M4 12l4-4 4 4" />,
  high: <path d="M4 10l4-4 4 4" />,
  medium: <path d="M4 6h8M4 10h8" />,
  low: <path d="M4 6l4 4 4-4" />,
};

const type: Record<string, ReactNode> = {
  task: <><rect x="3" y="3" width="10" height="11" rx="1.5" /><path d="M6 2v2h4V2M5.5 9l1.8 1.8 3.2-3.6" /></>,
  bug: <><ellipse cx="8" cy="9.5" rx="3.5" ry="4.5" /><path d="M8 5v9M6 5.5 4.5 3M10 5.5 11.5 3M4.5 8.5h-2M11.5 8.5h2M4.7 11.5l-2 1.5M11.3 11.5l2 1.5" /></>,
  story: <path d="M8 4.5C6.5 3.5 4.5 3 2.5 3v9.5c2 0 4 .5 5.5 1.5 1.5-1 3.5-1.5 5.5-1.5V3c-2 0-4 .5-5.5 1.5zM8 4.5V14" />,
  epic: <path d="M8 2.5l6 3-6 3-6-3zM2 8.5l6 3 6-3M2 11.5l6 3 6-3" />,
};

export const StatusIcon = ({ category }: { category: StatusCategory }) => <Icon>{status[category]}</Icon>;

/** No icon for "none": the label alone says it. */
export const PriorityIcon = ({ priority: value }: { priority: Priority }) => value === "none" ? null : <Icon>{priority[value]}</Icon>;

/** Built-in types have their own icon; custom types get a plain square. */
export const TypeIcon = ({ type: key }: { type: string }) => <Icon>{type[key] ?? <rect x="3" y="3" width="10" height="10" rx="2" />}</Icon>;

/** Blocked by another issue: a circle with a bar, drawn next to the word "Blocked". */
export const BlockedIcon = () => <Icon><circle cx="8" cy="8" r="6" /><path d="M5 8h6" /></Icon>;

/**
 * Sidebar and navigation icons (V12-10), drawn for Schoty from plain shapes on the same 16px grid. Each sits next to
 * its visible or visually hidden label, never alone.
 */
const nav = {
  "my-work": <><circle cx="8" cy="5.5" r="2.5" /><path d="M3 13.5c.6-2.6 2.6-4 5-4s4.4 1.4 5 4" /></>,
  inbox: <><path d="M2.5 9.5 4 3.5h8l1.5 6v3.5h-11z" /><path d="M2.5 9.5h3.5l.8 1.5h2.4l.8-1.5h3.5" /></>,
  approvals: <><path d="M8 2 13 4v4c0 3-2.2 5-5 6-2.8-1-5-3-5-6V4z" /><path d="M5.8 8.2l1.6 1.6 2.9-3.2" /></>,
  agents: <><rect x="3" y="5" width="10" height="8" rx="2" /><path d="M8 5V2.5M6 9h0M10 9h0M1.5 8.5v2M14.5 8.5v2" strokeWidth="2" /></>,
  dashboards: <><rect x="2.5" y="2.5" width="4.5" height="6" rx="1" /><rect x="9" y="2.5" width="4.5" height="3.5" rx="1" /><rect x="2.5" y="10.5" width="4.5" height="3" rx="1" /><rect x="9" y="8" width="4.5" height="5.5" rx="1" /></>,
  issues: <path d="M5.5 4h8M5.5 8h8M5.5 12h8M2.5 4h0M2.5 8h0M2.5 12h0" />,
  boards: <><rect x="2" y="2.5" width="3.3" height="11" rx="1" /><rect x="6.35" y="2.5" width="3.3" height="7.5" rx="1" /><rect x="10.7" y="2.5" width="3.3" height="9" rx="1" /></>,
  milestones: <path d="M3.5 14V2.5M3.5 3h8l-1.8 2.75L11.5 8.5h-8" />,
  backlog: <path d="M2.5 3.5h11M2.5 7h11M2.5 10.5h7M11.5 10v3.5M10 12l1.5 1.5L13 12" />,
  epics: <path d="M8 2.5l6 3-6 3-6-3zM2 8.5l6 3 6-3M2 11.5l6 3 6-3" />,
  /* Two vertical sliders (ADR 0091): settings. */
  settings: <><path d="M5 2v4.5M5 9.5V14M11 2v2M11 7v7" /><circle cx="5" cy="8" r="1.5" /><circle cx="11" cy="5.5" r="1.5" /></>,
  /* ADR 0091's top rows: my issues (a target), all issues (a checked box), all projects (a list), labels (a tag). */
  "my-issues": <><circle cx="8" cy="8" r="5.5" /><circle cx="8" cy="8" r="2" /></>,
  "all-issues": <><rect x="2.5" y="2.5" width="11" height="11" rx="2" /><path d="M5.5 8.2l1.7 1.7 3.3-3.6" /></>,
  projects: <path d="M5.5 4h8M5.5 8h8M5.5 12h8M2.5 4h.5M2.5 8h.5M2.5 12h.5" />,
  labels: <><path d="M2.5 2.5h5.2l5.8 5.8-5.2 5.2-5.8-5.8z" /><circle cx="5.3" cy="5.3" r=".9" /></>,
  plus: <path d="M8 3v10M3 8h10" />,
  search: <><circle cx="7" cy="7" r="4.5" /><path d="M10.5 10.5 14 14" /></>,
  sidebar: <><rect x="2" y="2.5" width="12" height="11" rx="1.5" /><path d="M6 2.5v11" /></>,
  menu: <path d="M2.5 4h11M2.5 8h11M2.5 12h11" />,
  expand: <path d="M6 4l4 4-4 4" />,
  /* A due date that has passed (ADR 0166): always beside the words "overdue" or "late". */
  clock: <><circle cx="8" cy="8" r="5.75" /><path d="M8 4.75V8l2 1.5" /></>,
  /* Today, on My work (ADR 0166). */
  today: <><rect x="2.5" y="3.5" width="11" height="10" rx="1.5" /><path d="M2.5 6.5h11M5.5 2v3M10.5 2v3" /><circle cx="8" cy="10" r="1" fill="currentColor" stroke="none" /></>,
} as const;
export type NavIconName = keyof typeof nav;
export const NavIcon = ({ name }: { name: NavIconName }) => <Icon>{nav[name]}</Icon>;
