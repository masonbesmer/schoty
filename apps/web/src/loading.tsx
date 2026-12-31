import { useEffect, useState, type ReactNode } from "react";
import { waitClock } from "./waitClock.ts";

/*
 * Waiting (Laws of UX: Doherty threshold, aesthetic-usability). The rule for every wait in the app:
 *   - under 150ms (--wait-delay) nothing changes, so a quick answer never flashes a loader;
 *   - by 300ms the loader is fully shown: a skeleton shaped like what comes (ux/Skeleton.tsx, `SkeletonRows`, `SkeletonBoard`,
 *     and `Loading` / `PageLoading`, which draw an outline by `shape`: text, list, table, grid, form, editor or page);
 *   - a pressed control says busy at once (ux/Button.tsx `busy`), a reversible change shows its result at once (optimistic);
 *   - a wait of known size shows how far it is (`ProgressBar`);
 *   - nothing moves when the data lands, and under reduced motion nothing pulses or spins.
 * The CSS animations here do the delay themselves; `useShownAfter` is the same rule for something drawn by script.
 */

/** True once `active` has lasted `delay` ms (150 by default); false again as soon as it ends. For a wait drawn by script. */
export function useShownAfter(active: boolean, delay = 150): boolean {
  const [was, setWas] = useState(active);
  const [shown, setShown] = useState(false);
  if (was !== active) { setWas(active); setShown(false); }
  useEffect(() => {
    if (!active) return;
    const timer = setTimeout(() => { setShown(true); }, delay);
    return () => { clearTimeout(timer); };
  }, [active, delay]);
  return active && shown;
}

/** What every stage before a page says, the words of index.html: they do not change under the spinner (R01-4). */
export const booting = "Loading Schoty…";

// index.html's loader started the first wait: its fade has run since then.
const boot = typeof document === "undefined" ? undefined : document.querySelector(".boot > .loading")?.getAnimations()[0]?.currentTime;
const clock = waitClock(typeof boot === "number" ? performance.now() - boot : undefined);

/**
 * The ref of a loader that stands for a whole page: it goes on with the wait of the loader it takes over from, so the wait
 * reads as one loader and not as a row of blinks. styles.css reads `--loading-delay`; `Loading`, for a part of a page, has
 * its own delay.
 */
const waitSince = (waited: number) => (element: HTMLElement | null) => {
  if (!element) return undefined;
  element.style.setProperty("--loading-delay", `${String(clock.begin(performance.now(), waited))}ms`);
  return () => {
    clock.end();
    requestAnimationFrame(() => { clock.frame(); });
  };
};
const oneWait = waitSince(0);
/** A page that comes on screen with its loader, after the page before it stayed for a while (ADR 0188 §6): the loader is there at once. */
const longWait = waitSince(1000);

/**
 * The shape a wait takes until its content lands (Doherty threshold): the outline of what comes, so nothing moves when it is
 * there. "text" (lines of a paragraph), "list" (rows), "table" (a header and rows), "grid" (cards), "form" (labels and
 * fields), "editor" (a text box of the editor's height), "page" (a title, a paragraph and rows) or "spinner" (a spinner beside
 * the words, for a wait inside a line of text).
 */
export type LoadShape = "text" | "list" | "table" | "grid" | "form" | "editor" | "page" | "spinner";

/** The shape of a wait whose caller named none, read from what it says is loading ("Loading editor…", "Loading runs…"). */
export function shapeOf(words: ReactNode, fallback: LoadShape): LoadShape {
  const text = typeof words === "string" ? words.toLowerCase() : "";
  if (/\beditor\b/u.test(text)) return "editor";
  if (/\b(notes|description|summary|text|preview)\b/u.test(text)) return "text";
  if (/\b(settings|form)\b/u.test(text)) return "form";
  return fallback;
}

/** The one status a wait says to assistive technology; it is said only once the wait has lasted --wait-delay (ux.css). */
const Status = ({ children, inline = false }: { children: ReactNode; inline?: boolean }) => {
  const Tag = inline ? "span" : "p";
  return <Tag role="status" className="loading visually-hidden"><span className="spinner" aria-hidden="true" />{children}</Tag>;
};

