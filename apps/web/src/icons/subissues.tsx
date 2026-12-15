import type { ReactNode } from "react";

const Icon = ({ children }: { children: ReactNode }) => <svg className="icon" width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5"
  strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" focusable="false">{children}</svg>;

/** Outlined person for an unassigned sub-issue (ADR 0086), on the 16px stroke grid of @schoty/design-tokens. */
export const PersonIcon = () => <Icon><circle cx="8" cy="5.5" r="2.5" /><path d="M3.5 13.5c.5-2.4 2.3-3.75 4.5-3.75s4 1.35 4.5 3.75" /></Icon>;
/** Open the sub-issues as a list (ADR 0092): an arrow leaving its box. */
export const OpenListIcon = () => <Icon><path d="M9.5 2.5h4v4M13.5 2.5 8 8" /><path d="M12 9.5v3a1 1 0 0 1-1 1H3.5a1 1 0 0 1-1-1V5a1 1 0 0 1 1-1h3" /></Icon>;
/** A group header's chevron: right when the group is collapsed, turned down when open. */
export const GroupChevron = () => <Icon><path d="M6 4l4 4-4 4" /></Icon>;
