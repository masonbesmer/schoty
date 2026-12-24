import type { ReactNode } from "react";

/** 16px stroke icons for the settings editors, drawn like the New issue dialog's caret. Decoration only: hidden from assistive tech. */
function Icon({ children }: { children: ReactNode }) {
  return <svg className="icon" width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5"
    strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" focusable="false">{children}</svg>;
}

/** Move a row up or down. */
export const UpIcon = () => <Icon><path d="M4.5 9.5 8 6l3.5 3.5" /></Icon>;
export const DownIcon = () => <Icon><path d="M4.5 6.5 8 10l3.5-3.5" /></Icon>;
