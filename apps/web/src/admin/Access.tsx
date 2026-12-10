import type { components } from "@schoty/sdk";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { api, check, data, message, pages, versionTag } from "../api.ts";
import { Alert, val } from "../forms.tsx";
import { isWorkspaceAdmin, useKey, useScope } from "../issues.ts";
import { navigate, useRoute } from "../route.ts";
import { Forbidden, invitedRoles, workspaceRoles, roleLabel, slugify, teamRoles, useAdminAction } from "./common.tsx";
import { ask } from "../confirm.tsx";

type Member = components["schemas"]["WorkspaceMember"];

export function useWorkspace() {
  const { workspace } = useScope();
  const key = useKey();
  return useQuery({
    queryKey: key("admin", "workspace"),
    queryFn: async ({ signal }) => data(await api.GET("/workspaces/{workspace}", { params: { path: { workspace } }, signal })),
  });
}

export function useMembers(enabled: boolean) {
  const { workspace } = useScope();
  const key = useKey();
  return useQuery({
    queryKey: key("admin", "members"),
    enabled,
    queryFn: async ({ signal }) => pages(async (cursor) => data(await api.GET("/workspaces/{workspace}/members", {
      params: { path: { workspace }, query: cursor ? { cursor } : {} }, signal,
    }))),
  });
}

export function useTeams() {
  const { workspace } = useScope();
  const key = useKey();
  return useQuery({
    queryKey: key("admin", "teams"),
    queryFn: async ({ signal }) => pages(async (cursor) => data(await api.GET("/workspaces/{workspace}/teams", {
      params: { path: { workspace }, query: cursor ? { cursor } : {} }, signal,
    }))),
  });
}

function useAdminRefresh() {
  const client = useQueryClient();
  const key = useKey();
  return () => client.invalidateQueries({ queryKey: key("admin") });
}

export function Members() {
  const { workspace, role, user } = useScope();
  const workspaceQuery = useWorkspace();
  const members = useMembers(isWorkspaceAdmin(role));
  const refresh = useAdminRefresh();
  const action = useAdminAction();
  const [token, setToken] = useState<{ email: string; token: string }>();
  const invites = useQuery({
    queryKey: useKey()("admin", "invites"),
    enabled: isWorkspaceAdmin(role),
    queryFn: async ({ signal }) => pages(async (cursor) => data(await api.GET("/workspaces/{workspace}/invites", {
      params: { path: { workspace }, query: cursor ? { cursor } : {} }, signal,
    }))),
  });
  if (!isWorkspaceAdmin(role)) return <Forbidden />;
  const tag = workspaceQuery.data ? versionTag(workspaceQuery.data.version) : undefined;

  function changeRole(member: Member, next: string) {
    action.run(async () => {
      if (!tag) return;
      data(await api.PATCH("/workspaces/{workspace}/members/{user}", {
        params: { path: { workspace, user: member.userId }, header: { "If-Match": tag } }, body: { role: next as Member["role"] },
      }));
      await refresh();
    });
  }

  return <>
    {action.dialog}
    <section className="panel" aria-labelledby="members-title">
      <h2 id="members-title">Members</h2>
      <Alert>{action.error}</Alert>
      {members.error && <Alert>{message(members.error)}</Alert>}
      <table className="issues">
        <thead><tr><th scope="col">Name</th><th scope="col">Email</th><th scope="col">Role</th><th scope="col"><span className="visually-hidden">Actions</span></th></tr></thead>
        <tbody>{(members.data ?? []).map((member) => <tr key={member.userId}>
          <td>{member.displayName}{member.kind === "service" && <span className="muted"> (service identity)</span>}{!member.active && <span className="muted"> (inactive)</span>}</td>
          <td>{member.email}</td>
          <td><select aria-label={`Role for ${member.displayName}`} value={member.role} disabled={action.busy || member.userId === user || member.kind === "service"}
            onChange={(event) => { changeRole(member, event.target.value); }}>
            {workspaceRoles.map((item) => <option key={item} value={item}>{roleLabel[item]}</option>)}
          </select></td>
          <td>{member.userId !== user && member.kind !== "service" && <button className="quiet danger" disabled={action.busy} onClick={() => {
            if (!tag) return;
            ask({ title: `Remove ${member.displayName} from the workspace?`, action: "Remove" }, () => {
              action.run(async () => {
                check(await api.DELETE("/workspaces/{workspace}/members/{user}", { params: { path: { workspace, user: member.userId }, header: { "If-Match": tag } } }));
                await refresh();
              });
            });
          }}>Remove</button>}</td>
        </tr>)}</tbody>
      </table>
    </section>
    <section className="panel" aria-labelledby="invites-title">
      <h2 id="invites-title">Invitations</h2>
      <form className="inline-form" onSubmit={(event) => {
        event.preventDefault();
        const fields = new FormData(event.currentTarget);
        const form = event.currentTarget;
        action.run(async () => {
          const created = data(await api.POST("/workspaces/{workspace}/invites", {
            params: { path: { workspace } }, body: { email: val(fields, "email").trim(), role: val(fields, "role") as (typeof invitedRoles)[number] },
          }));
          setToken({ email: created.invite.email, token: created.token });
          form.reset();
          await refresh();
        });
      }}>
        <label className="field"><span>Email</span><input name="email" type="email" required maxLength={320} /></label>
        <label className="field"><span>Role</span><select name="role" defaultValue="member">
          {invitedRoles.map((item) => <option key={item} value={item}>{roleLabel[item]}</option>)}
        </select></label>
        <button type="submit" disabled={action.busy}>Invite</button>
      </form>
      {token && <div className="notice" role="status">
        <p>Send this one-time invitation code to {token.email} privately. It won’t be shown again.</p>
        <code className="one-time">{token.token}</code>
        <button className="secondary" onClick={() => { setToken(undefined); }}>Done</button>
      </div>}
      <ul className="records">{(invites.data ?? []).map((invite) => <li key={invite.id} className="trash-row">
        <span>{invite.email} · {roleLabel[invite.role]} · expires <time dateTime={invite.expiresAt}>{new Date(invite.expiresAt).toLocaleDateString()}</time></span>
        <button className="quiet danger" disabled={action.busy} onClick={() => {
          action.run(async () => {
            check(await api.DELETE("/workspaces/{workspace}/invites/{invite}", { params: { path: { workspace, invite: invite.id } } }));
            await refresh();
          });
        }}>Revoke</button>
      </li>)}</ul>
      {invites.data?.length === 0 && <p className="muted">No open invitations.</p>}
    </section>
  </>;
}

