/**
 * Content-shaped waiting (Laws of UX: Doherty threshold, aesthetic-usability, selective attention).
 *
 *   {query.isPending ? <SkeletonList label="Loading members" rows={6} /> : <Members … />}
 *   <SkeletonText lines={3} />   <SkeletonGrid label="Loading projects" count={6} />   <SkeletonTable label="Loading tokens" columns={4} />
 *
 * The rule for every wait: show nothing for the first --wait-delay (150ms), so a quick answer never flashes a loader; by 300ms
 * the placeholder is fully in; it has the shape and size of what will come, so nothing moves when the data lands (no layout
 * shift); it pulses gently, and stands still under reduced motion. A whole page uses `PageLoading` or `SkeletonRows` /
 * `SkeletonBoard` (loading.tsx); a part of a page one of these; a button its own busy state (`Button busy`); a wait of known
 * size a `ProgressBar`. Each skeleton has one status for assistive tech (`label`) and hides its bars from it.
 */
import type { CSSProperties } from "react";

const widths = ["92%", "78%", "86%", "64%", "71%", "83%", "58%"];
const bar = (inlineSize: string, kind = "") => <span className={`skeleton-line${kind ? ` ${kind}` : ""}`} style={{ inlineSize }} />;
const status = (label: string | undefined) => label && <span role="status" className="visually-hidden">{label}</span>;

/** Lines of text, the last one shorter, like a paragraph. */
export function SkeletonText({ lines = 3, label }: { lines?: number; label?: string | undefined }) {
  return <div className="ux-skeleton ux-skeleton-text">{status(label)}
    <span aria-hidden="true">{Array.from({ length: lines }, (_, at) => <span key={at}>{bar(at === lines - 1 ? "48%" : widths[at % widths.length] ?? "80%")}</span>)}</span>
  </div>;
}

/** Rows of a list: a mark, a line of text and a short line at the end, `rows` high at --row each (or `tall` two-line rows). */
export function SkeletonList({ rows = 5, label, tall = false }: { rows?: number; label: string; tall?: boolean }) {
  return <div className="ux-skeleton">{status(label)}
    <ul className={tall ? "ux-skeleton-list tall" : "ux-skeleton-list"} aria-hidden="true">
      {Array.from({ length: rows }, (_, at) => <li key={at}>
        <span className="skeleton-line face" />
        <span className="ux-skeleton-main">{bar(widths[at % widths.length] ?? "80%")}{tall && bar("40%", "sub")}</span>
        {bar("3.5rem", "sub")}
      </li>)}
    </ul>
  </div>;
}

/** Cards of a grid (projects, dashboards, agents), each with a heading line, two lines of text and a foot. */
export function SkeletonGrid({ count = 3, label, minWidth = "16rem" }: { count?: number; label: string; minWidth?: string }) {
  return <div className="ux-skeleton">{status(label)}
    <ul className="ux-skeleton-cards" aria-hidden="true" style={{ "--ux-card-min": minWidth } as CSSProperties}>
      {Array.from({ length: count }, (_, at) => <li key={at} className="skeleton-card">{bar("42%")}{bar(widths[at % widths.length] ?? "80%", "sub")}{bar("66%", "sub")}{bar("28%", "sub")}</li>)}
    </ul>
  </div>;
}

/** A table with `columns` columns and `rows` rows, its header row drawn as faint bars, each row as tall as a real one. */
export function SkeletonTable({ columns = 4, rows = 5, label }: { columns?: number; rows?: number; label: string }) {
  const cells = Array.from({ length: columns }, (_, at) => at);
  return <div className="ux-skeleton">{status(label)}
    <table className="issues ux-skeleton-table" aria-hidden="true">
      <thead><tr>{cells.map((at) => <th key={at}>{bar(at === 0 ? "40%" : "60%", "sub")}</th>)}</tr></thead>
      <tbody>{Array.from({ length: rows }, (_, row) => <tr key={row}>{cells.map((at) => <td key={at}>{bar(at === 0 ? widths[row % widths.length] ?? "80%" : "55%")}</td>)}</tr>)}</tbody>
    </table>
  </div>;
}
