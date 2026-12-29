import type { components } from "@schoty/sdk";
import { keepPreviousData, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffectEvent, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { api, check, data, pages, versionTag } from "../api.ts";
import { focusOn, focusSoon } from "../focus.ts";
import { Alert, fieldError, Form, FormError, useSuggested, val } from "../forms.tsx";
import { isWorkspaceAdmin, useAssignable, useKey, usePeople, useScope, type Project } from "../issues.ts";
import { callOff, follow, href, navigate, useRoute } from "../route.ts";
import { useMembers } from "./Access.tsx";
import { useServiceIdentities } from "./ServiceIdentities.tsx";
import { grantRoleFacts, grantRoleOptions, grantRoles, roleLabel, SaveBar, useAdminAction, withArticle } from "./common.tsx";
import { Button } from "../ux/Button.tsx";
import { CompareChoice } from "../ux/Compare.tsx";
import { Section } from "../ux/Layout.tsx";
import { Notice } from "../ux/Notice.tsx";
import { SearchSelect } from "../ux/SearchSelect.tsx";
import { fill } from "../ux/remember.ts";
import { slugify, slugPattern, slugRule, suggestKey } from "../naming.ts";
import { useFields, useIssueTypes, useWorkflows } from "./Config.tsx";
import { ProjectTypes, useConfiguredTypes } from "./ProjectTypes.tsx";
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
import { announce } from "../announce.tsx";
import { useEdits } from "../edits.ts";
import { Behind } from "../Conflict.tsx";
import { useLeaveGuard } from "../leave.ts";
import { LoadFailed } from "../LoadFailed.tsx";
import { PageLoading } from "../loading.tsx";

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
  const { workspace } = useScope();
  const refresh = useEverythingRefresh();
  const action = useAdminAction();
  const settingsOf = (item: Project) => ({ name: item.name, visibility: item.visibility, defaultAssigneeId: item.defaultAssigneeId ?? "" });
  const edits = useEdits(project.version, settingsOf(project));
  const route = useRoute();
  useLeaveGuard(edits.dirty, { title: "Leave without saving?", detail: `Your changes to ${project.name} are not saved.` },
    (to) => to.workspace === route.workspace && to.settings === route.settings && to.item === route.item);
  const save = (version: number) => {
    action.run(async () => {
      const result = await api.PATCH("/workspaces/{workspace}/projects/{project}", {
        params: { path: { workspace, project: project.id }, header: { "If-Match": versionTag(version) } },
        body: { name: edits.value.name.trim(), visibility: edits.value.visibility, defaultAssigneeId: edits.value.defaultAssigneeId || null },
      });
      if (result.response.status === 412) { await refresh(); edits.refused(version, "This project"); return; }
      const saved = data(result);
      edits.saved(saved.version, settingsOf(saved));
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
          <label className="field"><span>Project name</span><input name="name" {...fill.thingName()} value={edits.value.name} onChange={(event) => { edits.set({ ...edits.value, name: event.target.value }); }} required maxLength={200} /></label>
          <VisibilityField value={edits.value.visibility} onChange={(visibility) => { edits.set({ ...edits.value, visibility }); }} />
          <DefaultAssigneeField project={project} value={edits.value.defaultAssigneeId} onChange={(defaultAssigneeId) => { edits.set({ ...edits.value, defaultAssigneeId }); }} />
        </div>
        <p id="default-assignee-hint" className="hint">New issues go to the default assignee unless someone else, or nobody, is chosen. Imported issues keep the assignees of the file.</p>
        <FormError />
        <Behind edits={edits} what="This project" busy={action.busy} onOverwrite={() => { save(project.version); }} onLoad={edits.load} />
        <SaveBar dirty={edits.dirty && !edits.behind}><button type="submit" disabled={edits.behind}>Save project</button></SaveBar>
      </fieldset>
    </Form>
    <Alert>{action.error}</Alert>
  </section>;
}

/**
 * Archiving and deleting a project: last in its Project group, in a danger region of their own, away from Save project (Von
 * Restorff effect, serial position, Fitts's law). Both can be restored, so each happens at once and the toast offers Undo
 * instead of a question (Tesler's law, Flow); the toast names the project and what happened.
 */
function ProjectLifecycle({ project }: { project: Project }) {
  const { workspace, role, instanceAdmin } = useScope();
  const refresh = useEverythingRefresh();
  const action = useAdminAction();
  const tag = versionTag(project.version);
  const admin = isWorkspaceAdmin(role) || instanceAdmin === true;
  const path = { workspace, project: project.id };
  return <Section tone="danger" level={3} title="Danger zone" headingId="project-danger-title"
    description={<>{project.archivedAt ? "Archived: its issues are read-only until it is restored." : "Archiving makes its issues read-only; it can be restored at any time."}
      {admin && " Deleting hides it from everyone; owners and admins can restore it under Deleted projects."}</>}>
    {action.dialog}
    <div className="actions">
      {!project.archivedAt && <button className="secondary danger" disabled={action.busy} onClick={() => {
        action.run(async () => {
          const archived = data(await api.POST("/workspaces/{workspace}/projects/{project}/archive", { params: { path, header: { "If-Match": tag } } }));
          await refresh();
          announce(`${project.key} ${project.name} archived: its issues are read-only.`, { undo: () => {
            action.run(async () => {
              data(await api.POST("/workspaces/{workspace}/projects/{project}/restore", { params: { path, header: { "If-Match": versionTag(archived.version) } } }));
              await refresh();
              announce(`${project.name} restored.`);
            });
          } });
        });
      }}>Archive project</button>}
      {admin && <button className="secondary danger" disabled={action.busy} onClick={() => {
        action.run(async () => {
          check(await api.DELETE("/workspaces/{workspace}/projects/{project}", { params: { path } }));
          await refresh();
          navigate({ workspace, settings: "projects" });
          announce(`${project.key} ${project.name} deleted for everyone. It is listed under Deleted projects.`, { undo: () => {
            action.run(async () => {
              check(await api.POST("/workspaces/{workspace}/projects/{project}/undelete", { params: { path } }));
              await refresh();
              navigate({ workspace, settings: "projects", item: project.id });
              announce(`${project.name} restored.`);
            });
          } });
        });
      }}>Delete project</button>}
    </div>
    <Alert>{action.error}</Alert>
  </Section>;
}

/** An archived project says so where its settings start, with the way back beside it (selective attention, Tesler's law). */
function ArchivedNotice({ project }: { project: Project }) {
  const { workspace } = useScope();
  const refresh = useEverythingRefresh();
  const action = useAdminAction();
  return <Notice tone="warn" live={false} action={<Button variant="secondary" busy={action.busy} busyLabel="Restoring…" onClick={() => {
    action.run(async () => {
      data(await api.POST("/workspaces/{workspace}/projects/{project}/restore", { params: { path: { workspace, project: project.id }, header: { "If-Match": versionTag(project.version) } } }));
      await refresh();
      announce(`${project.name} restored.`);
    });
  }}>Restore project</Button>}>
    {action.dialog}
    {project.name} is archived. Restore it to change its types, templates, rules, milestones or pipelines; access can still be changed.
    <Alert>{action.error}</Alert>
  </Notice>;
}

function VisibilityField({ value, onChange }: { value?: Project["visibility"]; onChange?: (value: Project["visibility"]) => void }) {
  // Workspace visibility makes members viewers (ADR 0083): editing needs a project grant (A17-3).
  return <label className="field"><span>Visibility</span><select name="visibility" {...(value ? { value } : { defaultValue: "private" })} onChange={(event) => { onChange?.(event.target.value as Project["visibility"]); }}>
    <option value="private">Private to people with access</option><option value="workspace">Everyone in the workspace can view</option>
  </select></label>;
}

/** Who gets the project's new issues when nobody is chosen (ADR 0204): the people who can be assigned in it. */
function DefaultAssigneeField({ project, value, onChange }: { project: Project; value: string; onChange: (value: string) => void }) {
  const assignable = useAssignable(project.id);
  const names = usePeople([project.id]);
  const people = assignable.data ?? [];
  // The one who is set stays in the list while the others load, and when they can no longer be assigned: they then get nothing.
  const missing = value !== "" && !people.some((person) => person.id === value);
  // People are data and can be many: searchable, the ones picked lately first (choice overload, working memory). "No one" is
  // the safe default and stays first.
  return <label className="field"><span>Default assignee</span>
    <SearchSelect name="defaultAssignee" value={value} onChange={onChange} recentKey={`recent:people:${project.id}`} placeholder="No one"
      options={[{ value: "", label: "No one" },
        ...(missing ? [{ value, label: names.get(value) ?? "Unknown person", ...(assignable.data && { hint: "can’t be assigned any more" }) }] : []),
        ...people.map((person) => ({ value: person.id, label: person.displayName }))]} /></label>;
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
  // The role picked for the next grant; one the chosen person may not have falls back to the safe default for them.
  const [picked, setPicked] = useState<string>("contributor");
  const grantRole = (roles as string[]).includes(picked) ? picked : chosen?.role === "guest" ? "viewer" : "contributor";

  /**
   * Changes a grant's role in one request (A03-10, ADR 0103). Another person's role can be set back, so it changes at once and
   * the toast offers Undo (Tesler's law); giving up one's own management cannot be undone from here, so that asks first.
   */
  function changeRole(grant: Grant, name: string, next: Grant["role"]) {
    const set = (role: Grant["role"], version: string, undo?: () => void) => {
      action.run(async () => {
        data(await api.PATCH("/workspaces/{workspace}/projects/{project}/grants/{grant}", {
          params: { path: { workspace, project: project.id, grant: grant.id }, header: { "If-Match": version } }, body: { role },
        }));
        await refresh();
        announce(`${name} is now ${withArticle(role)} on ${project.name}.`, { undo });
      });
    };
    const own = grant.userId === user && !admin;
    if (own && (grantRank[next] ?? 0) < (grantRank[grant.role] ?? 0)) {
      ask({ title: `Change your own role on ${project.name} to ${roleLabel[next] ?? next}?`, object: project.name,
        detail: "You stop managing this project and lose these settings at once. Only another manager or a workspace admin can give them back.", action: `Change to ${roleLabel[next] ?? next}` },
      () => { set(next, tag); });
      return;
    }
    // The project's version moves with the change: the undo reads it again rather than send a stale one.
    set(next, tag, () => { void readVersion().then((version) => { set(grant.role, version); }); });
  }
  const readVersion = async () => versionTag(data(await api.GET("/workspaces/{workspace}/projects/{project}", { params: { path: { workspace, project: project.id } } })).version);

  return <section className="panel" aria-labelledby="grants-title">
    {action.dialog}
    <h3 id="grants-title">Access grants</h3>
    {error && <LoadFailed what="The access grants" error={error} busy={grants.isFetching || directory.isFetching}
      onRetry={() => Promise.all([grants, directory].filter((query) => query.error).map((query) => query.refetch()))} />}
    {!error && !(grants.data && directory.data) && <PageLoading shape="list" rows={3}>Loading access grants…</PageLoading>}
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
        {/* Picked with Enter or a click, never on each arrow key (BUG-10). */}
        <SearchSelect className="grant-role" aria-label={`Project role for ${name ?? "this person"}`} value={grant.role} disabled={action.busy}
          onChange={(next) => { if (next !== grant.role) changeRole(grant, name ?? "this person", next as Grant["role"]); }}
          options={(offered.includes(grant.role) ? offered : [...offered, grant.role]).map((item) => ({ value: item, label: roleLabel[item] ?? item }))} />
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
    {/* Who, then which role: the project roles side by side with what each may do (choice overload, cognitive bias). */}
    {choices.length > 0 ? <Form className="grant-form" action={action} fieldset={false} submit={(fields) => {
      action.run(async () => {
        data(await api.POST("/workspaces/{workspace}/projects/{project}/grants", {
          params: { path: { workspace, project: project.id }, header: { "If-Match": tag } },
          body: { userId: val(fields, "target"), role: (val(fields, "role") || grantRole) as (typeof grantRoles)[number] },
        }));
        await refresh();
        announce(`${chosen?.name ?? "This person"} has access.`);
      });
    }}>
      <label className="field"><span>Grant access to</span>
        <SearchSelect name="target" required value={chosen?.id ?? ""} onChange={setTarget} recentKey={`recent:people:${workspace}`}
          options={[...choices].sort((a, b) => Number(a.service) - Number(b.service)).map((person) => ({ value: person.id, label: person.name, group: person.service ? "Service identities" : "People",
            ...(person.role === "guest" && { hint: "guest: viewer or guest commenter only" }) }))} /></label>
      <CompareChoice legend="Project role" name="role" value={grantRole} onChange={setPicked} recommended={chosen?.role === "guest" ? "viewer" : "contributor"}
        facts={grantRoleFacts} options={grantRoleOptions(roles, "Not for guests")} />
      <FormError />
      <div className="actions"><Button type="submit" variant="secondary" busy={action.busy} busyLabel="Granting…">Grant</Button></div>
    </Form> : <p className="muted">Everyone in the workspace who could get a grant already has one.</p>}
    </>}
    <Alert>{action.error}</Alert>
  </section>;
}

const asPerson = (member: components["schemas"]["WorkspaceMember"]) => ({ id: member.userId, name: member.displayName, role: member.role, service: member.kind === "service" });

const grantRank: Record<string, number> = { manager: 3, contributor: 2, "guest-commenter": 1, viewer: 0 };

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
    {first ? <PageLoading shape="form" rows={6}>Loading project…</PageLoading> : <><section className="panel" aria-labelledby="projects-title">
      {/* While a project is open, the way to a new one stands at the heading's end, not among the projects (REV2-13). */}
      <div className="section-head"><h2 id="projects-title">Projects you manage</h2>
        {/* One thing to finish at a time (R07b-9): while a project is open, its own settings are the page's form. */}
        {projects.data && isWorkspaceAdmin(role) && item && <button type="button" className="secondary with-icon"
          onClick={() => { navigate({ workspace, settings: "projects" }); focusSoon("new-project-name"); }}><NavIcon name="plus" />New project</button>}</div>
      {projects.error && <LoadFailed what="The projects" error={projects.error} busy={projects.isFetching} onRetry={() => projects.refetch()} />}
      {projects.isPending && <PageLoading shape="list" rows={3}>Loading projects…</PageLoading>}
      {projects.data && <>
        {manageable.length === 0 && <p className="muted">You don’t manage any projects.{isWorkspaceAdmin(role) ? " Create one below." : " A project’s manager or a workspace admin can make you one."}</p>}
        {route.item && !selected && <p className="notice" role="status">You don’t manage this project, so its settings are not shown. One of its managers or a workspace admin can change them.</p>}
        {/* Things to open are links (Jakob's law, mental model): they open in a new tab too, and say which one is open. */}
        {manageable.length > 0 && <nav className="chips" aria-label="Managed projects">{manageable.map((project) => {
          const to = { workspace, settings: "projects", item: project.id };
          return <a key={project.id} className="button secondary" href={href(to)} aria-current={project.id === route.item ? "page" : undefined}
            onClick={(event) => { if (follow(event, to)) focusSoon("project-title"); }}>
            <code>{project.key}</code> {project.name}{project.archivedAt && " (archived)"}
          </a>;
        })}</nav>}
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
    {project.archivedAt && <ArchivedNotice project={project} />}
    {waits && <PageLoading held shape="form" rows={6}>Loading project…</PageLoading>}
    <div className="admin-parts" data-waits={waits || undefined}><Sections parts={{
      project: <><ProjectSettings project={project} /><Grants project={project} /><ProjectLifecycle project={project} /></>,
      issues: <><ProjectTypes project={project} /><Templates project={project} /><Recurrences project={project} /><Milestones project={project} /></>,
      automation: <><Automations project={project} /><Pipelines project={project} /></>,
      sharing: <Publications project={project} />,
    }} /></div>
  </div>;
}

/**
 * The parts of a project's settings, by the id of their heading, in four labelled groups of at most five (chunking, Miller's
 * law): the project itself first, with its danger zone last inside it, apart from Save project (serial position, Von Restorff).
 */
const sections = [
  ["project", "Project", [["project-settings", "General"], ["grants-title", "Access"], ["project-danger-title", "Danger zone"]]],
  ["issues", "Issues", [["types-title", "Issue types"], ["project-fields-title", "Fields"], ["templates-title", "Templates"], ["recurrences-title", "Recurring issues"], ["milestones-title", "Milestones"]]],
  ["automation", "Automation", [["automations-title", "Automations"], ["pipelines-title", "Pipelines"]]],
  ["sharing", "Sharing", [["publications-title", "Public boards"]]],
] as const;
type Group = (typeof sections)[number][0];
const sectionIds = sections.flatMap(([, , items]) => items.map(([id]) => id));
const groupOf = (id: string): Group => sections.find(([, , items]) => items.some(([part]) => part === id))?.[0] ?? "project";

/**
 * A project's settings one group at a time (Hick's law, chunking, Von Restorff: each group is one screen with one primary), under
 * links to every part. A link opens its group and goes to the part; the group in view is marked. The other groups stay mounted
 * but hidden, so nothing typed in them is lost and each reads its data once. A part the reader does not get has no link.
 */
function Sections({ parts }: { parts: Record<Group, ReactNode> }) {
  const box = useRef<HTMLDivElement>(null);
  const [shown, setShown] = useState<string[]>([]);
  const [group, setGroup] = useState<Group>("project");
  // Where to go once the group is drawn: the part's heading (a new object for every press, so pressing the same link again goes there again).
  const [target, setTarget] = useState<{ id: string }>();
  useLayoutEffect(() => {
    const element = box.current;
    if (!element) return undefined;
    const look = () => {
      const found = sectionIds.filter((id) => element.querySelector(`#${id}`));
      setShown((now) => now.join() === found.join() ? now : found);
    };
    // Parts come and go with their data, anywhere in the groups.
    const watch = new MutationObserver(look);
    watch.observe(element, { childList: true, subtree: true });
    look();
    return () => { watch.disconnect(); };
  }, []);
  useLayoutEffect(() => {
    if (!target) return;
    focusOn(target.id);
    document.getElementById(target.id)?.scrollIntoView({ block: "start" });
  }, [target]);
  return <>
    <nav className="section-nav project-parts" aria-label="Project settings">{sections.map(([id, label, items]) => {
      const here = items.filter(([part]) => shown.includes(part));
      return here.length > 0 && <span key={id} className="section-nav-group" role="group" aria-label={label} data-current={id === group || undefined}>
        <span className="section-nav-label" aria-hidden="true">{label}</span>
        {here.map(([part, name]) => <a key={part} href={`#${part}`} aria-current={id === group ? "true" : undefined}
          onClick={(event) => { event.preventDefault(); setGroup(groupOf(part)); setTarget({ id: part }); }}>{name}</a>)}
      </span>;
    })}</nav>
    <div ref={box}>{sections.map(([id, label]) => <div key={id} className="project-part" role="group" aria-label={label} hidden={id !== group}>{parts[id]}</div>)}</div>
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
    {/* Typed in any case or with spaces, a key and a slug are made strict when the field is left (Postel's law): "atl 2" → "ATL2", "My Team" → "my-team". */}
    <label className="field"><span>Key</span><input name="key" required pattern="[A-Za-z][A-Za-z0-9]{1,9}" maxLength={12} aria-describedby="project-slug-rule" autoCapitalize="characters" spellCheck={false} {...key}
      onBlur={(event) => { const tidy = event.target.value.replace(/[^A-Za-z0-9]/gu, "").toUpperCase(); if (tidy !== event.target.value) key.onChange({ target: { value: tidy } }); }} /></label>
    </div>
    <div className="row">
    <label className="field"><span>Slug</span><input name="slug" required pattern={slugPattern} maxLength={63} aria-describedby="project-slug-rule" spellCheck={false} {...slug}
      onBlur={(event) => { const tidy = slugify(event.target.value); if (tidy && tidy !== event.target.value) slug.onChange({ target: { value: tidy } }); }} /></label>
    <VisibilityField />
    </div>
    <p id="project-slug-rule" className="hint">The key takes 2 to 10 letters or digits, starting with a letter; the slug uses {slugRule}. Both must be unique in the workspace.</p>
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