function Roster({ team }: { team: components["schemas"]["Team"] }) {
  const { workspace, role } = useScope();
  const key = useKey();
  const refresh = useAdminRefresh();
  const action = useAdminAction();
  const members = useMembers(isWorkspaceAdmin(role));
  const roster = useQuery({
    queryKey: key("admin", "team", team.id),
    queryFn: async ({ signal }) => pages(async (cursor) => data(await api.GET("/workspaces/{workspace}/teams/{team}/members", {
      params: { path: { workspace, team: team.id }, query: cursor ? { cursor } : {} }, signal,
    }))),
  });
  const tag = versionTag(team.version);
  const put = (user: string, next: string) => {
    action.run(async () => {
      data(await api.PUT("/workspaces/{workspace}/teams/{team}/members/{teamUser}", {
        params: { path: { workspace, team: team.id, teamUser: user }, header: { "If-Match": tag } }, body: { role: next as (typeof teamRoles)[number] },
      }));
      await refresh();
    });
  };
  const candidates = (members.data ?? []).filter((member) => member.active && !roster.data?.some((item) => item.userId === member.userId));
  return <section className="panel" aria-labelledby="roster-title">
    {action.dialog}
    <h3 id="roster-title">{team.name} roster</h3>
    <Alert>{action.error}</Alert>
    {roster.error && <Alert>{message(roster.error)}</Alert>}
    <ul className="records">{(roster.data ?? []).map((member) => <li key={member.userId} className="trash-row">
      <span>{member.displayName}</span>
      <span className="actions">
        <select aria-label={`Team role for ${member.displayName}`} value={member.role} disabled={action.busy}
          onChange={(event) => { put(member.userId, event.target.value); }}>
          {teamRoles.map((item) => <option key={item} value={item}>{roleLabel[item]}</option>)}
        </select>
        <button className="quiet danger" disabled={action.busy} onClick={() => {
          action.run(async () => {
            check(await api.DELETE("/workspaces/{workspace}/teams/{team}/members/{teamUser}", {
              params: { path: { workspace, team: team.id, teamUser: member.userId }, header: { "If-Match": tag } },
            }));
            await refresh();
          });
        }}>Remove</button>
      </span>
    </li>)}</ul>
    {isWorkspaceAdmin(role) && candidates.length > 0 && <form className="inline-form" onSubmit={(event) => {
      event.preventDefault();
      const fields = new FormData(event.currentTarget);
      put(val(fields, "user"), val(fields, "role"));
    }}>
      <label className="field"><span>Add member</span><select name="user">
        {candidates.map((member) => <option key={member.userId} value={member.userId}>{member.displayName}</option>)}
      </select></label>
      <label className="field"><span>Team role</span><select name="role" defaultValue="member">
        {teamRoles.map((item) => <option key={item} value={item}>{roleLabel[item]}</option>)}
      </select></label>
      <button type="submit" disabled={action.busy}>Add to team</button>
    </form>}
  </section>;
}

export function Teams() {
  const { workspace, role } = useScope();
  const route = useRoute();
  const teams = useTeams();
  const refresh = useAdminRefresh();
  const action = useAdminAction();
  const selected = teams.data?.find((team) => team.id === route.item);
  return <>
    <section className="panel" aria-labelledby="teams-title">
      <h2 id="teams-title">Teams</h2>
      {teams.error && <Alert>{message(teams.error)}</Alert>}
      <nav className="chips" aria-label="Teams">{(teams.data ?? []).map((team) =>
        <button key={team.id} className="secondary" aria-current={team.id === route.item ? "true" : undefined}
          onClick={() => { navigate({ workspace, settings: "teams", item: team.id }); }}>{team.name}</button>)}</nav>
      {isWorkspaceAdmin(role) && <form className="inline-form" onSubmit={(event) => {
        event.preventDefault();
        const fields = new FormData(event.currentTarget);
        const form = event.currentTarget;
        action.run(async () => {
          const name = val(fields, "name").trim();
          const team = data(await api.POST("/workspaces/{workspace}/teams", { params: { path: { workspace } }, body: { name, slug: slugify(name) } }));
          form.reset();
          await refresh();
          navigate({ workspace, settings: "teams", item: team.id });
        });
      }}>
        <label className="field"><span>New team name</span><input name="name" required maxLength={200} /></label>
        <button type="submit" disabled={action.busy}>Create team</button>
      </form>}
      <Alert>{action.error}</Alert>
    </section>
    {selected && <Roster key={selected.id} team={selected} />}
  </>;
}
