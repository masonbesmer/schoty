import type { components } from "@schoty/sdk";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { api, check, data, message, pages, versionTag } from "../api.ts";
import { Alert, CopyButton, val } from "../forms.tsx";
import { isWorkspaceAdmin, useKey, useScope } from "../issues.ts";
import { Forbidden, invitedRoles, workspaceRoles, roleLabel, useAdminAction, withArticle } from "./common.tsx";
import { ask } from "../confirm.tsx";
import { formatDate } from "../time.ts";
import { inviteLink } from "../Auth.tsx";
import { TableScroll } from "../Table.tsx";

const rank: Record<string, number> = { owner: 3, admin: 2, member: 1, guest: 0 };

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

  // Admins manage members and guests only; owners and admins are the owners' (ADR 0010, A03-8).
  const owner = role === "owner";
  const manageable = (member: Member) => owner || (member.role !== "owner" && member.role !== "admin");
  const offered = owner ? workspaceRoles : workspaceRoles.filter((item) => item === "member" || item === "guest");

  function changeRole(member: Member, next: string) {
    const apply = () => {
      action.run(async () => {
        if (!tag) return;
        data(await api.PATCH("/workspaces/{workspace}/members/{user}", {
          params: { path: { workspace, user: member.userId }, header: { "If-Match": tag } }, body: { role: next as Member["role"] },
        }));
        await refresh();
      });
    };
    // A demotion takes access away, and a move to guest drops manager and contributor grants (ADR 0010): ask first (A03-10).
    if ((rank[next] ?? 0) >= (rank[member.role] ?? 0)) { apply(); return; }
    ask({
      title: `Make ${member.displayName} ${roleLabel[next] ?? next}?`,
      detail: next === "guest"
        ? "Guests see only projects they are granted. Their manager and contributor project grants are removed; viewer and guest commenter grants stay."
        : `They lose what ${withArticle(member.role)} can do in this workspace.`,
      action: `Make ${roleLabel[next] ?? next}`,
    }, apply);
  }

  return <>
    {action.dialog}
    <section className="panel" aria-labelledby="members-title">
      <h2 id="members-title">Members</h2>
      <Alert>{action.error}</Alert>
      {members.error && <Alert>{message(members.error)}</Alert>}
      <TableScroll label="People and roles" actions cards><table className="issues">
        <thead><tr><th scope="col">Name</th><th scope="col">Email</th><th scope="col">Role</th><th scope="col"><span className="visually-hidden">Actions</span></th></tr></thead>
        <tbody>{(members.data ?? []).map((member) => <tr key={member.userId}>
          <td>{member.displayName}{member.kind === "service" && <span className="muted"> (service identity)</span>}{!member.active && <span className="muted"> (inactive)</span>}</td>
          <td>{member.email}</td>
          <td><select aria-label={`Role for ${member.displayName}`} value={member.role} disabled={action.busy || member.userId === user || member.kind === "service" || !manageable(member)}
            title={manageable(member) ? undefined : "Only owners change owners and admins."}
            onChange={(event) => { changeRole(member, event.target.value); }}>
            {(manageable(member) ? offered : workspaceRoles).map((item) => <option key={item} value={item}>{roleLabel[item]}</option>)}
          </select></td>
          <td>{member.userId !== user && member.kind !== "service" && manageable(member) && <button className="quiet danger" disabled={action.busy} onClick={() => {
            if (!tag) return;
            ask({ title: `Remove ${member.displayName} from the workspace?`, action: "Remove" }, () => {
              action.run(async () => {
                check(await api.DELETE("/workspaces/{workspace}/members/{user}", { params: { path: { workspace, user: member.userId }, header: { "If-Match": tag } } }));
                await refresh();
              });
            });
          }}>Remove<span className="visually-hidden"> {member.displayName}</span></button>}</td>
        </tr>)}</tbody>
      </table></TableScroll>
      {!owner && <p className="muted">Only owners change or remove owners and admins, and invite or appoint admins.</p>}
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
          {invitedRoles.filter((item) => owner || item !== "admin").map((item) => <option key={item} value={item}>{roleLabel[item]}</option>)}
        </select></label>
        <button type="submit" disabled={action.busy}>Invite</button>
      </form>
      {/* The link names the workspace; the token goes separately, never in a URL (A03-2). */}
      {token && <div className="notice" role="status">
        <p>Send {token.email} this link and the one-time invitation token below, privately. The token won’t be shown again.</p>
        <code className="command">{inviteLink(workspace)}</code>
        <div className="actions"><CopyButton text={inviteLink(workspace)}>Copy link</CopyButton></div>
        <code className="one-time">{token.token}</code>
        <div className="actions">
          <CopyButton text={token.token}>Copy token</CopyButton>
          <CopyButton text={`Join the workspace at ${inviteLink(workspace)}\nInvitation token: ${token.token}`}>Copy link and token</CopyButton>
          <button className="secondary" onClick={() => { setToken(undefined); }}>Done</button>
        </div>
      </div>}
      <p className="muted">Workspace ID <code>{workspace}</code> <CopyButton text={workspace} quiet>Copy ID</CopyButton></p>
      <ul className="records">{(invites.data ?? []).map((invite) => <li key={invite.id} className="trash-row">
        <span>{invite.email} · {roleLabel[invite.role]} · expires <time dateTime={invite.expiresAt}>{formatDate(invite.expiresAt, { dateStyle: "medium" })}</time></span>
        <button className="quiet danger" disabled={action.busy} onClick={() => {
          // The token is shown only once, so a revoke cannot be undone; ask as instance invitations do (A03-5).
          ask({ title: `Revoke the invitation for ${invite.email}?`, detail: "Its token stops working at once.", action: "Revoke" }, () => {
            action.run(async () => {
              check(await api.DELETE("/workspaces/{workspace}/invites/{invite}", { params: { path: { workspace, invite: invite.id } } }));
              await refresh();
            });
          });
        }}>Revoke<span className="visually-hidden"> the invitation for {invite.email}</span></button>
      </li>)}</ul>
      {invites.data?.length === 0 && <p className="muted">No open invitations.</p>}
    </section>
  </>;
}
