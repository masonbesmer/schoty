import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { isWorkspaceAdmin, useScope } from "../issues.ts";
import { href, navigate, useRoute } from "../route.ts";
import { AgentProfiles } from "./AgentProfiles.tsx";
import { AIProviders, Budgets } from "./AI.tsx";
import { AuditLog } from "./Audit.tsx";
import { Plugins } from "./Plugins.tsx";
import { WorkspaceSettings } from "./Publications.tsx";
import { Members } from "./Access.tsx";
import { Backups } from "./Backups.tsx";
import { DeleteWorkspace } from "../Workspaces.tsx";
import { useOnScreen } from "../keep.tsx";
import { useTitle } from "../title.ts";
import { useWorkspace } from "./Publications.tsx";
import { Forbidden } from "./common.tsx";
import { Export, Import, Storage } from "./Export.tsx";
import { GitHub } from "./GitHub.tsx";
import { TypesAndFields, useWorkflows } from "./Config.tsx";
import { Projects, useAdminProjects } from "./Projects.tsx";
import { ServiceIdentities, useServiceIdentities } from "./ServiceIdentities.tsx";
import { Workflows } from "./Workflows.tsx";
import { NotificationSettings } from "../Personal.tsx";
import { TwoFactorPolicy } from "../TwoFactor.tsx";
import { Breadcrumbs, type Crumb } from "../ux/Breadcrumbs.tsx";
import { Section } from "../ux/Layout.tsx";
import { fill } from "../ux/remember.ts";
import "../css/settings.css";

/*
 * Settings navigation (Laws of UX: Hick, Miller, chunking, serial position, working memory, choice overload, Jakob).
 * Fifteen sections in six labelled groups of at most four, ordered so the most used come first (Projects) and last (your own
 * Notifications), the rare ones in the middle. Route ids never change, so every old address keeps working; a few natural
 * words are understood as well (`aliases`). `words` are what "Find a setting" also matches.
 */
const sections = [
  { id: "projects", label: "Projects", admin: false, group: "Work", words: "project grants access types templates recurring milestones automations rules pipelines public boards archive delete key slug visibility default assignee" },
  { id: "fields", label: "Types and fields", admin: true, group: "Work", words: "issue types custom fields properties" },
  { id: "workflows", label: "Workflows", admin: true, group: "Work", words: "statuses transitions approvals publish draft" },
  { id: "members", label: "Members", admin: true, group: "People and access", words: "people invite invitations roles owner admin member guest remove" },
  { id: "service-identities", label: "Service identities", admin: true, group: "People and access", words: "bots api tokens automation accounts" },
  { id: "github", label: "Git", admin: true, group: "Integrations", what: "Git connections", words: "github gitlab repository repositories pull requests commits branches webhook" },
  { id: "plugins", label: "Plugins", admin: true, group: "Integrations", words: "extensions webhooks install" },
  { id: "agent-profiles", label: "Agent profiles", admin: true, group: "Agents and AI", words: "agents claude coding runs" },
  { id: "ai-providers", label: "AI providers", admin: true, group: "Agents and AI", what: "AI providers", words: "anthropic openai models keys" },
  { id: "budgets", label: "Budgets", admin: true, group: "Agents and AI", words: "costs spending limits money" },
  { id: "workspace", label: "Workspace", admin: true, group: "Administration", what: "workspace settings", words: "name id two-step verification 2fa security policy public boards delete workspace danger" },
  { id: "data", label: "Data", admin: true, group: "Administration", words: "export download storage attachments space" },
  { id: "backups", label: "Backups and import", admin: false, instance: true, group: "Administration", words: "backup restore schedule import archive" },
  { id: "audit", label: "Audit log", admin: true, instance: true, group: "Administration", words: "history who changed events record" },
  { id: "notifications", label: "Notifications", admin: false, group: "You", words: "email inbox mentions watching personal" },
] as const;
type Item = (typeof sections)[number];
const groups = [...new Set(sections.map((item) => item.group))];

