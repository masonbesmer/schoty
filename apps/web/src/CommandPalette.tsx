import { useEffect, useId, useState, type KeyboardEvent } from "react";
import { flushSync } from "react-dom";
import { Dialog } from "./Dialog.tsx";
import { isWorkspaceAdmin, useScope, useViews } from "./issues.ts";
import type { Theme } from "./prefs.ts";
import { navigate } from "./route.ts";
import { Keys, shortcutOf, shortcuts, type ShortcutAction } from "./shortcuts.tsx";

export type Command = { id: string; group: string; label: string; run: () => void; keys?: string[] | undefined };

let pageCommands: Command[] = [];
/**
 * Commands of the page on screen, listed first while it is shown: the board or view "…" menu registers its items, so
 * each one is also reachable from ⌘K (docs/28). One page registers at a time; its commands go when it unmounts.
 */
export function usePageCommands(commands: Command[]) {
  useEffect(() => { pageCommands = commands; return () => { pageCommands = []; }; });
}

/** Opens on Ctrl+K or Cmd+K anywhere in the workspace; `on` is false where there is none to act on. */
export function usePaletteShortcut(open: () => void, on: boolean) {
  useEffect(() => {
    if (!on) return;
    const listener = (event: globalThis.KeyboardEvent) => {
      if ((event.ctrlKey || event.metaKey) && !event.altKey && event.key.toLowerCase() === "k") {
        event.preventDefault();
        open();
      }
    };
    window.addEventListener("keydown", listener);
    return () => { window.removeEventListener("keydown", listener); };
  }, [open, on]);
}

