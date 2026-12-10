import { isWorkspaceAdmin, useScope } from "../issues.ts";
import { href, navigate, useRoute } from "../route.ts";
import { AgentProfiles } from "./AgentProfiles.tsx";
import { AIProviders, Budgets } from "./AI.tsx";
import { AuditLog } from "./Audit.tsx";
import { Plugins } from "./Plugins.tsx";
import { WorkspaceSettings } from "./Publications.tsx";
import { Members, Teams } from "./Access.tsx";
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

const sections = [
  { id: "projects", label: "Projects", admin: false },
  { id: "teams", label: "Teams", admin: false },
  { id: "notifications", label: "Notifications", admin: false },
  { id: "workspace", label: "Workspace", admin: true },
  { id: "members", label: "Members", admin: true },
  { id: "service-identities", label: "Service identities", admin: true },
  { id: "ai-providers", label: "AI providers", admin: true },
  { id: "budgets", label: "Budgets", admin: true },
  { id: "agent-profiles", label: "Agent profiles", admin: true },
  { id: "fields", label: "Types and fields", admin: true },
  { id: "workflows", label: "Workflows", admin: true },
  { id: "github", label: "Git", admin: true },
  { id: "plugins", label: "Plugins", admin: true },
  { id: "data", label: "Data", admin: true },
  { id: "audit", label: "Audit log", admin: true, instance: true },
  { id: "backups", label: "Backups and import", admin: false, instance: true },
] as const;

export function Settings({ section }: { section: string }) {
  const { workspace, role, instanceAdmin } = useScope();
  const route = useRoute();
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
    case "teams": content = <Teams />; break;
    case "notifications": content = <><ProjectLevels /><Preferences open /></>; break;
    case "fields": content = <TypesAndFields />; break;
    case "workflows": content = <Workflows />; break;
    case "github": content = isWorkspaceAdmin(role) ? <GitHub /> : <p className="notice">Only workspace owners and admins manage GitHub.</p>; break;
    case "data": content = isWorkspaceAdmin(role) ? <><Storage /><Export /></> : <p className="notice">Only workspace owners and admins manage data.</p>; break;
    case "backups": content = instanceAdmin ? <><Backups /><Import /></> : <p className="notice">Only instance administrators manage backups.</p>; break;
    default: content = <Projects />;
  }
  return <section aria-labelledby="settings-title" className="settings">
    <h2 id="settings-title" className="visually-hidden">Settings</h2>
    <nav className="tabs" aria-label="Settings sections">{visible.map((item) =>
      <a key={item.id} href={href({ workspace, settings: item.id })} aria-current={(route.settings === item.id || (item.id === "projects" && !sections.some((s) => s.id === route.settings))) ? "page" : undefined}
        onClick={(event) => { event.preventDefault(); navigate({ workspace, settings: item.id }); }}>{item.label}</a>)}</nav>
    {content}
  </section>;
}

function WorkspaceDeletion() {
  const { workspace } = useScope();
  const workspaceQuery = useWorkspace();
  return workspaceQuery.data ? <DeleteWorkspace workspace={workspace} name={workspaceQuery.data.name} /> : null;
}
