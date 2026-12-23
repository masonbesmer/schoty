import type { ReactNode } from "react";

/** 16px stroke icons for the board and the project header (ADR 0091), drawn for Schoty. Decoration only: hidden from assistive tech. */
function Icon({ children }: { children: ReactNode }) {
  return <svg className="icon" width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5"
    strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" focusable="false">{children}</svg>;
}

/** The list view: three rows with bullets. */
export const ListViewIcon = () => <Icon><path d="M6 4h7.5M6 8h7.5M6 12h7.5" /><path d="M2.75 4h.01M2.75 8h.01M2.75 12h.01" strokeWidth="2" /></Icon>;
/** The board view: two columns of cards. */
export const BoardViewIcon = () => <Icon><rect x="2.5" y="2.5" width="4.5" height="8" rx="1" /><rect x="9" y="2.5" width="4.5" height="5" rx="1" /><path d="M9 11h4.5M2.5 13.5h4.5" /></Icon>;
/** View options: sort lines with an arrow. */
export const ViewOptionsIcon = () => <Icon><path d="M4 13V3M2 5l2-2 2 2" /><path d="M8.5 4.5h5M8.5 8h4M8.5 11.5h3" /></Icon>;
/** Card properties: two sliders. */
export const PropertiesIcon = () => <Icon><path d="M2.5 5h6M11.5 5h2M2.5 11h2M7.5 11h6" /><circle cx="10" cy="5" r="1.5" /><circle cx="6" cy="11" r="1.5" /></Icon>;
/** Export: an arrow down to a line. */
export const DownloadIcon = () => <Icon><path d="M8 2.5v7.5M4.75 7 8 10.25 11.25 7" /><path d="M2.75 13.25h10.5" /></Icon>;
/** Filter: a funnel. */
export const FilterIcon = () => <Icon><path d="M2.5 3h11l-4.25 5v4.5l-2.5 1.25V8z" /></Icon>;
/** No assignee: a person in outline. */
export const NoAssigneeIcon = () => <Icon><circle cx="8" cy="5.5" r="2.5" /><path d="M3.5 13.5c.6-2.3 2.4-3.5 4.5-3.5s3.9 1.2 4.5 3.5" /></Icon>;
/** Sub-issues: a ring, as a progress circle. */
export const SubIssuesIcon = () => <Icon><circle cx="8" cy="8" r="5.25" /></Icon>;
/** A date on a card. */
export const DateIcon = () => <Icon><rect x="2.5" y="3.5" width="11" height="10" rx="1.5" /><path d="M2.5 6.5h11M5.5 2v3M10.5 2v3" /></Icon>;
/** Checklist progress. */
export const ChecklistIcon = () => <Icon><rect x="2.5" y="2.5" width="11" height="11" rx="2" /><path d="M5.5 8.2l1.7 1.7 3.3-3.6" /></Icon>;
