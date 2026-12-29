/**
 * Where am I (Laws of UX: working memory, Jakob's law, mental model).
 *
 *   <Breadcrumbs items={[{ label: "Atlas", to: { workspace, project } }, { label: "Board", to: { workspace, project, tab: "board" } }, { label: "ATL-12" }]} />
 *
 * The trail of places above the current one, as links, ending with the current page (not a link, `aria-current="page"`),
 * so a person never has to remember how they got here and can go back up in one step. A long trail keeps its first and
 * its last two items and folds the middle into "…" (a button that shows them), so it stays one line.
 */
import { useState } from "react";
import { follow, href, type Route } from "../route.ts";

export type Crumb = { label: string; to?: Route | undefined; href?: string | undefined };

export function Breadcrumbs({ items, label = "Breadcrumb", className }: { items: readonly Crumb[]; label?: string; className?: string | undefined }) {
  const [open, setOpen] = useState(false);
  const fold = !open && items.length > 4;
  const shown: (Crumb | "fold")[] = fold ? [items[0] as Crumb, "fold", ...items.slice(-2)] : [...items];
  return <nav aria-label={label} className={className ? `crumbs ux-crumbs ${className}` : "crumbs ux-crumbs"}>
    <ol>{shown.map((item, at) => {
      if (item === "fold") return <li key="fold"><button type="button" className="link crumbs-fold" aria-label={`Show ${String(items.length - 3)} more levels`} onClick={() => { setOpen(true); }}>…</button></li>;
      const last = at === shown.length - 1;
      const link = item.to ? href(item.to) : item.href;
      return <li key={`${String(at)}-${item.label}`}>
        {last || !link ? <span aria-current={last ? "page" : undefined}>{item.label}</span>
          : <a href={link} onClick={(event) => { if (item.to) follow(event, item.to); }}>{item.label}</a>}
      </li>;
    })}</ol>
  </nav>;
}
