import type { components } from "@schoty/sdk";
import { useQuery } from "@tanstack/react-query";
import { useEffect, useId, useState } from "react";
import { api, data, message } from "./api.ts";
import { Alert } from "./forms.tsx";
import { useKey, useScope } from "./issues.ts";
import { navigate, useRoute, type Route } from "./route.ts";
import { tip } from "./tooltip.ts";
import { NavIcon } from "@schoty/design-tokens";
import { Loading } from "./loading.tsx";

type Result = components["schemas"]["SearchResult"];
const groups: { kind: Result["kind"]; title: string }[] = [
  { kind: "issue", title: "Issues" }, { kind: "project", title: "Projects" }, { kind: "label", title: "Labels" }, { kind: "user", title: "People" },
];

function useSearch(text: string, limit: number) {
  const { workspace } = useScope();
  const key = useKey();
  const q = text.trim();
  return useQuery({
    queryKey: key("search", q, limit),
    enabled: q.length > 0 && q.length <= 200,
    staleTime: 10_000,
    queryFn: async ({ signal }) => data(await api.GET("/workspaces/{workspace}/search", { params: { path: { workspace }, query: { q, limit } }, signal })),
  });
}

/** An issue opens over the page the search started from (or the results), so closing it comes back there (V12-10). */
function open(route: Route, workspace: string, result: Result) {
  if (result.kind === "issue" && result.key) navigate({ ...route, issue: result.key });
  else if (result.kind === "project") navigate({ workspace, project: result.id });
}

/** The palette's shortcut as this device writes it. */
export const commandsKey = typeof navigator !== "undefined" && /Mac|iPhone|iPad/u.test(navigator.userAgent) ? "⌘K" : "Ctrl K";

/** Toolbar search with live suggestions. Enter opens the full grouped results. */
/** The top bar's search field; `onCommands` adds the ⌘K hint that opens the command palette (ADR 0133, discoverability). */
export function SearchBox({ onCommands }: { onCommands?: (() => void) | undefined } = {}) {
  const { workspace } = useScope();
  const route = useRoute();
  const [text, setText] = useState(route.q ?? "");
  const [debounced, setDebounced] = useState(text);
  const [focused, setFocused] = useState(false);
  const list = useId();
  useEffect(() => {
    const timer = setTimeout(() => { setDebounced(text); }, 200);
    return () => { clearTimeout(timer); };
  }, [text]);
  const suggestions = useSearch(debounced, 8);
  const items = focused && text.trim() ? suggestions.data?.items ?? [] : [];
  return <form role="search" className="search" onSubmit={(event) => {
    event.preventDefault();
    if (text.trim()) { setFocused(false); navigate({ workspace, q: text.trim() }); }
  }}>
    <label className="visually-hidden" htmlFor={`${list}-input`}>Search</label>
    <span className="search-icon" aria-hidden="true"><NavIcon name="search" /></span>
    <input id={`${list}-input`} type="search" placeholder="Search issues, projects, people" value={text} maxLength={200}
      role="combobox" aria-expanded={items.length > 0} aria-controls={list} aria-autocomplete="list"
      onChange={(event) => { setText(event.target.value); }} onFocus={() => { setFocused(true); }}
      onBlur={() => { setTimeout(() => { setFocused(false); }, 150); }} />
    {onCommands && <button type="button" className="search-commands" aria-keyshortcuts="Control+K Meta+K" {...tip("Commands")}
      onClick={onCommands}><span className="visually-hidden">Commands</span><kbd aria-hidden="true">{commandsKey}</kbd></button>}
    {items.length > 0 && <ul id={list} role="listbox" className="suggestions" aria-label="Suggestions">
      {items.map((item) => <li key={`${item.kind}:${item.id}`} role="option" aria-selected={false}>
        <button type="button" className="quiet" onMouseDown={(event) => { event.preventDefault(); }}
          onClick={() => { setFocused(false); open(route, workspace, item); }}>
          <span className="muted">{item.kind}</span> {item.key && <code>{item.key}</code>} {item.name}
        </button>
      </li>)}
    </ul>}
  </form>;
}

export function SearchResults({ q }: { q: string }) {
  const { workspace } = useScope();
  const route = useRoute();
  const results = useSearch(q, 50);
  return <section aria-labelledby="search-title">
    <h2 id="search-title">Results for “{q}”</h2>
    {results.error && <Alert>{message(results.error)}</Alert>}
    {results.isPending && <Loading>Searching…</Loading>}
    {results.data && results.data.items.length === 0 && <p>Nothing matches. Search looks at issue keys and numbers, titles, descriptions and comments, and at project, label and people names.</p>}
    {results.data && groups.map(({ kind, title }) => {
      const items = results.data.items.filter((item) => item.kind === kind);
      return items.length > 0 && <section key={kind} aria-label={title} className="result-group">
        <h3>{title}</h3>
        <ul className="records">{items.map((item) => <li key={item.id}>
          {kind === "issue" || kind === "project"
            ? <button className="quiet link" onClick={() => { open(route, workspace, item); }}>{item.key && <code>{item.key}</code>} {item.name}</button>
            : <span>{item.name}</span>}
          {item.snippet && <p className="muted">{item.snippet}</p>}
        </li>)}</ul>
      </section>;
    })}
  </section>;
}
