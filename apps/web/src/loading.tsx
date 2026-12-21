import type { ReactNode } from "react";

/**
 * A part of the page waiting for its data (ADR 0164): a spinner beside the text that names what is loading. It stays a
 * status, so assistive technology hears the same text as before, and it fades in after a short delay, so an answer that
 * comes at once never flashes it. Only the part that waits shows it: the rest of the page stays usable.
 */
export function Loading({ children, className, inline = false }: { children: ReactNode; className?: string | undefined; inline?: boolean }) {
  const Tag = inline ? "span" : "p";
  return <Tag role="status" className={className ? `loading ${className}` : "loading"}><span className="spinner" aria-hidden="true" />{children}</Tag>;
}

const lines = (count: number) => Array.from({ length: count }, (_, i) => i);

/** Placeholder cards shaped like a column's cards while they load; hidden from assistive technology. */
export function SkeletonCards({ count = 3 }: { count?: number }) {
  return <ol className="cards skeleton-cards" aria-hidden="true">
    {lines(count).map((i) => <li key={i} className="skeleton-card">
      <span className="skeleton-line" style={{ inlineSize: i % 2 ? "70%" : "88%" }} /><span className="skeleton-line short" />
    </li>)}
  </ol>;
}

/** A board's outline while its columns load: a few columns of placeholder cards, and the status for assistive technology. */
export function SkeletonBoard({ label }: { label: string }) {
  return <div className="skeleton-board">
    <Loading className="visually-hidden">{label}</Loading>
    {lines(3).map((i) => <div key={i} className="skeleton-column" aria-hidden="true">
      <span className="skeleton-line head" /><SkeletonCards count={3 - i} />
    </div>)}
  </div>;
}

/** Placeholder rows shaped like an issue list's rows while they load, under the status that names what is loading. */
export function SkeletonRows({ label, count = 6 }: { label: string; count?: number }) {
  return <div className="skeleton-rows">
    <Loading>{label}</Loading>
    <ul className="issue-rows" aria-hidden="true">
      {lines(count).map((i) => <li key={i} className="issue-row skeleton-row">
        <span className="skeleton-line key" /><span className="skeleton-line" style={{ inlineSize: `${String(30 + ((i * 17) % 40))}%` }} />
      </li>)}
    </ul>
  </div>;
}
