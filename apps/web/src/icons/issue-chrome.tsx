import type { ReactNode } from "react";

/** 16px stroke icons for the issue header and properties (ADR 0086), drawn for Schoty. Decoration only: hidden from assistive tech. */
function Icon({ children }: { children: ReactNode }) {
  return <svg className="icon" width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5"
    strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" focusable="false">{children}</svg>;
}

export const CloseIcon = () => <Icon><path d="M4 4l8 8M12 4l-8 8" /></Icon>;
export const LinkIcon = () => <Icon><path d="M7 9a2.5 2.5 0 0 0 3.5 0l2.3-2.3a2.5 2.5 0 0 0-3.5-3.5L8.5 4M9 7a2.5 2.5 0 0 0-3.5 0L3.2 9.3a2.5 2.5 0 0 0 3.5 3.5l.8-.8" /></Icon>;
/** A window with its right-hand panel: shows or hides the properties aside. */
export const AsideIcon = () => <Icon><rect x="2" y="2.5" width="12" height="11" rx="1.5" /><path d="M10 2.5v11" /></Icon>;
export const PersonIcon = () => <Icon><circle cx="8" cy="5.5" r="2.5" /><path d="M3 13.5c.6-2.6 2.6-4 5-4s4.4 1.4 5 4" /></Icon>;
export const TagIcon = () => <Icon><path d="M2.5 2.5h5l6 6-5 5-6-6z" /><circle cx="5.5" cy="5.5" r=".75" /></Icon>;
export const CalendarIcon = () => <Icon><rect x="2.5" y="3.5" width="11" height="10" rx="1.5" /><path d="M2.5 6.5h11M5.5 2v3M10.5 2v3" /></Icon>;
/** No priority set: three faint dashes. */
export const NoPriorityIcon = () => <Icon><path d="M3.5 8h1.5M7.25 8h1.5M11 8h1.5" /></Icon>;
