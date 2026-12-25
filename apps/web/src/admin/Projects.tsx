import type { components } from "@schoty/sdk";
import { keepPreviousData, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffectEvent, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { api, check, data, pages, versionTag } from "../api.ts";
import { focusOn, focusSoon } from "../focus.ts";
import { Alert, fieldError, Form, FormError, useSuggested, val } from "../forms.tsx";
import { isWorkspaceAdmin, useKey, useProjectTypes, useScope, useViews, type Project } from "../issues.ts";
import { ownColumns, sharedStatuses } from "./boardColumns.ts";
import { may } from "../may.ts";
import { callOff, follow, href, navigate, useRoute } from "../route.ts";
import { useMembers } from "./Access.tsx";
import { useServiceIdentities } from "./ServiceIdentities.tsx";
import { grantRoles, roleLabel, useAdminAction, withArticle } from "./common.tsx";
import { slugify, slugPattern, slugRule, suggestKey } from "../naming.ts";
import { useFields, useIssueTypes, useWorkflows } from "./Config.tsx";
import { useFirstLoad } from "./firstLoad.ts";
import { useKept } from "../keep.tsx";
import { useOnce } from "../settled.ts";
import { NavIcon } from "@schoty/design-tokens";
import { Recurrences } from "./Recurrences.tsx";
import { Milestones } from "../Milestones.tsx";
import { Automations } from "./Automations.tsx";
import { Pipelines } from "./Pipelines.tsx";
import { Publications } from "./Publications.tsx";
import { Templates } from "./Templates.tsx";
import { ask } from "../confirm.tsx";
import { formatDateTime } from "../time.ts";
import { ruleReasons } from "../rules.ts";
import { announce } from "../announce.tsx";
import { bindingTicks, shownFields, tick, typeInput } from "./bindings.ts";
import { useEdits } from "../edits.ts";
import { Behind } from "../Conflict.tsx";
import { useLeaveGuard } from "../leave.ts";
import { TableScroll } from "../Table.tsx";
import { LoadFailed } from "../LoadFailed.tsx";
import { PageLoading } from "../loading.tsx";

type ProjectType = components["schemas"]["ProjectIssueType"];
type Grant = components["schemas"]["ProjectGrant"];

export function useAdminProjects() {
  const { workspace } = useScope();
  const key = useKey();
  return useQuery({
    queryKey: key("admin", "projects"),
    queryFn: async ({ signal }) => pages(async (cursor) => data(await api.GET("/workspaces/{workspace}/projects", {
      params: { path: { workspace }, query: { includeArchived: true, ...(cursor && { cursor }) } }, signal,
    }))),
  });
}

/** Refreshes admin data and every workspace query, since project and type changes affect boards and lists. */
function useEverythingRefresh() {
  const client = useQueryClient();
  const { user, workspace } = useScope();
  return () => client.invalidateQueries({ queryKey: ["schoty", user, workspace] });
}

function ProjectSettings({ project }: { project: Project }) {
  const { workspace, role, instanceAdmin } = useScope();
  const refresh = useEverythingRefresh();
  const action = useAdminAction();
  const tag = versionTag(project.version);
  const edits = useEdits(project.version, { name: project.name, visibility: project.visibility });
  const route = useRoute();
  useLeaveGuard(edits.dirty, { title: "Leave without saving?", detail: `Your changes to ${project.name} are not saved.` },
    (to) => to.workspace === route.workspace && to.settings === route.settings && to.item === route.item);
  const save = (version: number) => {
    action.run(async () => {
      const result = await api.PATCH("/workspaces/{workspace}/projects/{project}", {
        params: { path: { workspace, project: project.id }, header: { "If-Match": versionTag(version) } },
        body: { name: edits.value.name.trim(), visibility: edits.value.visibility },
      });
      if (result.response.status === 412) { await refresh(); edits.refused(version, "This project"); return; }
      const saved = data(result);
      edits.saved(saved.version, { name: saved.name, visibility: saved.visibility });
      await refresh();
      announce(`${saved.name} saved.`);
    });
  };
  return <section className="panel" aria-labelledby="project-settings">
    {action.dialog}
    <h3 id="project-settings">General</h3>
    <Form action={action} fieldset={false} submit={() => { save(edits.version); }}>
      <fieldset disabled={action.busy || Boolean(project.archivedAt)}>
        <div className="row">
          <label className="field"><span>Project name</span><input name="name" value={edits.value.name} onChange={(event) => { edits.set({ ...edits.value, name: event.target.value }); }} required maxLength={200} /></label>
          <VisibilityField value={edits.value.visibility} onChange={(visibility) => { edits.set({ ...edits.value, visibility }); }} />
        </div>
        <FormError />
        <Behind edits={edits} what="This project" busy={action.busy} onOverwrite={() => { save(project.version); }} onLoad={edits.load} />
        <button type="submit" disabled={edits.behind}>Save project</button>
      </fieldset>
    </Form>
    <Alert>{action.error}</Alert>
    <div className="settings-danger">
    <h4>Danger zone</h4>
    <p>{project.archivedAt ? "Archived: its issues are read-only until it is restored." : "Archiving makes its issues read-only."}
      {(isWorkspaceAdmin(role) || instanceAdmin) && " Deleting hides it from everyone; owners and admins can restore it under Deleted projects."}</p>
    <div className="actions">
      {project.archivedAt
        ? <button className="secondary" disabled={action.busy} onClick={() => {
          action.run(async () => {
            data(await api.POST("/workspaces/{workspace}/projects/{project}/restore", { params: { path: { workspace, project: project.id }, header: { "If-Match": tag } } }));
            await refresh();
          });
        }}>Restore project</button>
        : <button className="secondary danger" disabled={action.busy} onClick={() => {
          ask({ title: `Archive ${project.name}?`, detail: "Its issues become read-only.", action: "Archive" }, () => {
            action.run(async () => {
              data(await api.POST("/workspaces/{workspace}/projects/{project}/archive", { params: { path: { workspace, project: project.id }, header: { "If-Match": tag } } }));
              await refresh();
            });
          });
        }}>Archive project</button>}
      {(isWorkspaceAdmin(role) || instanceAdmin) && <button className="secondary danger" disabled={action.busy} onClick={() => {
        ask({ title: `Delete ${project.name}?`, detail: "It disappears for everyone at once. Owners and admins can restore it under Deleted projects.", action: "Delete" }, () => {
          action.run(async () => {
            check(await api.DELETE("/workspaces/{workspace}/projects/{project}", { params: { path: { workspace, project: project.id } } }));
            // Nothing is left to save, so leaving the page asks nothing.
            edits.load();
            await refresh();
            navigate({ workspace, settings: "projects" });
          });
        });
      }}>Delete project</button>}
    </div>
    </div>
  </section>;
}

function VisibilityField({ value, onChange }: { value?: Project["visibility"]; onChange?: (value: Project["visibility"]) => void }) {
  // Workspace visibility makes members viewers (ADR 0083): editing needs a project grant (A17-3).
  return <label className="field"><span>Visibility</span><select name="visibility" {...(value ? { value } : { defaultValue: "private" })} onChange={(event) => { onChange?.(event.target.value as Project["visibility"]); }}>
    <option value="private">Private to people with access</option><option value="workspace">Everyone in the workspace can view</option>
  </select></label>;
}

/** The people a project manager may grant, by name and workspace role (A03-1, ADR 0103). */
function useGrantable(project: Project, enabled: boolean) {
  const { workspace } = useScope();
  const key = useKey();
  return useQuery({
    queryKey: key("admin", "grantable", project.id, project.version), placeholderData: keepPreviousData,
    enabled,
    queryFn: async ({ signal }) => pages(async (cursor) => data(await api.GET("/workspaces/{workspace}/projects/{project}/grantable-users", {
      params: { path: { workspace, project: project.id }, query: cursor ? { cursor } : {} }, signal,
    }))),
  });
}

function useGrants(project: Project) {
  const { workspace } = useScope();
  const key = useKey();
  return useQuery({
    queryKey: key("admin", "grants", project.id, project.version), placeholderData: keepPreviousData,
    queryFn: async ({ signal }) => pages(async (cursor) => data(await api.GET("/workspaces/{workspace}/projects/{project}/grants", {
      params: { path: { workspace, project: project.id }, query: cursor ? { cursor } : {} }, signal,
    }))),
  });
}

function Grants({ project }: { project: Project }) {
  const { workspace, role, user } = useScope();
  const admin = isWorkspaceAdmin(role);
  // The member directory (with emails) is for owners and admins (ADR 0010); a project manager gets the people they may grant.
  const members = useMembers(admin);
  const grantable = useGrantable(project, !admin);
  const directory = admin ? members : grantable;
  const refresh = useEverythingRefresh();
  const action = useAdminAction();
  const grants = useGrants(project);
  // Without the people a grant has no name, and "no longer active" would be wrong of everyone (R07-5).
  const error = grants.error ?? directory.error;
  const tag = versionTag(project.version);
  // A plugin's identity gets projects from its install, never a grant made here (ADR 0053, A03-4, A10-6).
  const identities = useServiceIdentities(admin);
  const plugins = new Set((identities.data ?? []).filter((item) => item.plugin).map((item) => item.id));
  const people = admin
    ? (members.data ?? []).filter((member) => member.active && !plugins.has(member.userId)).map(asPerson)
    : (grantable.data ?? []).map((person) => ({ id: person.id, name: person.displayName, role: person.role, service: person.kind === "service" }));
  const personOf = (id: string) => (admin ? members.data?.map(asPerson) : people)
    ?.find((person) => person.id === id);
  const granted = new Set((grants.data ?? []).map((grant) => grant.userId));
  // Owners and admins already manage every project.
  const choices = people.filter((person) => !granted.has(person.id) && person.role !== "owner" && person.role !== "admin" && person.id !== user);
  const [target, setTarget] = useState("");
  const chosen = choices.find((person) => person.id === target) ?? choices[0];
  // A guest can be only a viewer or guest commenter (ADR 0010), so the add form offers only those (A03-4).
  const roles = chosen?.role === "guest" ? grantRoles.filter((item) => item === "viewer" || item === "guest-commenter") : [...grantRoles];

  /** Changes a grant's role in one request (A03-10, ADR 0103); taking rights away asks first. */
  function changeRole(grant: Grant, name: string, next: Grant["role"]) {
    const apply = () => {
      action.run(async () => {
        data(await api.PATCH("/workspaces/{workspace}/projects/{project}/grants/{grant}", {
          params: { path: { workspace, project: project.id, grant: grant.id }, header: { "If-Match": tag } }, body: { role: next },
        }));
        await refresh();
        announce(`Access of ${name} changed.`);
      });
    };
    if ((grantRank[next] ?? 0) >= (grantRank[grant.role] ?? 0)) { apply(); return; }
    const own = grant.userId === user && !admin;
    ask({ title: own ? `Change your own role on ${project.name} to ${roleLabel[next] ?? next}?` : `Change ${name}’s role on ${project.name} to ${roleLabel[next] ?? next}?`,
      detail: own ? "You stop managing this project and lose these settings at once. Only another manager or a workspace admin can give them back."
        : `They lose what ${withArticle(grant.role)} can do in this project.`, action: `Change to ${roleLabel[next] ?? next}` }, apply);
  }

  return <section className="panel" aria-labelledby="grants-title">
    {action.dialog}
    <h3 id="grants-title">Access grants</h3>
    {error && <LoadFailed what="The access grants" error={error} busy={grants.isFetching || directory.isFetching}
      onRetry={() => Promise.all([grants, directory].filter((query) => query.error).map((query) => query.refetch()))} />}
    {!error && !(grants.data && directory.data) && <PageLoading>Loading access grants…</PageLoading>}
    {grants.data && directory.data && <>
    <ul className="records">{grants.data.map((grant) => {
      if (grant.pluginName) return <li key={grant.id} className="trash-row">
        {/* A plugin's grant belongs to its install (ADR 0053): named and shown, not edited here (A03-3, A10-6). */}
        <span>{grant.pluginName} <span className="badge kind">Plugin</span></span>
        <span className="muted">{roleLabel[grant.role]} · change its projects under {admin
          ? <a href={href({ workspace, settings: "plugins" })} onClick={(event) => { event.preventDefault(); navigate({ workspace, settings: "plugins" }); }}>Settings › Plugins</a>
          : "Settings › Plugins (workspace owners and admins)"}</span>
      </li>;
      const person = personOf(grant.userId);
      const name = person?.name;
      // Owners and admins keep their access without a grant; a manager who gives up their own loses this page (P19-021).
      const own = grant.userId === user && !admin;
      const offered: Grant["role"][] = person?.role === "guest" ? grantRoles.filter((item) => item === "viewer" || item === "guest-commenter") : [...grantRoles];
      return <li key={grant.id} className="trash-row">
        <span>{name ?? <span className="muted">Someone no longer active in the workspace</span>}{person?.service && <> <span className="badge kind">Service identity</span></>}{own && <span className="muted"> (you)</span>}</span>
        <select className="grant-role" aria-label={`Project role for ${name ?? "this person"}`} value={grant.role} disabled={action.busy}
          onChange={(event) => { changeRole(grant, name ?? "this person", event.target.value as Grant["role"]); }}>
          {(offered.includes(grant.role) ? offered : [...offered, grant.role]).map((item) => <option key={item} value={item}>{roleLabel[item]}</option>)}
        </select>
        <button className="quiet danger" disabled={action.busy} onClick={() => {
          ask({ title: own ? `Give up your own access to ${project.name}?` : `Revoke ${name ?? "this"} ${roleLabel[grant.role]?.toLowerCase() ?? ""} access?`,
            detail: own ? "You stop managing this project and lose these settings at once. Only another manager or a workspace admin can give your access back."
              : `They lose this access to ${project.name} at once.`, action: own ? "Give up access" : "Revoke" }, () => {
            action.run(async () => {
              check(await api.DELETE("/workspaces/{workspace}/projects/{project}/grants/{grant}", {
                params: { path: { workspace, project: project.id, grant: grant.id }, header: { "If-Match": tag } },
              }));
              await refresh();
              announce(own ? `You gave up your access to ${project.name}.` : `Access of ${name ?? "this person"} revoked.`);
            });
          });
        }}>Revoke<span className="visually-hidden"> {name ?? "grant"}</span></button>
      </li>;
    })}</ul>
    {grants.data.length === 0 && <p className="muted">Only workspace owners and admins have access{project.visibility === "workspace" && ", and everyone in the workspace can view it"}.</p>}
    {choices.length > 0 ? <Form className="inline-form" action={action} fieldset={false} submit={(fields) => {
      action.run(async () => {
        data(await api.POST("/workspaces/{workspace}/projects/{project}/grants", {
          params: { path: { workspace, project: project.id }, header: { "If-Match": tag } },
          body: { userId: val(fields, "target"), role: val(fields, "role") as (typeof grantRoles)[number] },
        }));
        await refresh();
        announce(`${chosen?.name ?? "This person"} has access.`);
      });
    }}>
      <label className="field"><span>Grant access to</span><select name="target" required value={chosen?.id ?? ""} onChange={(event) => { setTarget(event.target.value); }}>
        {choices.map((person) => <option key={person.id} value={person.id}>{person.name}{person.service && " (service identity)"}{person.role === "guest" && " (guest: viewer or guest commenter only)"}</option>)}
      </select></label>
      <label className="field"><span>Project role</span><select key={chosen?.role === "guest" ? "guest" : "member"} name="role" defaultValue={chosen?.role === "guest" ? "viewer" : "contributor"}>
        {roles.map((item) => <option key={item} value={item}>{roleLabel[item]}</option>)}
      </select></label>
      <FormError />
      <button type="submit" className="secondary" disabled={action.busy}>Grant</button>
    </Form> : <p className="muted">Everyone in the workspace who could get a grant already has one.</p>}
    </>}
    <Alert>{action.error}</Alert>
  </section>;
}

const asPerson = (member: components["schemas"]["WorkspaceMember"]) => ({ id: member.userId, name: member.displayName, role: member.role, service: member.kind === "service" });

const grantRank: Record<string, number> = { manager: 3, contributor: 2, "guest-commenter": 1, viewer: 0 };

function TypeConfig({ project, config, version }: { project: Project; config: ProjectType; version: number }) {
  const { workspace, role } = useScope();
  const admin = isWorkspaceAdmin(role);
  const { configure } = may(project);
  const [bound, setBound] = useState(false);
  const fields = useFields(admin);
  const workflows = useWorkflows(admin);
  const refresh = useEverythingRefresh();
  const action = useAdminAction();
  const tag = versionTag(project.version);
  const name = config.type.settings.name;
  // Ticks are kept over refetches: saving another type, or a grant, makes a new version of the project (P18-005).
  const edits = useEdits(version, bindingTicks(config));
  const route = useRoute();
  useLeaveGuard(edits.dirty, { title: "Leave without saving?", detail: `Your changes to the fields of ${name} are not saved.` },
    (to) => to.workspace === route.workspace && to.settings === route.settings && to.item === route.item);
  // A project manager may not list workspace fields (403): the form then shows the bound fields only, and while the list loads
  // it shows and sends none, so a save never clears bindings it could not show (A07-1).
  const shown = shownFields(fields.data, !admin || fields.isError, config.fields, config.definitions);
  const current = config.workflow ? `${config.workflow.workflowId}:${String(config.workflow.version)}` : "";
  const save = (at: number) => {
    action.run(async () => {
      const result = await api.PUT("/workspaces/{workspace}/projects/{project}/issue-types/{typeId}", {
        params: { path: { workspace, project: project.id, typeId: config.type.key }, header: { "If-Match": versionTag(at) } },
        body: typeInput(edits.value, shown, config.fields),
      });
      if (result.response.status === 412) { await refresh(); edits.refused(at, `The ${name} settings`); return; }
      data(result);
      await refresh();
      announce(`${name} saved.`);
    });
  };
  return <li className="type-config">
    <Form action={action} fieldset={false} submit={() => { save(edits.version); }}>
      <fieldset disabled={action.busy || !configure} aria-label={`${name} settings`}>
        <label className="check"><input type="checkbox" name="active" checked={edits.value.active} onChange={(event) => { edits.set({ ...edits.value, active: event.target.checked }); }} /> <strong>{name}</strong> accepts new issues</label>
        {shown && shown.length > 0 && <TableScroll label={`Fields of ${name}`}><table className="issues">
          <thead><tr><th scope="col">Field</th><th scope="col">Used</th><th scope="col">Required on create</th></tr></thead>
          <tbody>{shown.map((field) => <tr key={field.id}>
            <td>{field.definition.name}{!field.definition.active && <span className="muted"> (inactive)</span>}</td>
            <td><label className="check-target"><input type="checkbox" name={`field:${field.id}`} checked={edits.value.used.includes(field.id)} onChange={(event) => { edits.set(tick(edits.value, "used", field.id, event.target.checked)); }} aria-label={`Use ${field.definition.name} on ${name}`} /></label></td>
            <td><label className="check-target"><input type="checkbox" name={`required:${field.id}`} checked={edits.value.required.includes(field.id)} onChange={(event) => { edits.set(tick(edits.value, "required", field.id, event.target.checked)); }} aria-label={`Require ${field.definition.name} on ${name}`} /></label></td>
          </tr>)}</tbody>
        </table></TableScroll>}
        {(!admin || fields.isError) && <p className="muted">{shown?.length ? "These are the fields this type uses." : "This type uses no custom fields."} Workspace owners and admins add other fields.</p>}
        <FormError />
        <Behind edits={edits} what={`The ${name} settings`} busy={action.busy} onOverwrite={() => { save(version); }} onLoad={edits.load} />
        {configure && <button type="submit" className="secondary" disabled={edits.behind}>Save {name}</button>}
      </fieldset>
    </Form>
    {!admin ? <p className="muted">Workflow for {name}: {config.workflow ? `a published workflow (version ${String(config.workflow.version)})` : "the built-in default"}. Workspace owners and admins choose workflows.</p>
    : <div className="inline-form">
      <label className="field"><span>Workflow for {name}</span>
        <select value={current} aria-describedby={`workflow-hint-${config.type.key}`} disabled={action.busy || !configure || !workflows.data} onChange={(event) => {
          const [workflowId, version] = event.target.value.split(":");
          if (!workflowId || !version) return;
          action.run(async () => {
            const result = await api.PUT("/workspaces/{workspace}/projects/{project}/issue-types/{typeId}/workflow", {
              params: { path: { workspace, project: project.id, typeId: config.type.key }, header: { "If-Match": tag } },
              body: { workflowId, version: Number(version) },
            });
            // A closed workflow takes the type only with issues in statuses the binder could put them in (ADR 0121).
            if (result.error?.code === "binding_status_unreachable") {
              const reasons = ruleReasons(result.error, { approvals: "a transition on the way there needs approvals, which this workflow has not given" });
              throw new Error(`${result.error.detail ?? result.error.title}${reasons ? ` Its rules stop you: ${reasons}.` : ""}`);
            }
            data(result);
            await refresh();
            setBound(true);
            announce(`Workflow of ${name} changed.`);
          });
        }}>
          {!config.workflow && <option value="">Built-in default</option>}
          {config.workflow && !workflows.data?.some((flow) => `${flow.id}:${String(flow.latestVersion)}` === current) &&
            <option value={current}>Current binding (version {config.workflow.version})</option>}
          {(workflows.data ?? []).filter((flow) => flow.latestVersion > 0).map((flow) =>
            <option key={flow.id} value={`${flow.id}:${String(flow.latestVersion)}`}>{flow.name} (version {flow.latestVersion})</option>)}
        </select>
      </label>
      <p className="hint" id={`workflow-hint-${config.type.key}`}>Applies at once.</p>
    </div>}
    {bound && <NewColumns project={project} type={config.type.key} name={name} onDone={() => { setBound(false); }} />}
    <Alert>{action.error}</Alert>
    {action.dialog}
  </li>;
}

/**
 * After a type got another workflow: statuses that share a column of the project's board with another one, which looks the same
 * there and takes no cards of its own, and a way to give each its column (P18-014).
 */
function NewColumns({ project, type, name, onDone }: { project: Project; type: string; name: string; onDone: () => void }) {
  const { workspace } = useScope();
  const key = useKey();
  const refresh = useEverythingRefresh();
  const action = useAdminAction();
  const view = useViews().data?.find((item) => item.projectDefault && item.scopeId === project.id);
  const board = useQuery({
    queryKey: key("board", view?.id ?? "", "columns"), enabled: Boolean(view),
    queryFn: async ({ signal }) => data(await api.GET("/workspaces/{workspace}/views/{view}/columns", { params: { path: { workspace, view: view?.id ?? "" } }, signal })),
  });
  const statuses = useProjectTypes(project.id).data?.find((item) => item.type.key === type)?.statuses ?? [];
  const shared = board.data?.canEdit ? sharedStatuses(board.data.columns, project.id, type, statuses) : [];
  if (!view || !board.data || shared.length === 0) return null;
  const { columns, viewVersion } = board.data;
  const names = shared.map((status) => status.name).join(shared.length === 2 ? " and " : ", ");
  return <div className="notice" role="status">
    <p>On the board of {project.name}, {name} issues in {names} stand in the column of another status, so you can’t move a card there.</p>
    <div className="actions">
      <button type="button" className="secondary" disabled={action.busy} onClick={() => {
        action.run(async () => {
          data(await api.PUT("/workspaces/{workspace}/views/{view}/columns", {
            params: { path: { workspace, view: view.id }, header: { "If-Match": versionTag(viewVersion) } }, body: { columns: ownColumns(columns, project.id, type, shared) },
          }));
          await refresh();
          announce(`Added ${shared.length === 1 ? "a column" : "columns"} for ${names} to the board.`);
          onDone();
        });
      }}>Add {shared.length === 1 ? "a column" : "columns"} for {names}</button>
      <button type="button" className="quiet" onClick={onDone}>Leave the board as it is</button>
    </div>
    <Alert>{action.error}</Alert>{action.dialog}
  </div>;
}

/** The issue types of a project with their settings. */
function useConfiguredTypes(project: Project) {
  const { workspace } = useScope();
  const key = useKey();
  return useQuery({
    // The forms below stay while the list for a new version loads, with what is ticked in them.
    queryKey: key("project-types", project.id, "admin", project.version), placeholderData: keepPreviousData,
    queryFn: async ({ signal }) => data(await api.GET("/workspaces/{workspace}/projects/{project}/issue-types", {
      params: { path: { workspace, project: project.id } }, signal,
    })).items,
  });
}

function ProjectTypes({ project }: { project: Project }) {
  const { workspace, role } = useScope();
  const admin = isWorkspaceAdmin(role);
  const refresh = useEverythingRefresh();
  const action = useAdminAction();
  const types = useConfiguredTypes(project);
  // Types added under Types and fields after the project was made have no project setting yet (A07-3).
  const all = useIssueTypes();
  // What the type forms choose from. Without it they still show and keep what is set, so only this part says what is missing.
  const fields = useFields(admin), workflows = useWorkflows(admin);
  const missing = [all, fields, workflows].filter((query) => query.error);
  // The version the list was read at: while a newer one loads, the forms still show the old one's settings.
  const [version, setVersion] = useState(project.version);
  if (!types.isPlaceholderData && types.data && version !== project.version) setVersion(project.version);
  const configured = new Set((types.data ?? []).map((config) => config.type.key));
  const unused = types.data ? (all.data ?? []).filter((type) => !configured.has(type.key)) : [];
  return <section className="panel" aria-labelledby="types-title">
    {action.dialog}
    <h3 id="types-title">Issue types, fields, and workflows</h3>
    <p className="instruction">A workflow change keeps existing statuses only when the new workflow has them in the same category. Use workflow publication to rename or remove statuses.
      The built-in default lets issues move between any statuses and cannot be restricted; to restrict moves, choose a published
      workflow for the type and turn off its open transitions in {isWorkspaceAdmin(role)
        ? <a href={href({ workspace, settings: "workflows" })} onClick={(event) => { event.preventDefault(); navigate({ workspace, settings: "workflows" }); }}>Settings › Workflows</a>
        : "Settings › Workflows"}.</p>
    {types.error && <LoadFailed what="The issue types" error={types.error} busy={types.isFetching} onRetry={() => types.refetch()} />}
    {types.isPending && <PageLoading>Loading issue types…</PageLoading>}
    {types.data && missing[0] && <LoadFailed inline what="The types, fields and workflows to choose from" error={missing[0].error} busy={missing.some((query) => query.isFetching)}
      onRetry={() => Promise.all(missing.map((query) => query.refetch()))} />}
    <ul className="records">{(types.data ?? []).map((config) =>
      <TypeConfig key={config.type.key} project={project} config={config} version={version} />)}</ul>
    {unused.length > 0 && <>
      <h4>Other issue types in this workspace</h4>
      <p className="muted">Not used in {project.name} yet. Adding one lets people create issues of that type here; you can turn it off again above.</p>
      <ul className="records">{unused.map((type) => <li key={type.key} className="trash-row">
        <span><strong>{type.settings.name}</strong> <code>{type.key}</code></span>
        {may(project).configure && <button type="button" className="secondary" disabled={action.busy} onClick={() => {
          action.run(async () => {
            data(await api.PUT("/workspaces/{workspace}/projects/{project}/issue-types/{typeId}", {
              params: { path: { workspace, project: project.id, typeId: type.key }, header: { "If-Match": versionTag(project.version) } },
              body: { active: true, fields: [] },
            }));
            await refresh();
          });
        }}>Add {type.settings.name} to {project.name}</button>}
      </li>)}</ul>
    </>}
    <Alert>{action.error}</Alert>
  </section>;
}

export function Projects() {
  const { workspace, role, instanceAdmin, projects: known } = useScope();
  const route = useRoute();
  const projects = useAdminProjects();
  const action = useAdminAction();
  const [created, setCreated] = useState(0);
  const manageable = (projects.data ?? []).filter((project) => project.capabilities.administer);
  // The shell knows the active projects already, so the settings of an open one are asked for together with the list.
  const selected = projects.data ? manageable.find((project) => project.id === route.item) : known.find((project) => project.id === route.item && project.capabilities.administer);
  // Opened by its address, the page is one loader in one place and then whole (ADR 0188 §2, REV2-11). A project opened from the
  // list takes the place of what is under it once it can be drawn, or after HOLD_MS with its name and one loader (ADR 0188 §3).
  // Asked for beside the projects, though drawn under them (Y2-7).
  useDeletedProjects(!route.item && (isWorkspaceAdmin(role) || instanceAdmin === true));
  const [ready, setReady] = useState<string>();
  const drawn = useOnce(!projects.isPending && (!selected || ready === selected.id));
  const first = Boolean(route.item) && !drawn;
  const { shown: item, show } = useKept(route.item, route.item ?? "none", { hold: () => selected !== undefined && drawn, callOff: (id) => callOff({ ...route, item: id }) });
  const open = [item, route.item].flatMap((id, at, ids) => id !== undefined && ids.indexOf(id) === at ? manageable.find((project) => project.id === id) ?? (id === selected?.id ? selected : []) : []);
  return <>
    {first ? <PageLoading>Loading project…</PageLoading> : <><section className="panel" aria-labelledby="projects-title">
      {/* While a project is open, the way to a new one stands at the heading's end, not among the projects (REV2-13). */}
      <div className="section-head"><h2 id="projects-title">Projects you manage</h2>
        {/* One thing to finish at a time (R07b-9): while a project is open, its own settings are the page's form. */}
        {projects.data && isWorkspaceAdmin(role) && item && <button type="button" className="secondary with-icon"
          onClick={() => { navigate({ workspace, settings: "projects" }); focusSoon("new-project-name"); }}><NavIcon name="plus" />New project</button>}</div>
      {projects.error && <LoadFailed what="The projects" error={projects.error} busy={projects.isFetching} onRetry={() => projects.refetch()} />}
      {projects.isPending && <PageLoading>Loading projects…</PageLoading>}
      {projects.data && <>
        {manageable.length === 0 && <p className="muted">You don’t manage any projects.</p>}
        {route.item && !selected && <p className="notice" role="status">You don’t manage this project, so its settings are not shown. One of its managers or a workspace admin can change them.</p>}
        {manageable.length > 0 && <nav className="chips" aria-label="Managed projects">{manageable.map((project) =>
          <button key={project.id} className="secondary" aria-current={project.id === route.item ? "true" : undefined}
            onClick={() => { navigate({ workspace, settings: "projects", item: project.id }); focusSoon("project-title"); }}>
            <code>{project.key}</code> {project.name}{project.archivedAt && " (archived)"}
          </button>)}</nav>}
        {/* Hidden, not gone: what was typed in it is still there afterwards (REV1-4). */}
        {isWorkspaceAdmin(role) && <NewProject key={created} hidden={Boolean(item)} action={action} onCreated={() => { setCreated(created + 1); }} />}
      </>}
      <Alert>{action.error}</Alert>
      {action.dialog}
    </section>
    {/* Part of the list, like the form: not above an open project's settings. */}
    {projects.data && !item && (isWorkspaceAdmin(role) || instanceAdmin) && <DeletedProjects />}</>}
    {/* Keyed by project only: every grant or rename makes a new version, and a refetch must not drop what someone is typing in an
        editor or dialog below (P19-001), nor a public URL shown once. */}
    {open.map((project) => <OpenProject key={project.id} project={project} shown={!first && project.id === item} onReady={(id) => { setReady(id); if (id === route.item) show(); }} />)}
  </>;
}

/** The settings of the open project, under its name. Not `shown`: only read, while the page has a loader of its own; `onReady` ends that. */
function OpenProject({ project, shown, onReady }: { project: Project; shown: boolean; onReady: (project: string) => void }) {
  const { workspace, role } = useScope();
  const admin = isWorkspaceAdmin(role);
  // The first parts wait for each other, behind one loader, so that none pushes the next one down (ADR 0185, R07-2). All parts
  // are there from the start, unseen, so that what each reads is asked for once and at the same time (REV2-11); those further
  // down, screens below, have a loader of their own if theirs takes longer.
  const waits = useFirstLoad(useGrants(project), useMembers(admin), useServiceIdentities(admin), useGrantable(project, !admin),
    useConfiguredTypes(project), useIssueTypes(), useFields(admin), useWorkflows(admin));
  const { id } = project;
  const ready = useEffectEvent(onReady);
  // Before the paint, so that it stands in the frame its last part is known in.
  useLayoutEffect(() => { if (!waits) ready(id); }, [waits, id]);
  return <div className="admin-parts" data-waits={!shown || undefined}>
    <h2 id="project-title"><code>{project.key}</code> {project.name}</h2>
    {/* From the project's settings to the project itself, e.g. right after creating it (A17-14 b). */}
    <p className="link-line"><a href={href({ workspace, project: project.id })} onClick={(event) => { follow(event, { workspace, project: project.id }); }}>Open the project</a></p>
    {project.archivedAt && <p className="notice">{project.name} is archived. Restore it under General to change its types, templates, rules, milestones or pipelines; access can still be changed.</p>}
    {waits && <PageLoading held>Loading project…</PageLoading>}
    <div className="admin-parts" data-waits={waits || undefined}><Sections>
      <ProjectSettings project={project} />
      <Grants project={project} />
      <ProjectTypes project={project} />
      <Templates project={project} />
      <Recurrences project={project} />
      <Milestones project={project} />
      <Automations project={project} />
      <Pipelines project={project} />
      <Publications project={project} />
    </Sections></div>
  </div>;
}

/** The parts of a project's settings, by the id of their heading. */
const sections = [["project-settings", "General"], ["grants-title", "Access"], ["types-title", "Issue types"], ["templates-title", "Templates"], ["recurrences-title", "Recurring issues"],
  ["milestones-title", "Milestones"], ["automations-title", "Automations"], ["pipelines-title", "Pipelines"], ["publications-title", "Public boards"]] as const;

/** A project's settings under links to their parts, since the page is several screens long (P19-018). A part the reader does not get has no link. */
function Sections({ children }: { children: ReactNode }) {
  const box = useRef<HTMLDivElement>(null);
  const [shown, setShown] = useState<string[]>([]);
  useLayoutEffect(() => {
    const element = box.current;
    if (!element) return undefined;
    const look = () => {
      const found = sections.map(([id]) => id).filter((id) => element.querySelector(`#${id}`));
      setShown((now) => now.join() === found.join() ? now : found);
    };
    // Parts come and go with their data; each is a child of the box.
    const watch = new MutationObserver(look);
    watch.observe(element, { childList: true });
    look();
    return () => { watch.disconnect(); };
  }, []);
  return <>
    <nav className="section-nav" aria-label="Project settings">{sections.filter(([id]) => shown.includes(id)).map(([id, label]) =>
      <a key={id} href={`#${id}`} onClick={(event) => { event.preventDefault(); focusOn(id); document.getElementById(id)?.scrollIntoView({ block: "start" }); }}>{label}</a>)}</nav>
    <div ref={box}>{children}</div>
  </>;
}

/**
 * Settings › Projects › New project: name, key and slug. Key and slug follow the name until edited (A17-14); the slug falls back
 * to the key for names without Latin letters, and must differ from every project's, deleted and purged ones included (A03-6).
 */
function NewProject({ action, hidden, onCreated }: { action: ReturnType<typeof useAdminAction>; hidden: boolean; onCreated: () => void }) {
  const { workspace } = useScope();
  const refresh = useEverythingRefresh();
  const [name, setName] = useState("");
  const key = useSuggested(suggestKey(name));
  const slug = useSuggested(slugify(name) || slugify(key.value));
  return <Form hidden={hidden} className="new-project" aria-labelledby="new-project-title" action={action} fieldset={false} submit={(fields) => {
    action.run(async () => {
      const result = await api.POST("/workspaces/{workspace}/projects", {
        params: { path: { workspace } },
        body: { name: name.trim(), slug: val(fields, "slug"), key: val(fields, "key").toUpperCase(), visibility: val(fields, "visibility") as Project["visibility"] },
      });
      if (result.error?.code === "slug_taken") throw fieldError("Another project uses this slug, or used it before it was deleted. Choose another slug.", "slug");
      if (result.error?.code === "project_key_taken") throw fieldError("Another project uses this key, or used it before it was deleted. Choose another key.", "key");
      const project = data(result);
      await refresh();
      navigate({ workspace, settings: "projects", item: project.id });
      announce(`${project.name} created. These are its settings.`);
      focusSoon("project-title");
      onCreated();
    });
  }}>
    <h3 id="new-project-title">New project</h3>
    <div className="row">
    <label className="field"><span>New project name</span><input id="new-project-name" name="name" required maxLength={200} value={name} onChange={(event) => { setName(event.target.value); }} /></label>
    <label className="field"><span>Key</span><input name="key" required pattern="[A-Za-z][A-Za-z0-9]{1,9}" maxLength={10} title="2 to 10 letters or digits, starting with a letter" {...key} /></label>
    </div>
    <div className="row">
    <label className="field"><span>Slug</span><input name="slug" required pattern={slugPattern} maxLength={63} title={`Use ${slugRule}.`} aria-describedby="project-slug-rule" {...slug} /></label>
    <VisibilityField />
    </div>
    <p id="project-slug-rule" className="hint">Key and slug must be unique in the workspace. The slug uses {slugRule}.</p>
    <FormError />
    <button type="submit" disabled={action.busy}>Create project</button>
  </Form>;
}

function useDeletedProjects(on: boolean) {
  const { workspace } = useScope();
  return useQuery({
    queryKey: useKey()("admin", "deleted-projects"), enabled: on,
    queryFn: async ({ signal }) => data(await api.GET("/workspaces/{workspace}/deleted-projects", { params: { path: { workspace } }, signal })).items,
  });
}

/** Soft-deleted projects (ADR 0081), restorable by workspace owners and admins;
 * owners and instance administrators can purge them for good (ADR 0082). */
function DeletedProjects() {
  const { workspace, role, instanceAdmin } = useScope();
  const key = useKey();
  const client = useQueryClient();
  const refresh = useEverythingRefresh();
  const action = useAdminAction();
  const deleted = useDeletedProjects(true);
  if (!deleted.error && !deleted.data?.length) return null;
  return <section className="panel" aria-labelledby="deleted-projects-title">
    {action.dialog}
    <h2 id="deleted-projects-title">Deleted projects</h2>
    {deleted.error && <LoadFailed what="The deleted projects" error={deleted.error} busy={deleted.isFetching} onRetry={() => deleted.refetch()} />}
    {deleted.data && <ul>{deleted.data.map((p) => <li key={p.id}><code>{p.key}</code> {p.name} <span className="muted">deleted {formatDateTime(p.deletedAt)}</span>{" "}
      <button className="secondary" disabled={action.busy} onClick={() => {
        action.run(async () => {
          check(await api.POST("/workspaces/{workspace}/projects/{project}/undelete", { params: { path: { workspace, project: p.id } } }));
          await client.invalidateQueries({ queryKey: key("admin", "deleted-projects") });
          await refresh();
        });
      }}>Restore<span className="visually-hidden"> {p.name}</span></button>
      {(role === "owner" || instanceAdmin) && <>{" "}<button className="secondary danger" disabled={action.busy} onClick={() => {
        ask({ title: "Permanently delete this project?", detail: "Its issues, comments and files are erased and cannot be restored. The key stays reserved.", action: "Delete permanently", typed: p.name }, () => {
          action.run(async () => {
            check(await api.POST("/workspaces/{workspace}/projects/{project}/purge", { params: { path: { workspace, project: p.id } } }));
            await client.invalidateQueries({ queryKey: key("admin", "deleted-projects") });
          });
        });
      }}>Delete permanently<span className="visually-hidden"> {p.name}</span></button></>}</li>)}</ul>}
    <Alert>{action.error}</Alert>
  </section>;
}
