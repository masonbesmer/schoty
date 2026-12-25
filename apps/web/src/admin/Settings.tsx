import { useLayoutEffect, useRef } from "react";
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
import { ServiceIdentities } from "./ServiceIdentities.tsx";
import { Workflows } from "./Workflows.tsx";
import { NotificationSettings } from "../Personal.tsx";
import { TwoFactorPolicy } from "../TwoFactor.tsx";
import "../css/settings.css";

// Grouped by scope (ADR 0133, IA-03); route ids and labels are unchanged.
const sections = [
  { id: "projects", label: "Projects", admin: false, group: "Workspace" },
  { id: "workspace", label: "Workspace", admin: true, group: "Workspace", what: "workspace settings" },
  { id: "members", label: "Members", admin: true, group: "Workspace" },
  { id: "audit", label: "Audit log", admin: true, instance: true, group: "Workspace" },
  { id: "fields", label: "Types and fields", admin: true, group: "Issues" },
  { id: "workflows", label: "Workflows", admin: true, group: "Issues" },
  { id: "github", label: "Git", admin: true, group: "Integrations", what: "Git connections" },
  { id: "plugins", label: "Plugins", admin: true, group: "Integrations" },
  { id: "service-identities", label: "Service identities", admin: true, group: "Agents and AI" },
  { id: "ai-providers", label: "AI providers", admin: true, group: "Agents and AI", what: "AI providers" },
  { id: "budgets", label: "Budgets", admin: true, group: "Agents and AI" },
  { id: "agent-profiles", label: "Agent profiles", admin: true, group: "Agents and AI" },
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
  // The audit log has a notice of its own: instance administrators may read it too.
  const refused = section === "audit" ? undefined : sections.find((item) => item.id === section && !visible.includes(item));
  let content;
  // One notice for every section someone opens by its address but may not use (P22-013).
  if (refused) content = <section className="panel" aria-labelledby="refused-title">
    <h2 id="refused-title">{refused.label}</h2>
    <Forbidden what={"what" in refused ? refused.what : refused.label.toLowerCase()} {...(!refused.admin && { who: "instance administrators" })} />
    <p className="link-line"><a href={href({ workspace, settings: "projects" })} onClick={(event) => { event.preventDefault(); navigate({ workspace, settings: "projects" }); }}>Back to Settings</a></p>
  </section>;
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
  const current = sections.some((item) => item.id === route.settings) ? route.settings : "projects";
  const label = sections.find((item) => item.id === current)?.label ?? "Projects";
  const on = useOnScreen();
  // In a narrow panel the list is one sideways-scrolling row (settings.css): keep the current section in view.
  useLayoutEffect(() => {
    const strip = nav.current;
    if (!on || !strip || getComputedStyle(strip).flexDirection !== "row") return;
    strip.querySelector("[aria-current=page]")?.scrollIntoView({ block: "nearest", inline: "center" });
  }, [current, on]);
  return <section aria-label="Settings" className="settings">
    {current === "workflows" && !refused ? <WorkflowTitle label={label} item={route.item} />
      : current === "projects" ? <ProjectTitle label={label} item={route.item} /> : <Title label={label} />}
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

/** The tab is named after the section and, where one is open, its project or workflow (WCAG 2.4.2). */
function Title({ label, name }: { label: string; name?: string | undefined }) {
  useTitle(`${name ? `${name} · ` : ""}${label} · Settings`);
  return null;
}

// Apart, so that only its own section asks for the list; the section reads the same query.
function WorkflowTitle({ label, item }: { label: string; item: string | undefined }) {
  return <Title label={label} name={useWorkflows(true).data?.find((flow) => flow.id === item)?.name} />;
}

// The shell's projects leave out the archived ones, which this section lists too.
function ProjectTitle({ label, item }: { label: string; item: string | undefined }) {
  const { projects } = useScope();
  const all = useAdminProjects().data ?? projects;
  return <Title label={label} name={all.find((project) => project.id === item && project.capabilities.administer)?.name} />;
}

function WorkspaceDeletion() {
  const { workspace } = useScope();
  const workspaceQuery = useWorkspace();
  return workspaceQuery.data ? <DeleteWorkspace workspace={workspace} name={workspaceQuery.data.name} /> : null;
}
