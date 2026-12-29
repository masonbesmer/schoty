import { may } from "./may.ts";
import { useEffect, useId, useState, type KeyboardEvent } from "react";
import { flushSync } from "react-dom";
import { namedIssue, rank, type Command } from "./commands.ts";
import { Dialog } from "./Dialog.tsx";
import { isWorkspaceAdmin, useScope, useViews } from "./issues.ts";
import { useOnScreen } from "./keep.tsx";
import { shortcutKey } from "./keyboard.ts";
import type { Theme } from "./prefs.ts";
import { navigate, useRoute } from "./route.ts";
import { maxSearch } from "./search.ts";
import { Keys, shortcuts, type ShortcutAction } from "./shortcuts.tsx";
import { useRecent } from "./ux/remember.ts";

let pageCommands: Command[] = [];
/**
 * Commands of the page on screen, listed first while it is shown: the board or view "…" menu registers its items, so
 * each one is also reachable from ⌘K (docs/28). One page registers at a time; its commands go when it unmounts.
 */
export function usePageCommands(commands: Command[]) {
  const on = useOnScreen();
  useEffect(() => {
    if (!on) return undefined;
    pageCommands = commands;
    return () => { pageCommands = []; };
  });
}

/**
 * Opens on Ctrl+K or Cmd+K anywhere in the workspace; `on` is false where there is none to act on. Text selected in an
 * editor takes the key for its link (Editor.tsx), and an open dialog keeps it from doing anything: commands would act
 * behind the dialog (P03-011), and the palette itself stays as it is (P03-010).
 */
