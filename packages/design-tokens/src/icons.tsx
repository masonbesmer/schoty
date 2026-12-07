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
