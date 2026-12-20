import type { ReactNode } from "react";

/** 16px stroke icons for the approval cards, drawn for Schoty. Decoration only: hidden from assistive tech. */
function Icon({ children }: { children: ReactNode }) {
  return <svg className="icon" width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5"
    strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" focusable="false">{children}</svg>;
}

/** A warning triangle: the expiry is close; the words beside it say so. */
export const WarningIcon = () => <Icon><path d="M8 2.5 14 13H2z" /><path d="M8 6.5v3M8 11.25h.01" /></Icon>;