const widths = ["92%", "78%", "86%", "64%", "71%", "83%"];
/** The bars of a shape, hidden from assistive technology (the status speaks for them). */
function Outline({ shape, rows }: { shape: Exclude<LoadShape, "spinner">; rows?: number | undefined }) {
  const count = (fallback: number) => lines(rows ?? fallback);
  switch (shape) {
    case "editor": return <div className="load-outline load-editor" aria-hidden="true">{bar("62%")}{bar("44%")}</div>;
    case "text": return <div className="load-outline load-text" aria-hidden="true">{count(3).map((i, _, all) => <span key={i}>{bar(i === all.length - 1 ? "48%" : widths[i % widths.length] ?? "80%")}</span>)}</div>;
    case "form": return <div className="load-outline load-form" aria-hidden="true">{count(3).map((i) => <span key={i} className="load-field">{bar(`${String(18 + ((i * 11) % 14))}%`, "sub")}<span className="load-box" /></span>)}
      <span className="load-button" /></div>;
    case "grid": return <ul className="load-outline ux-skeleton-cards" aria-hidden="true">{count(3).map((i) => <li key={i} className="skeleton-card">{bar("42%")}{bar(widths[i % widths.length] ?? "80%", "sub")}{bar("66%", "sub")}{bar("28%", "sub")}</li>)}</ul>;
    case "table": return <table className="load-outline issues ux-skeleton-table" aria-hidden="true">
      <thead><tr>{lines(4).map((c) => <th key={c}>{bar(c === 0 ? "40%" : "60%", "sub")}</th>)}</tr></thead>
      <tbody>{count(5).map((r) => <tr key={r}>{lines(4).map((c) => <td key={c}>{bar(c === 0 ? widths[r % widths.length] ?? "80%" : "55%")}</td>)}</tr>)}</tbody>
    </table>;
    case "page": return <div className="load-outline load-page" aria-hidden="true">
      <span className="load-title">{bar("34%", "head")}</span>
      <span className="load-text">{bar("72%", "sub")}{bar("58%", "sub")}</span>
      <Outline shape="list" rows={rows ?? 6} />
    </div>;
    case "list": return <ul className="load-outline ux-skeleton-list" aria-hidden="true">{count(4).map((i) => <li key={i}>
      <span className="skeleton-line face" /><span className="ux-skeleton-main">{bar(widths[i % widths.length] ?? "80%")}</span>{bar("3.5rem", "sub")}</li>)}</ul>;
  }
}

/**
 * A part of the page waiting for its data (ADR 0164): by default the outline of what comes (`shape`, else read from the
 * words: "Loading editor…" is an editor-sized box, other waits are rows), never a spinner over an empty area. The words stay
 * the status, so assistive technology hears the same text as before; it fades in after --wait-delay, so an answer that comes
 * at once never flashes it. Only the part that waits shows it: the rest of the page stays usable. `inline` (a wait inside a
 * line of text) and `shape="spinner"` keep the spinner beside the words; `className="visually-hidden"` says the status only,
 * for a page whose outline is drawn already. `rows` sets how many rows or lines the outline has.
 */
export function Loading({ children, className, inline = false, shape: asked, rows }: {
  children: ReactNode; className?: string | undefined; inline?: boolean; shape?: LoadShape | undefined; rows?: number | undefined;
}) {
  const shape = inline ? "spinner" : asked ?? shapeOf(children, "list");
  if (className?.split(" ").includes("visually-hidden")) return <Status inline={inline}>{children}</Status>;
  if (shape === "spinner") {
    const Tag = inline ? "span" : "p";
    return <Tag role="status" className={className ? `loading ${className}` : "loading"}><span className="spinner" aria-hidden="true" />{children}</Tag>;
  }
  return <div className={className ? `ux-skeleton load-part ${className}` : "ux-skeleton load-part"}><Status>{children}</Status><Outline shape={shape} rows={rows} /></div>;
}

/**
 * A whole page waiting for its data (ADR 0185): the outline of the page that comes (`shape`, default "page": a title, a
 * paragraph and rows; "table", "list", "grid", "form" or "text" where the page is one of those), filling the content area so
 * nothing moves when it lands, with the words as its status. Page loaders that follow each other fade in once (`oneWait`).
 * `shape="spinner"` keeps the large centred spinner over the words, for a wait whose page is not known yet (a code chunk).
 * Pages whose shape is known in detail show `SkeletonRows` or `SkeletonBoard`.
 */