/** Other words for a section, so an address typed by hand or kept from elsewhere still opens the right one (Jakob's law, Postel's law). */
const aliases: Record<string, Item["id"]> = {
  general: "workspace", security: "workspace", "two-factor": "workspace", people: "members", access: "members", invitations: "members", roles: "members",
  git: "github", integrations: "github", repositories: "github", ai: "ai-providers", agents: "agent-profiles", export: "data", storage: "data",
  backup: "backups", import: "backups", types: "fields", "custom-fields": "fields", statuses: "workflows", tokens: "service-identities", log: "audit",
};

/** Settings that live on the account page, offered when someone looks for them here. */
const accountWords = "account password passkey passkeys two-step verification authenticator recovery codes sessions sign out api token tokens accent colour color appearance time zone theme sso single sign-on";

/** Whether every word typed is found in the section's name, group or words. */
const matches = (item: Item, query: string) => {
  const hay = `${item.label} ${item.group} ${item.words}`.toLowerCase();
  return query.toLowerCase().split(/\s+/u).filter(Boolean).every((word) => hay.includes(word));
};

export function Settings({ section: asked }: { section: string }) {
  const { workspace, role, instanceAdmin } = useScope();
  const route = useRoute();
  const nav = useRef<HTMLElement>(null);
  const section = aliases[asked] ?? asked;
  // An alias becomes the section's own address, without a history entry: Back goes where it went before.
  useEffect(() => { if (section !== asked) navigate({ ...route, settings: section }, true); }, [section, asked, route]);
  const visible = sections.filter((item) => !item.admin && !("instance" in item) || item.admin && isWorkspaceAdmin(role) || "instance" in item && instanceAdmin);
  // The audit log has a notice of its own: instance administrators may read it too.
  const refused = section === "audit" ? undefined : sections.find((item) => item.id === section && !visible.includes(item));
  const [query, setQuery] = useState("");
  const found = query.trim() ? visible.filter((item) => matches(item, query)) : visible;
  const account = query.trim() !== "" && query.toLowerCase().split(/\s+/u).filter(Boolean).some((word) => word.length > 2 && accountWords.includes(word));
  let content;
  // One notice for every section someone opens by its address but may not use (P22-013).
  if (refused) content = <Section title={refused.label} headingId="refused-title">
    <Forbidden what={"what" in refused ? refused.what : refused.label.toLowerCase()} {...(!refused.admin && { who: "instance administrators" })} />
    <p className="link-line"><a href={href({ workspace, settings: "projects" })} onClick={(event) => { event.preventDefault(); navigate({ workspace, settings: "projects" }); }}>Back to Settings</a></p>
  </Section>;
  else switch (section) {
    case "workspace": content = <WorkspaceSettings><TwoFactorPolicy />{role === "owner" && <WorkspaceDeletion />}</WorkspaceSettings>; break;
    case "plugins": content = <Plugins />; break;
    case "audit": content = <AuditLog />; break;
    case "members": content = <Members />; break;
    case "service-identities": content = <ServiceIdentities />; break;
    case "ai-providers": content = <AIProviders />; break;
    case "budgets": content = <Budgets />; break;
    case "agent-profiles": content = <AgentProfiles />; break;
    case "notifications": content = <NotificationSettings />; break;
    case "fields": content = <TypesAndFields />; break;
    case "workflows": content = <Workflows />; break;
    case "github": content = <GitHub />; break;
    case "data": content = <><Storage /><Export /></>; break;
    case "backups": content = <><Backups /><Import /></>; break;
    default: content = <Projects />;
  }
  const current: Item = sections.find((item) => item.id === section) ?? sections[0];
  const on = useOnScreen();
  // In a narrow panel the list is one sideways-scrolling row (settings.css): keep the current section in view.
  useLayoutEffect(() => {
    const strip = nav.current;
    if (!on || !strip || getComputedStyle(strip).flexDirection !== "row") return;
    strip.querySelector("[aria-current=page]")?.scrollIntoView({ block: "nearest", inline: "center" });
  }, [current.id, on]);
  const go = (item: Item) => { navigate({ workspace, settings: item.id }); };
  return <section aria-label="Settings" className="settings">
    {current.id === "workflows" && !refused ? <WorkflowTrail item={current} open={route.item} />
      : current.id === "projects" ? <ProjectTrail item={current} open={route.item} />
        : current.id === "service-identities" && !refused ? <IdentityTrail item={current} open={route.item} /> : <Trail item={current} />}
    <div className="settings-layout">
      <div className="settings-side">
        {/* Choice overload: fifteen sections can be narrowed by typing; Enter opens the first match, Escape clears. */}
        <div className="settings-find" role="search" aria-label="Settings search">
          <input {...fill.search()} aria-label="Find a setting" placeholder="Find a setting" value={query}
            onChange={(event) => { setQuery(event.target.value); }}
            onKeyDown={(event) => {
              if (event.key === "Escape" && query) { event.preventDefault(); event.stopPropagation(); setQuery(""); }
              if (event.key === "Enter" && found[0]) { event.preventDefault(); go(found[0]); setQuery(""); }
            }} />
        </div>
        <nav ref={nav} className="settings-nav" aria-label="Settings sections">{groups.map((group) => {
          const items = found.filter((item) => item.group === group);
          if (items.length === 0) return null;
          const id = `settings-group-${group.replace(/\W+/gu, "-").toLowerCase()}`;
          return <div key={group} className="settings-group">
            <span id={id} className="settings-group-label">{group}</span>
            <ul aria-labelledby={id}>{items.map((item) => <li key={item.id}>
              <a href={href({ workspace, settings: item.id })} aria-current={item.id === current.id ? "page" : undefined}
                onClick={(event) => { event.preventDefault(); go(item); }}>{item.label}</a>
            </li>)}</ul>
          </div>;
        })}
          <p className="settings-find-result muted" aria-live="polite">{query.trim() !== "" && <>
            {found.length === 0 && !account ? <>No setting matches “{query.trim()}”. <button type="button" className="link" onClick={() => { setQuery(""); }}>Show all settings</button></>
              : found.length === 0 ? "Nothing in workspace settings matches." : `${String(found.length)} of ${String(visible.length)} sections`}
            {account && <> Your password, passkeys, sessions, API tokens and appearance are on <a href={`/account?${new URLSearchParams({ next: location.pathname + location.search }).toString()}`}>your account page</a>.</>}
          </>}</p>
        </nav>
      </div>
      <div className="settings-content">{content}</div>
    </div>
  </section>;
}

