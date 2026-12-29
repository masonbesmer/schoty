import { useEffect, useState, type ReactNode } from "react";
import { waitClock } from "./waitClock.ts";

/*
 * Waiting (Laws of UX: Doherty threshold, aesthetic-usability). The rule for every wait in the app:
 *   - under 150ms (--wait-delay) nothing changes, so a quick answer never flashes a loader;
 *   - by 300ms the loader is fully shown: a skeleton shaped like what comes (ux/Skeleton.tsx, `SkeletonRows`, `SkeletonBoard`)
 *     where the shape is known, else `Loading` (a part) or `PageLoading` (a page);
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
 * spinner over text at reading size. Page loaders that follow each other fade in once (`oneWait`). Pages whose shape is known before their data show `SkeletonRows` or `SkeletonBoard`.
 */
export function PageLoading({ children, held = false }: { children: ReactNode; held?: boolean }) {
  return <div ref={held ? longWait : oneWait} className="page-loading"><p role="status" className="loading"><span className="spinner" aria-hidden="true" />{children}</p></div>;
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
    <Loading className="visually-hidden">{label}</Loading>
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
    <Loading className="visually-hidden">{label}</Loading>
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