export function PageLoading({ children, held = false, shape: asked, rows }: { children: ReactNode; held?: boolean; shape?: LoadShape | undefined; rows?: number | undefined }) {
  const shape = asked ?? shapeOf(children, "page");
  if (shape === "spinner") return <div ref={held ? longWait : oneWait} className="page-loading"><p role="status" className="loading"><span className="spinner" aria-hidden="true" />{children}</p></div>;
  return <div ref={held ? longWait : oneWait} className="skeleton-page load-page-wait"><Status>{children}</Status><Outline shape={shape} rows={rows} /></div>;
}

const lines = (count: number) => Array.from({ length: count }, (_, i) => i);

const bar = (inlineSize: string, kind?: string) => <span className={kind ? `skeleton-line ${kind}` : "skeleton-line"} style={{ inlineSize }} />;

/** Placeholder cards the size of a column's cards (a head, a title, chips) while they load; hidden from assistive technology. */
export function SkeletonCards({ count = 3 }: { count?: number }) {
  return <ol className="cards skeleton-cards" aria-hidden="true">
    {lines(count).map((i) => <li key={i} className="skeleton-card">
      {bar("38%", "sub")}{bar(i % 2 ? "70%" : "88%")}{i % 3 !== 1 && bar("46%")}{bar("30%", "sub")}
    </li>)}
  </ol>;
}

/**
 * A board's outline while its columns load: the lanes of the default workflow's board where the real ones will stand
 * (board.css), with placeholder cards down the page, and the status for assistive technology.
 */
export function SkeletonBoard({ label }: { label: string }) {
  return <div ref={oneWait} className="skeleton-board skeleton-page">
    <Status>{label}</Status>
    {[4, 2, 5, 3].map((cards, i) => <div key={i} className="skeleton-column" aria-hidden="true">
      <span className="skeleton-column-head">{bar("45%")}</span><SkeletonCards count={cards} />
    </div>)}
  </div>;
}

/**
 * An issue list's outline while it loads (ADR 0185): placeholder rows down the page and the status for assistive
 * technology. The rows are built from the real rows' own slots (`IssueRows.tsx`, lists.css), so every bar stands where its
 * value will, and the slots a narrow list drops are dropped here too. `table` draws the Issues page's layout (ADR 0183) with
 * its column names; `grouped` draws the bordered groups of a grouped list (the table's default).
 */
export function SkeletonRows({ label, table = false, grouped = table }: { label: string; table?: boolean; grouped?: boolean }) {
  const row = (i: number) => {
    const second = table ? i % 4 !== 3 && `${String(52 + ((i * 23) % 40))}%` : `${String(14 + ((i * 7) % 12))}%`;
    return <li key={i} className="issue-row skeleton-row">
      {table && <span className="row-check" />}<span className="row-priority" />
      {table && <span className="row-key">{bar("4rem")}</span>}
      <span className="row-main">
        <span className="row-title">{bar(`${String(28 + ((i * 17) % 34))}%`)}</span>
        {second && <span className="skeleton-second">{bar(second, "sub")}</span>}
      </span>
      <span className="row-meta"><span className="row-due">{bar("4.5rem")}</span><span className="row-people">{bar("1.75rem", "face")}</span></span>
      {table && <><span className="t-cell t-age">{bar("2.5rem")}</span><span className="t-cell t-age t-created">{bar("2.5rem")}</span></>}
      <span className="t-menu" />
    </li>;
  };
  const group = (from: number, count: number) => <div key={from} className="issue-group">
    <div className="group-head">{table && <span className="row-check" />}{bar("7rem", "head")}</div>
    <ul className="issue-rows">{lines(count).map((i) => row(from + i))}</ul>
  </div>;
  return <div ref={oneWait} className="skeleton-rows skeleton-page" data-layout={table ? "table" : undefined}>
    <Status>{label}</Status>
    <div className="issue-list" data-layout={table ? "table" : undefined} aria-hidden="true">
      {table && <div className="issue-row row-table-head">
        <span className="row-check" /><span className="row-priority" /><span className="row-key">Key</span><span className="row-main">Title</span>
        <span className="row-meta"><span className="row-due">Due</span><span className="row-people">Assignees</span></span>
        <span className="t-cell t-age">Updated</span><span className="t-cell t-age t-created">Created</span><span className="t-menu" />
      </div>}
      {grouped ? [group(0, 4), group(4, 16)] : <ul className="issue-rows">{lines(18).map(row)}</ul>}
    </div>
  </div>;
}
