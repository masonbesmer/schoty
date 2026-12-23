import type { ReactNode } from "react";

/** A 20px stroke icon for the insert row's icon buttons (ADR 0086); the button carries the name. */
function Icon({ children }: { children: ReactNode }) {
  return <svg width="20" height="20" viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.5"
    strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" focusable="false">{children}</svg>;
}

export const AttachIcon = () => <Icon><path d="M15.5 9.5l-5.8 5.8a3.5 3.5 0 0 1-5-5l6.4-6.4a2.3 2.3 0 0 1 3.3 3.3l-6.3 6.3a1.2 1.2 0 0 1-1.7-1.7l5.6-5.6" /></Icon>;
/** The format menu's Link, at the size of its letters. */
export const FormatLinkIcon = () => <svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round"
  aria-hidden="true" focusable="false"><path d="M6.7 9.3a2.6 2.6 0 0 0 3.7 0l2.2-2.2a2.6 2.6 0 0 0-3.7-3.7l-.9.9M9.3 6.7a2.6 2.6 0 0 0-3.7 0L3.4 8.9a2.6 2.6 0 0 0 3.7 3.7l.9-.9" /></svg>;
export const TableIcon = () => <Icon><rect x="3" y="4" width="14" height="12" rx="1.5" /><path d="M3 8h14M3 12h14M7.7 4v12M12.3 4v12" /></Icon>;
export const MentionIcon = () => <Icon><circle cx="10" cy="10" r="3" /><path d="M13 7v4a2 2 0 0 0 4 0v-1a7 7 0 1 0-2.8 5.6" /></Icon>;
export const EmojiIcon = () => <Icon><circle cx="10" cy="10" r="7" /><path d="M7 11.5a3.5 3.5 0 0 0 6 0" /><path d="M7.5 8h0M12.5 8h0" strokeWidth="2" /></Icon>;
export const MoreIcon = () => <Icon><path d="M11 3H6a1.5 1.5 0 0 0-1.5 1.5v11A1.5 1.5 0 0 0 6 17h8a1.5 1.5 0 0 0 1.5-1.5V10M7.5 10h5M7.5 13h3M15 2.5v5M12.5 5h5" /></Icon>;