export function usePaletteShortcut(open: () => void, on: boolean) {
  useEffect(() => {
    if (!on) return;
    const listener = (event: globalThis.KeyboardEvent) => {
      if (!event.defaultPrevented && (event.ctrlKey || event.metaKey) && !event.altKey && shortcutKey(event) === "k") {
        event.preventDefault();
        if (!document.querySelector("dialog[open]")) open();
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
  const route = useRoute();
  // What was run here lately comes first when nothing is typed (Hick's law, working memory): most people repeat a few commands.
  const [recent, used] = useRecent(`recent:commands:${workspace}`, 5);
  const [text, setText] = useState("");
  const [active, setActive] = useState(0);
  const list = useId();
  const go = (route: Parameters<typeof navigate>[0]) => () => { navigate(route); };
  const query = text.trim();
  const commands: Command[] = [
    ...pageCommands,
    // The navigator's destinations by name (A17-12): "my issues", "issues", "epics", "milestones", "labels" find them.
    ...([["home", "My work"], ["inbox", "Inbox"], ["approvals", "Approvals"], ["my-issues", "My issues"], ["issues", "All issues"], ["agents", "Agents"],
      ["dashboards", "Dashboards"], ["labels", "Labels"]] as const).map(([page, label]) => ({ id: `page:${page}`, group: "Pages", label, run: go({ workspace, page }) })),
    // Named as the navigator and the page call it (mental model); "all projects" still finds it.
    { id: "page:projects", group: "Pages", label: "Projects", run: go({ workspace }), aliases: "all projects home" },
    ...projects.map((p) => ({ id: `project:${p.id}`, group: "Projects", label: `${p.key} ${p.name}`, run: go({ workspace, project: p.id }) })),
    ...projects.flatMap((p) => (["issues", "epics", "milestones"] as const).map((tab) => ({ id: `${tab}:${p.id}`, group: "Projects",
      label: `${tab.charAt(0).toUpperCase()}${tab.slice(1)} in ${p.name}`, run: go({ workspace, project: p.id, tab }) }))),
    // A project's views carry its name: every project has a "Board" (A04-8).
    ...(views.data ?? []).map((v) => {
      const project = v.scope === "project" ? projects.find((p) => p.id === v.scopeId) : undefined;
      return { id: `view:${v.id}`, group: "Views", label: project ? `${v.name} in ${project.name}` : v.name, run: go({ workspace, view: v.id }),
        aliases: v.display.layout === "list" ? "list" : "board" };
    }),
    ...projects.filter((p) => may(p).edit).map((p) => ({ id: `trash:${p.id}`, group: "Projects", label: `Trash in ${p.name}`, run: go({ workspace, project: p.id, trash: true }) })),
    ...projects.filter((p) => p.capabilities.mutateIssues)
      .map((p) => ({ id: `csv:${p.id}`, group: "Projects", label: `Import CSV into ${p.name}`, run: go({ workspace, project: p.id, csv: true }) })),
    { id: "settings:projects", group: "Settings", label: "Settings: Projects", run: go({ workspace, settings: "projects" }) },
    ...(isWorkspaceAdmin(role) ? [
      { id: "settings:members", group: "Settings", label: "Settings: Members", run: go({ workspace, settings: "members" }) },
      { id: "settings:fields", group: "Settings", label: "Settings: Types and fields", run: go({ workspace, settings: "fields" }) },
      { id: "settings:workflows", group: "Settings", label: "Settings: Workflows", run: go({ workspace, settings: "workflows" }) },
    ] : []),
    ...([["light", "Light"], ["dark", "Dark"], ["system", "Match system"]] as const).map(([value, name]) =>
      ({ id: `theme:${value}`, group: "Appearance", label: `Theme: ${name}${value === theme ? " (current)" : ""}`, run: () => { setTheme(value); }, aliases: "mode" })),
    { id: "account", group: "Account", label: "Account and security", run: () => { location.assign("/account"); }, aliases: "profile password" },
    { id: "sign-out", group: "Account", label: "Sign out", run: signOut, aliases: "log out logout" },
    ...shortcuts.filter((item) => item.action !== "new-issue" || projects.some((p) => p.capabilities.mutateIssues))
      .map((item) => ({ id: `shortcut:${item.action}`, group: "Shortcuts", label: item.label, keys: item.keys, aliases: item.aliases, run: () => { act(item.action); } })),
  ];
  // An issue named by its key comes before everything, one named only by its number after the commands (ADR 0196). It opens
  // over the page the palette was opened on, as a result of the search box does.
  const named = namedIssue(query, projects, route.project ?? views.data?.find((v) => v.id === route.view && v.scope === "project")?.scopeId);
  const issue: Command[] = named ? [{ id: "issue", group: "Issues", label: `Open ${named.key}`, run: go({ ...route, workspace, issue: named.key }) }] : [];
  const search: Command[] = query ? [{ id: "search", group: "Search", label: `Search for “${query}”`, run: go({ workspace, q: query }) }] : [];
  let matches: Command[];
  if (!query) {
    // Nothing typed: the recent commands, then the rest as declared (the page's own, the destinations, …).
    const again = recent.flatMap((id) => commands.filter((command) => command.id === id)).map((command) => ({ ...command, group: "Recent" }));
    matches = [...again, ...rank(commands.filter((command) => !recent.includes(command.id)), "")];
  } else {
    // One recommended choice stands apart at the top (Hick's law): the issue the text names, else the best command. A
    // full-text search is always the last choice.
    const ranked = [...(named?.exact ? issue : []), ...rank(commands, query), ...(named?.exact ? [] : issue)];
    const [best, ...rest] = ranked;
    matches = [...(best ? [{ ...best, group: "Best match" }] : []), ...rest, ...search];
  }
  const current = Math.min(active, matches.length - 1);
  const grouped = [...new Set(matches.map((command) => command.group))].map((name) => ({ name, commands: matches.filter((command) => command.group === name) }));
  // The option the arrows reach is brought into view (P03-008).
  useEffect(() => { document.getElementById(`${list}-${String(current)}`)?.scrollIntoView({ block: "nearest" }); }, [list, current]);

  function run(command: Command | undefined) {
    if (!command) return;
    // The palette is gone before the command runs, so a command may move focus (Go to Boards).
    flushSync(onClose);
    if (command.id !== "search" && command.id !== "issue") used(command.id);
    command.run();
  }
  function keys(event: KeyboardEvent<HTMLInputElement>) {
    // Enter that confirms a candidate of an input method is not a choice (P03-009).
    if (event.nativeEvent.isComposing) return;
    if (event.key === "ArrowDown") { event.preventDefault(); setActive((current + 1) % Math.max(matches.length, 1)); }
    else if (event.key === "ArrowUp") { event.preventDefault(); setActive((current - 1 + matches.length) % Math.max(matches.length, 1)); }
    else if (event.key === "Enter") { event.preventDefault(); run(matches[current]); }
  }

  return <Dialog title="Commands" className="palette-dialog" onClose={onClose}>
    <div className="palette">
      <label className="visually-hidden" htmlFor={`${list}-input`}>Type a command or search</label>
      <input id={`${list}-input`} data-autofocus value={text} maxLength={maxSearch} autoComplete="off" placeholder="Go to, search, or change settings…" role="combobox"
        aria-expanded="true" aria-controls={list} aria-autocomplete="list"
        aria-activedescendant={matches[current] ? `${list}-${String(current)}` : undefined}
        onChange={(event) => { setText(event.target.value); setActive(0); }} onKeyDown={keys} />
      {/* Focus stays in the field; a scrolling list would otherwise be a tab stop of its own (P03-014). */}
      <div id={list} role="listbox" aria-label="Commands" tabIndex={-1} onMouseDown={(event) => { event.preventDefault(); }}>
        {grouped.map(({ name, commands: rows }) => <div key={name} role="group" aria-label={name}>
          {name !== "Search" && <div className="menu-heading" aria-hidden="true">{name}</div>}
          {rows.map((command) => {
            const at = matches.indexOf(command);
            return <div key={command.id} id={`${list}-${String(at)}`} role="option" aria-selected={at === current} data-recommended={name === "Best match" || undefined}
              onClick={() => { run(command); }} onMouseMove={() => { if (at !== current) setActive(at); }}>
              <span>{command.label}</span>{command.keys && <>{" "}<Keys keys={command.keys} /></>}
            </div>;
          })}
        </div>)}
      </div>
      {/* Contextual help instead of documentation (paradox of the active user): what can be typed here, and how to choose. */}
      <p className="instruction">{query ? "Use the arrow keys to choose, Enter to run, Escape to close." : "Type a page, project, setting or an issue key such as ABC-12."}</p>
    </div>
  </Dialog>;
}