/**
 * Where the reader is (working memory): the tab is named after the section and, where one is open, its project, workflow or
 * identity (WCAG 2.4.2), and a trail over the content says the same, with the way back up to the section's list.
 */
function Trail({ item, name, open }: { item: Item; name?: string | undefined; open?: string | undefined }) {
  const { workspace } = useScope();
  useTitle(`${name ? `${name} · ` : ""}${item.label} · Settings`);
  const crumbs: Crumb[] = [{ label: "Settings" }, { label: item.group }, { label: item.label, to: name && open ? { workspace, settings: item.id } : undefined }];
  if (name && open) crumbs.push({ label: name });
  return <Breadcrumbs className="settings-trail" label="You are here" items={crumbs} />;
}

// Apart, so that only its own section asks for the list; the section reads the same query.
function WorkflowTrail({ item, open }: { item: Item; open: string | undefined }) {
  return <Trail item={item} open={open} name={useWorkflows(true).data?.find((flow) => flow.id === open)?.name} />;
}

// The shell's projects leave out the archived ones, which this section lists too.
function ProjectTrail({ item, open }: { item: Item; open: string | undefined }) {
  const { projects } = useScope();
  const all = useAdminProjects().data ?? projects;
  return <Trail item={item} open={open} name={all.find((project) => project.id === open && project.capabilities.administer)?.name} />;
}

function IdentityTrail({ item, open }: { item: Item; open: string | undefined }) {
  const { role } = useScope();
  return <Trail item={item} open={open} name={useServiceIdentities(isWorkspaceAdmin(role)).data?.find((identity) => identity.id === open && !identity.plugin)?.name} />;
}

/** The workspace's one destructive action, last on its page in a danger region of its own (settings.css; Von Restorff effect, serial position). */
function WorkspaceDeletion() {
  const { workspace } = useScope();
  const workspaceQuery = useWorkspace();
  return workspaceQuery.data ? <DeleteWorkspace workspace={workspace} name={workspaceQuery.data.name} /> : null;
}
