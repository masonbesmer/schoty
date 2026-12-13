import type { ReactNode } from "react";

/** 16px stroke icons for the issue view (ADR 0089), drawn for Schoty. Decoration only: hidden from assistive tech. */
function Icon({ children }: { children: ReactNode }) {
  return <svg className="icon" width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5"
    strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" focusable="false">{children}</svg>;
}

export const ChevronLeft = () => <Icon><path d="M9.5 4l-4 4 4 4" /></Icon>;
export const ChevronRight = () => <Icon><path d="M6.5 4l4 4-4 4" /></Icon>;
/** A related issue: a checked box, as Huly marks issues in its relation rows. */
export const IssueIcon = () => <Icon><rect x="2.5" y="2.5" width="11" height="11" rx="2" /><path d="M5.5 8.2l1.7 1.7 3.3-3.6" /></Icon>;