export function CommandPalette({ onClose, theme, setTheme, signOut, run: act }: {
  onClose: () => void; theme: string; setTheme: (theme: Theme) => void; signOut: () => void; run: (action: ShortcutAction) => void;
}) {
  const { workspace, role, projects } = useScope();
  const views = useViews();
  const [text, setText] = useState("");
  const [active, setActive] = useState(0);
  const list = useId();
  const go = (route: Parameters<typeof navigate>[0]) => () => { navigate(route); };
  const query = text.trim();
  const commands: Command[] = [
    ...pageCommands,
    // The navigator's destinations by name (A17-12): "my issues", "issues", "epics", "milestones", "labels" find them.
    ...([["home", "My work"], ["my-issues", "My issues"], ["issues", "All issues"], ["inbox", "Inbox"], ["labels", "Labels"], ["dashboards", "Dashboards"],
      ["approvals", "Approvals"], ["agents", "Agents"]] as const).map(([page, label]) => ({ id: `page:${page}`, group: "Pages", label, run: go({ workspace, page }) })),
    { id: "page:projects", group: "Pages", label: "All projects", run: go({ workspace }) },
    ...projects.map((p) => ({ id: `project:${p.id}`, group: "Projects", label: `${p.key} ${p.name}`, run: go({ workspace, project: p.id }) })),
    ...projects.flatMap((p) => (["issues", "epics", "milestones"] as const).map((tab) => ({ id: `${tab}:${p.id}`, group: "Projects",
      label: `${tab.charAt(0).toUpperCase()}${tab.slice(1)} in ${p.name}`, run: go({ workspace, project: p.id, tab }) }))),
    // A project's views carry its name: every project has a "Board" (A04-8).
    ...(views.data ?? []).map((v) => {
      const project = v.scope === "project" ? projects.find((p) => p.id === v.scopeId) : undefined;
      return { id: `view:${v.id}`, group: "Views", label: project ? `${v.name} in ${project.name}` : v.name, run: go({ workspace, view: v.id }) };
    }),
    ...projects.map((p) => ({ id: `trash:${p.id}`, group: "Projects", label: `Trash in ${p.name}`, run: go({ workspace, project: p.id, trash: true }) })),
    ...projects.filter((p) => p.capabilities.mutateIssues)
      .map((p) => ({ id: `csv:${p.id}`, group: "Projects", label: `Import CSV into ${p.name}`, run: go({ workspace, project: p.id, csv: true }) })),
    { id: "settings:projects", group: "Settings", label: "Settings: Projects", run: go({ workspace, settings: "projects" }), keys: shortcutOf("settings") },
    ...(isWorkspaceAdmin(role) ? [
      { id: "settings:members", group: "Settings", label: "Settings: Members", run: go({ workspace, settings: "members" }) },
      { id: "settings:fields", group: "Settings", label: "Settings: Types and fields", run: go({ workspace, settings: "fields" }) },
      { id: "settings:workflows", group: "Settings", label: "Settings: Workflows", run: go({ workspace, settings: "workflows" }) },
    ] : []),
    ...([["light", "Light"], ["dark", "Dark"], ["system", "Match system"]] as const).map(([value, name]) =>
      ({ id: `theme:${value}`, group: "Appearance", label: `Theme: ${name}${value === theme ? " (current)" : ""}`, run: () => { setTheme(value); } })),
    { id: "account", group: "Account", label: "Account and security", run: () => { location.assign("/account"); } },
    { id: "sign-out", group: "Account", label: "Sign out", run: signOut },
    ...shortcuts.filter((item) => item.action !== "settings" && (item.action !== "new-issue" || projects.some((p) => p.capabilities.mutateIssues)))
      .map((item) => ({ id: `shortcut:${item.action}`, group: "Shortcuts", label: item.label, keys: item.keys, run: () => { act(item.action); } })),
  ];
  const words = query.toLowerCase().split(/\s+/u).filter(Boolean);
  // Matching commands come first; a full-text search is always the last choice.
  const matches = [
    ...commands.filter((c) => words.every((word) => c.label.toLowerCase().includes(word))).slice(0, 11),
    ...(query ? [{ id: "search", group: "Search", label: `Search for “${query}”`, run: go({ workspace, q: query }) }] : []),
  ];
  const current = Math.min(active, matches.length - 1);

  function run(command: Command | undefined) {
    if (!command) return;
    // The palette is gone before the command runs, so a command may move focus (Go to Boards).
    flushSync(onClose);
    command.run();
  }
  function keys(event: KeyboardEvent<HTMLInputElement>) {
    if (event.key === "ArrowDown") { event.preventDefault(); setActive((current + 1) % Math.max(matches.length, 1)); }
    else if (event.key === "ArrowUp") { event.preventDefault(); setActive((current - 1 + matches.length) % Math.max(matches.length, 1)); }
    else if (event.key === "Enter") { event.preventDefault(); run(matches[current]); }
  }

  return <Dialog title="Commands" onClose={onClose}>
    <div className="palette">
      <label className="visually-hidden" htmlFor={`${list}-input`}>Type a command or search</label>
      <input id={`${list}-input`} data-autofocus value={text} placeholder="Go to, search, or change settings…" role="combobox"
        aria-expanded="true" aria-controls={list} aria-autocomplete="list"
        aria-activedescendant={matches[current] ? `${list}-${String(current)}` : undefined}
        onChange={(event) => { setText(event.target.value); setActive(0); }} onKeyDown={keys} />
      <ul id={list} role="listbox" aria-label="Commands">
        {matches.map((command, at) => <li key={command.id} id={`${list}-${String(at)}`} role="option" aria-selected={at === current}
          onMouseDown={(event) => { event.preventDefault(); }} onClick={() => { run(command); }}>
          <span className="muted">{command.group}</span> {command.label}{command.keys && <> <Keys keys={command.keys} /></>}
        </li>)}
        {matches.length === 0 && <li role="option" aria-selected={false} aria-disabled="true" className="muted">No matching commands</li>}
      </ul>
      <p className="instruction">Use the arrow keys to choose, Enter to run, Escape to close.</p>
    </div>
  </Dialog>;
}
