import type { ReactNode } from "react";

/** 16px stroke icons for the issue's Activity (ADR 0086), drawn for Schoty. Always beside a visible or accessible name. */
const Icon = ({ children }: { children: ReactNode }) => <svg className="icon" width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor"
  strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" focusable="false">{children}</svg>;

const icons = {
  activity: <><rect x="2.5" y="3" width="11" height="10" rx="2" /><path d="M5 10l2-2.5 2 1.5 2.5-3" /></>,
  send: <path d="M2.5 8 13.5 2.5 11 13.5 8 9zM8 9l5.5-6.5" />,
  reply: <path d="M6.5 4 3 7.5 6.5 11M3 7.5h6a4 4 0 0 1 4 4V13" />,
  edit: <path d="M10.5 2.5l3 3L6 13H3v-3zM9 4l3 3" />,
  trash: <path d="M3 4.5h10M6.5 4.5V3h3v1.5M4.5 4.5l.7 9h5.6l.7-9" />,
  plus: <path d="M8 3v10M3 8h10" />,
  more: <path d="M3.5 8h.01M8 8h.01M12.5 8h.01" strokeWidth="2.25" />,
  link: <path d="M6.5 9.5l3-3M7 4.5l1-1a2.5 2.5 0 0 1 3.5 3.5l-1 1M9 11.5l-1 1a2.5 2.5 0 0 1-3.5-3.5l1-1" />,
  status: <><circle cx="8" cy="8" r="6" /><path d="M5.5 8.2l1.7 1.7 3.3-3.6" /></>,
  comment: <path d="M2.5 3.5h11v7.5h-6L4.5 13.5V11h-2z" />,
  git: <><circle cx="4.5" cy="3.5" r="1.5" /><circle cx="4.5" cy="12.5" r="1.5" /><circle cx="11.5" cy="6" r="1.5" /><path d="M4.5 5v6M11.5 7.5c0 2.5-4 2-7 3.5" /></>,
  attachment: <path d="M12.5 7.5 8 12a3 3 0 0 1-4.2-4.2l5-5a2 2 0 0 1 2.8 2.8l-5 5a1 1 0 0 1-1.4-1.4l4.3-4.3" />,
} as const;
export type ActivityIconName = keyof typeof icons;
export const ActivityIcon = ({ name }: { name: ActivityIconName }) => <Icon>{icons[name]}</Icon>;
