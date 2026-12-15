import type { ReactNode } from "react";

/** 16px stroke icons for the New issue dialog (ADR 0088), drawn for Schoty. Decoration only: hidden from assistive tech. */
function Icon({ children }: { children: ReactNode }) {
  return <svg className="icon" width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5"
    strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" focusable="false">{children}</svg>;
}

/** The "›" between the header's project and template chips and "New issue". */
export const ChevronIcon = () => <Icon><path d="M6.5 4l4 4-4 4" /></Icon>;
/** The caret of a chip that opens a list. */
export const CaretIcon = () => <Icon><path d="M4.5 6.5 8 10l3.5-3.5" /></Icon>;
export const TemplateIcon = () => <Icon><rect x="3" y="2.5" width="10" height="11" rx="1.5" /><path d="M5.5 5.5h5M5.5 8h5M5.5 10.5h3" /></Icon>;
/** Set parent issue: a small issue above a bigger one. */
export const ParentIcon = () => <Icon><rect x="2.5" y="2.5" width="6" height="4" rx="1" /><path d="M5.5 6.5V11h2" /><rect x="7.5" y="9" width="6" height="4" rx="1" /></Icon>;
export const FieldsIcon = () => <Icon><path d="M2.5 4.5h6M11.5 4.5h2M2.5 11.5h2M7.5 11.5h6" /><circle cx="10" cy="4.5" r="1.5" /><circle cx="6" cy="11.5" r="1.5" /></Icon>;
export const PaperclipIcon = () => <Icon><path d="M12.5 7.5 8 12a3 3 0 0 1-4.2-4.2l5-5a2 2 0 0 1 2.8 2.8l-5 5a1 1 0 0 1-1.4-1.4l4.3-4.3" /></Icon>;
