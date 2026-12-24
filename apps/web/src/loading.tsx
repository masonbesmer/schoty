import type { ReactNode } from "react";

/**
 * A part of the page waiting for its data (ADR 0164): a spinner beside the text that names what is loading. It stays a
 * status, so assistive technology hears the same text as before, and it fades in after a short delay, so an answer that
 * comes at once never flashes it. Only the part that waits shows it: the rest of the page stays usable. For a part of a
 * page; a whole page that waits shows `PageLoading` or a skeleton that fills it (ADR 0185).
 */
export function Loading({ children, className, inline = false }: { children: ReactNode; className?: string | undefined; inline?: boolean }) {
  const Tag = inline ? "span" : "p";
  return <Tag role="status" className={className ? `loading ${className}` : "loading"}><span className="spinner" aria-hidden="true" />{children}</Tag>;
}

/**
 * A whole page waiting for its data (ADR 0185): the status centred in the content area, which it fills, with a large
 * spinner over text at reading size. Pages whose shape is known before their data show `SkeletonRows` or `SkeletonBoard`.
 */
export function PageLoading({ children }: { children: ReactNode }) {
  return <div className="page-loading"><p role="status" className="loading"><span className="spinner" aria-hidden="true" />{children}</p></div>;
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

/** A board's outline while its columns load: columns of placeholder cards down the page, and the status for assistive technology. */
export function SkeletonBoard({ label }: { label: string }) {
  return <div className="skeleton-board skeleton-page">
    <Loading className="visually-hidden">{label}</Loading>
    {[4, 2, 5, 3, 1, 2].map((cards, i) => <div key={i} className="skeleton-column" aria-hidden="true">
      <span className="skeleton-line head" /><SkeletonCards count={cards} />
    </div>)}
  </div>;
}

/**
 * An issue list's outline while it loads (ADR 0185): placeholder rows down the page, shaped like the rows to come, and
 * the status for assistive technology. `table` draws the Issues page's rows (ADR 0183) in bordered groups; `wide` says its
 * list had two or more property columns the last time, so the page column is already as wide as it will be.
 */
export function SkeletonRows({ label, table = false, wide = false }: { label: string; table?: boolean; wide?: boolean }) {
  const row = (i: number) => <li key={i} className="issue-row skeleton-row">
    <span className="skeleton-line key" />
    <span className="skeleton-main">
      <span className="skeleton-line" style={{ inlineSize: `${String(28 + ((i * 17) % 34))}%` }} />
      {(table ? i % 4 !== 3 : true) && <span className="skeleton-line sub" style={{ inlineSize: table ? `${String(52 + ((i * 23) % 40))}%` : `${String(14 + ((i * 7) % 12))}%` }} />}
    </span>
    <span className="skeleton-line date" /><span className="skeleton-line age" />
  </li>;
  const group = (from: number, count: number) => <div key={from} className="skeleton-group">
    <div className="group-head"><span className="skeleton-line head" /></div>
    <ul className="issue-rows">{lines(count).map((i) => row(from + i))}</ul>
  </div>;
  return <div className="skeleton-rows skeleton-page" data-layout={table ? "table" : undefined} data-wide={table && wide ? "" : undefined}>
    <Loading className="visually-hidden">{label}</Loading>
    <div className="skeleton-fill" aria-hidden="true">
      {table ? [group(0, 4), group(4, 16)] : <ul className="issue-rows">{lines(18).map(row)}</ul>}
    </div>
  </div>;
}
