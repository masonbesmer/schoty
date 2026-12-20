import { useEffect, useRef } from "react";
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
import { useWorkspace } from "./Publications.tsx";
import { Export, Import, Storage } from "./Export.tsx";
import { GitHub } from "./GitHub.tsx";
import { TypesAndFields } from "./Config.tsx";
import { Projects } from "./Projects.tsx";
import { ServiceIdentities } from "./ServiceIdentities.tsx";
import { Workflows } from "./Workflows.tsx";
import { Preferences, ProjectLevels } from "../Personal.tsx";
import { TwoFactorPolicy } from "../TwoFactor.tsx";
import "../css/settings.css";

// Grouped by scope (ADR 0133, IA-03); route ids and labels are unchanged.
const sections = [
  { id: "projects", label: "Projects", admin: false, group: "Workspace" },
  { id: "workspace", label: "Workspace", admin: true, group: "Workspace" },
  { id: "members", label: "Members", admin: true, group: "Workspace" },
  { id: "audit", label: "Audit log", admin: true, instance: true, group: "Workspace" },
  { id: "fields", label: "Types and fields", admin: true, group: "Issues" },
  { id: "workflows", label: "Workflows", admin: true, group: "Issues" },
  { id: "github", label: "Git", admin: true, group: "Integrations" },
  { id: "plugins", label: "Plugins", admin: true, group: "Integrations" },
  { id: "service-identities", label: "Service identities", admin: true, group: "Agents & AI" },
  { id: "ai-providers", label: "AI providers", admin: true, group: "Agents & AI" },
  { id: "budgets", label: "Budgets", admin: true, group: "Agents & AI" },
  { id: "agent-profiles", label: "Agent profiles", admin: true, group: "Agents & AI" },
  { id: "data", label: "Data", admin: true, group: "Data and backups" },
  { id: "backups", label: "Backups and import", admin: false, instance: true, group: "Data and backups" },
  { id: "notifications", label: "Notifications", admin: false, group: "Personal" },
] as const;
const groups = [...new Set(sections.map((item) => item.group))];

export function Settings({ section }: { section: string }) {
  const { workspace, role, instanceAdmin } = useScope();
  const route = useRoute();
  const nav = useRef<HTMLElement>(null);
  const visible = sections.filter((item) => !item.admin && !("instance" in item) || item.admin && isWorkspaceAdmin(role) || "instance" in item && instanceAdmin);
  let content;
  switch (section) {
    case "workspace": content = <><WorkspaceSettings /><TwoFactorPolicy />{role === "owner" && <WorkspaceDeletion />}</>; break;
    case "plugins": content = <Plugins />; break;
    case "audit": content = <AuditLog />; break;
    case "members": content = <Members />; break;
    case "service-identities": content = <ServiceIdentities />; break;
    case "ai-providers": content = <AIProviders />; break;
    case "budgets": content = <Budgets />; break;
    case "agent-profiles": content = <AgentProfiles />; break;
    case "notifications": content = <><ProjectLevels /><Preferences open /></>; break;
    case "fields": content = <TypesAndFields />; break;
    case "workflows": content = <Workflows />; break;
    case "github": content = isWorkspaceAdmin(role) ? <GitHub /> : <p className="notice">Only workspace owners and admins manage GitHub.</p>; break;
    case "data": content = isWorkspaceAdmin(role) ? <><Storage /><Export /></> : <p className="notice">Only workspace owners and admins manage data.</p>; break;
    case "backups": content = instanceAdmin ? <><Backups /><Import /></> : <p className="notice">Only instance administrators manage backups.</p>; break;
    default: content = <Projects />;
  }
  const current = sections.some((item) => item.id === route.settings) ? route.settings : "projects";
  // In a narrow panel the list is one sideways-scrolling row (settings.css): keep the current section in view.
  useEffect(() => {
    const strip = nav.current;
    if (!strip || getComputedStyle(strip).flexDirection !== "row") return;
    strip.querySelector("[aria-current=page]")?.scrollIntoView({ block: "nearest", inline: "center" });
  }, [current]);
  return <section aria-labelledby="settings-title" className="settings">
    <h2 id="settings-title" className="visually-hidden">Settings</h2>
    <div className="settings-layout">
      <nav ref={nav} className="settings-nav" aria-label="Settings sections">{groups.map((group) => {
        const items = visible.filter((item) => item.group === group);
        if (items.length === 0) return null;
        const id = `settings-group-${group.replace(/\W+/gu, "-").toLowerCase()}`;
        return <div key={group} className="settings-group">
          <span id={id} className="settings-group-label">{group}</span>
          <ul aria-labelledby={id}>{items.map((item) => <li key={item.id}>
            <a href={href({ workspace, settings: item.id })} aria-current={item.id === current ? "page" : undefined}
              onClick={(event) => { event.preventDefault(); navigate({ workspace, settings: item.id }); }}>{item.label}</a>
          </li>)}</ul>
        </div>;
      })}</nav>
      <div className="settings-content">{content}</div>
    </div>
  </section>;
}

function WorkspaceDeletion() {
  const { workspace } = useScope();
  const workspaceQuery = useWorkspace();
  return workspaceQuery.data ? <DeleteWorkspace workspace={workspace} name={workspaceQuery.data.name} /> : null;
}
