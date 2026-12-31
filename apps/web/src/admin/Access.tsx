import type { components } from "@schoty/sdk";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { api, check, data, pages, versionTag } from "../api.ts";
import { focusAfter, focusSoon } from "../focus.ts";
import { Alert, Form, FormError, val } from "../forms.tsx";
import { isWorkspaceAdmin, useKey, useScope } from "../issues.ts";
import { Forbidden, invitedRoles, workspaceRoles, roleLabel, TokenNotice, useAdminAction, withArticle, workspaceRoleFacts, workspaceRoleOptions } from "./common.tsx";
import { Button } from "../ux/Button.tsx";
import { CompareChoice } from "../ux/Compare.tsx";
import { MoreMenu } from "../ux/Menu.tsx";
import { SearchSelect } from "../ux/SearchSelect.tsx";
import { SkeletonTable } from "../ux/Skeleton.tsx";
import { fill } from "../ux/remember.ts";

/** Rows over which a table gets a filter field (choice overload, Miller's law). */
const FILTER_FROM = 7;
import { ask } from "../confirm.tsx";
import { announce } from "../announce.tsx";
import { counted } from "../naming.ts";
import { formatDateTime } from "../time.ts";
import { inviteLink } from "../Auth.tsx";
import { LoadFailed } from "../LoadFailed.tsx";
import { TableScroll } from "../Table.tsx";
import { useFirstLoad } from "./firstLoad.ts";
import { askToLeave } from "../Workspaces.tsx";
import { carryTo } from "../carried.ts";
import { FormActions } from "../Dialog.tsx";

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

type Invite = components["schemas"]["WorkspaceInvite"];
/** The roles a role may send invitations for (ADR 0010); a demotion revokes the open ones beyond it (ADR 0180). */
const mayInvite = (role: string | undefined) => role === "owner" ? ["admin", "member", "guest"] : role === "admin" ? ["member", "guest"] : [];

export function Members() {
  const { workspace, role, user } = useScope();
  const workspaceQuery = useWorkspace();
  const members = useMembers(isWorkspaceAdmin(role));
  const refresh = useAdminRefresh();
  const action = useAdminAction();
  const [token, setToken] = useState<{ email: string; token: string }>();
  const [filter, setFilter] = useState("");
  // The everyday role is the default and the recommended one (cognitive bias: default bias).
  const [inviteRole, setInviteRole] = useState<string>("member");
  const invites = useQuery({
    queryKey: useKey()("admin", "invites"),
    enabled: isWorkspaceAdmin(role),
    queryFn: async ({ signal }) => pages(async (cursor) => data(await api.GET("/workspaces/{workspace}/invites", {
      params: { path: { workspace }, query: cursor ? { cursor } : {} }, signal,
    }))),
  });
  // Both lists stand at once: a part that comes later would push the one under it down (ADR 0185).
  const waits = useFirstLoad(members, invites);
  if (!isWorkspaceAdmin(role)) return <Forbidden />;
  const tag = workspaceQuery.data ? versionTag(workspaceQuery.data.version) : undefined;

  // Admins manage members and guests only; owners and admins are the owners' (ADR 0010, A03-8).
  const owner = role === "owner";
  const manageable = (member: Member) => owner || (member.role !== "owner" && member.role !== "admin");
  const offered = owner ? workspaceRoles : workspaceRoles.filter((item) => item === "member" || item === "guest");
  /** What happens to the open invitations somebody sent when they become `next`, or leave (P20-008). */
  const revoked = (member: Member, next?: string) => {
    const count = (invites.data ?? []).filter((invite) => invite.createdBy === member.userId && !mayInvite(next).includes(invite.role)).length;
    return count === 0 ? "" : ` ${counted(count, "open invitation")} they sent will be revoked.`;
  };

  function changeRole(member: Member, next: string) {
    const own = member.userId === user;
    const set = (role: string, version: string | undefined, after?: () => void) => {
      action.run(async () => {
        if (!version) return;
        const result = await api.PATCH("/workspaces/{workspace}/members/{user}", {
          params: { path: { workspace, user: member.userId }, header: { "If-Match": version } }, body: { role: role as Member["role"] },
        });
        if (own && result.error?.code === "last_owner") throw new Error("You are the only active owner. Make somebody else an owner first.");
        data(result);
        // The caller's own role decides what the whole workspace offers.
        if (own) location.reload(); else { await refresh(); after?.(); }
      });
    };
    const apply = () => { set(next, tag); };
    if ((rank[next] ?? 0) >= (rank[member.role] ?? 0)) { apply(); return; }
    // Demoting somebody else loses nothing that cannot be given back when it keeps their project grants and the invitations
    // they sent: it happens at once and the toast offers Undo, which sets the role back (Tesler's law). The workspace's
    // version moves with the change, so the undo reads it again rather than send a stale one.
    if (!own && next !== "guest" && revoked(member, next) === "") {
      const readVersion = async () => versionTag(data(await api.GET("/workspaces/{workspace}", { params: { path: { workspace } } })).version);
      set(next, tag, () => {
        announce(`${member.displayName} is now ${withArticle(next)}. They can no longer do what ${withArticle(member.role)} can.`, {
          undo: () => { void readVersion().then((version) => { set(member.role, version, () => { announce(`${member.displayName} is ${withArticle(member.role)} again.`); }); }); },
        });
      });
      return;
    }
    // A move to guest drops manager and contributor grants, and a demotion revokes invitations beyond the new role (ADR 0010,
    // ADR 0180): neither comes back with the role, so that asks first (A03-10).
    if (own) {
      ask({ title: `Step down to ${roleLabel[next] ?? next}?`, action: "Step down",
        detail: `You lose what ${withArticle(member.role)} can do in this workspace, and only another owner can give it back.${revoked(member, next).replace("they sent", "you sent")}` }, apply);
      return;
    }
    ask({
      title: `Make ${member.displayName} ${roleLabel[next] ?? next}?`,
      detail: (next === "guest"
        ? "Guests see only projects they are granted. Their manager and contributor project grants are removed; viewer and guest commenter grants stay."
        : `They lose what ${withArticle(member.role)} can do in this workspace.`) + revoked(member, next),
      action: `Make ${roleLabel[next] ?? next}`,
    }, apply);
  }

  // As of the list just read, not of each render.
  const isExpired = (invite: Invite) => Date.parse(invite.expiresAt) <= invites.dataUpdatedAt;
  const renew = (invite: Invite) => {
    const run = () => {
      action.run(async () => {
        const renewed = data(await api.POST("/workspaces/{workspace}/invites/{invite}/renew", { params: { path: { workspace, invite: invite.id } } }));
        // Only an API token's caller gets none (ADR 0201).
        if (renewed.token) setToken({ email: renewed.invite.email, token: renewed.token });
        await refresh();
      });
    };
    if (isExpired(invite)) { run(); return; }
    ask({ title: `Make a new token for ${invite.email}?`, detail: "The token you sent before stops working at once. The new one works for seven days.", action: "Make new token" }, run);
  };

  const wanted = filter.trim().toLowerCase();
  const shownMembers = (members.data ?? []).filter((member) => !wanted || `${member.displayName} ${member.kind === "service" ? "" : member.email} ${roleLabel[member.role] ?? ""}`.toLowerCase().includes(wanted));
  return <>
    {action.dialog}
    <section className="panel" aria-labelledby="members-title">
      {/* The form stands under a table that can be screens long: a way to it from the top, as a link, since it only goes there (R07b-2). */}
      <div className="section-head"><h2 id="members-title" tabIndex={-1}>Members</h2>
        {!waits && <a className="button secondary" href="#invite-email" onClick={(event) => {
          event.preventDefault();
          const field = document.getElementById("invite-email");
          field?.focus({ preventScroll: true });
          field?.scrollIntoView({ block: "center" });
        }}>Invite people</a>}</div>
      <Alert>{action.error}</Alert>
      {(waits || members.isPending) && <SkeletonTable label="Loading members…" columns={4} rows={4} />}
      {!waits && members.error && <LoadFailed what="The members" error={members.error} busy={members.isFetching} onRetry={() => members.refetch()} />}
      {/* Choice overload: a long list can be narrowed by typing a name, an address or a role. */}
      {!waits && members.data && members.data.length > FILTER_FROM && <div className="table-filter" role="search" aria-label="Members">
        <label className="field"><span>Filter members</span><input {...fill.search()} placeholder="Name, address or role" value={filter} onChange={(event) => { setFilter(event.target.value); }} /></label>
        <p className="muted" aria-live="polite">{wanted ? `${String(shownMembers.length)} of ${String(members.data.length)}` : counted(members.data.length, "member")}</p>
      </div>}
      {!waits && members.data && wanted && shownMembers.length === 0 && <p className="muted">Nobody matches “{filter.trim()}”. <button type="button" className="link" onClick={() => { setFilter(""); }}>Show everyone</button></p>}
      {!waits && members.data && shownMembers.length > 0 && <><TableScroll label="People and roles" actions cards><table className="issues members">
        <thead><tr><th scope="col">Name</th><th scope="col">Email</th><th scope="col">Role</th><th scope="col"><span className="visually-hidden">Actions</span></th></tr></thead>
        <tbody>{shownMembers.map((member) => {
          const own = member.userId === user;
          const fixed = member.kind === "service" || !manageable(member);
          return <tr key={member.userId}>
            <td>{member.displayName}{own && <span className="muted"> (you)</span>}{member.kind === "service" && <span className="muted"> (service identity)</span>}{!member.active && <span className="muted"> (inactive)</span>}</td>
            {/* A service identity has no address: the stored one is made up (R08-10). */}
            <td>{member.kind !== "service" && member.email}</td>
            {/* A role that cannot be changed here is text, not a select that looks as if it could (P20-021). */}
            {/* Picked with Enter or a click, never on each arrow key: a native select there changed the role once per key (BUG-10). */}
            <td>{fixed ? roleLabel[member.role] : <SearchSelect aria-label={`Role for ${member.displayName}`} value={member.role} disabled={action.busy}
              onChange={(next) => { if (next !== member.role) changeRole(member, next); }}
              options={offered.map((item) => ({ value: item, label: roleLabel[item] ?? item }))} />}</td>
            <td>{own ? <button className="quiet danger" disabled={action.busy} onClick={() => {
              askToLeave({ id: workspace, name: workspaceQuery.data?.name ?? "this workspace" }, user, action.run, () => { location.assign(carryTo("/", "workspace-left", workspaceQuery.data?.name ?? "")); });
            }}>Leave workspace</button> : !fixed && <button className="quiet danger" disabled={action.busy} onClick={() => {
              if (!tag) return;
              ask({ title: `Remove ${member.displayName} from the workspace?`, detail: `They lose access at once, and their project grants are removed.${revoked(member)}`, action: "Remove" }, () => {
                action.run(async () => {
                  check(await api.DELETE("/workspaces/{workspace}/members/{user}", { params: { path: { workspace, user: member.userId }, header: { "If-Match": tag } } }));
                  await refresh();
                });
              });
            }}>Remove<span className="visually-hidden"> {member.displayName}</span></button>}</td>
          </tr>;
        })}</tbody>
      </table></TableScroll>
      {!owner && <p className="muted">Only owners change or remove owners and admins, and invite or appoint admins.</p>}</>}
    </section>
    {!waits && <section className="panel" aria-labelledby="invites-title">
      <h2 id="invites-title">Invitations</h2>
      {/* Inviting needs nothing of the list under it, so a list that fails to load does not take it away. */}
      {/* Who, then which role, with the roles side by side so their differences are seen, not remembered (choice overload). */}
      <Form className="invite-form" action={action} fieldset={false} submit={(fields, form) => {
        action.run(async () => {
          const created = data(await api.POST("/workspaces/{workspace}/invites", {
            params: { path: { workspace } }, body: { email: val(fields, "email").trim(), role: (val(fields, "role") || "member") as (typeof invitedRoles)[number] },
          }));
          if (created.token) setToken({ email: created.invite.email, token: created.token });
          form.reset();
          setInviteRole("member");
          await refresh();
        });
      }}>
        <label className="field"><span>Email</span><input id="invite-email" name="email" {...fill.email()} required maxLength={320} /></label>
        <CompareChoice legend="Role" name="role" value={inviteRole} onChange={setInviteRole} recommended="member" facts={workspaceRoleFacts}
          options={workspaceRoleOptions(invitedRoles.filter((item) => owner || item !== "admin"))}
          hint={owner ? undefined : "Only owners invite admins."} />
        <FormError />
        <FormActions><Button type="submit" busy={action.busy} busyLabel="Inviting…">Invite</Button></FormActions>
      </Form>
      {/* The link names the workspace; the token goes separately, never in a URL (A03-2). */}
      {token && <TokenNotice key={token.token} link={inviteLink(workspace)} token={token.token}
        both={`Join the workspace at ${inviteLink(workspace)}\nInvitation token: ${token.token}`} onDone={() => { setToken(undefined); focusSoon("invite-email"); }}>
        Send {token.email} this link and the one-time invitation token below, privately. The token won’t be shown again.</TokenNotice>}
      <h3 id="open-invites-title" tabIndex={-1}>Open invitations</h3>
      {invites.error && <LoadFailed inline what="The open invitations" error={invites.error} busy={invites.isFetching} onRetry={() => invites.refetch()} />}
      {invites.isPending && <SkeletonTable label="Loading invitations…" columns={5} rows={2} />}
      {invites.data && <>
      {invites.data.length === 0 && <p className="muted">No open invitations. Invite someone with the form above; their invitation waits here until it is accepted.</p>}
      {invites.data.length > 0 && <TableScroll label="Invitations nobody accepted yet" actions cards><table className="issues">
        <thead><tr><th scope="col">Email</th><th scope="col">Role</th><th scope="col">Sent</th><th scope="col">Expires</th><th scope="col"><span className="visually-hidden">Actions</span></th></tr></thead>
        <tbody>{invites.data.map((invite) => {
          const expired = isExpired(invite);
          const may = mayInvite(role).includes(invite.role);
          return <tr key={invite.id}>
            <td>{invite.email}</td>
            <td>{roleLabel[invite.role]}</td>
            <td><span><time dateTime={invite.createdAt}>{formatDateTime(invite.createdAt)}</time> by {invite.createdBy === user ? "you" : invite.createdByName}</span></td>
            <td><span>{expired && <><span className="chip-off">Expired</span> </>}<time dateTime={invite.expiresAt}>{formatDateTime(invite.expiresAt)}</time></span></td>
            <td>{may && <div className="row-actions">
              <button className="secondary" disabled={action.busy} onClick={() => { renew(invite); }}>New token<span className="visually-hidden"> for {invite.email}</span></button>
              {/* One action in view, Revoke behind "…" (Hick's law, serial position). */}
              <MoreMenu label={`More actions for the invitation for ${invite.email}`} items={[{ label: "Revoke…", danger: true, disabled: action.busy, run: () => {
                // The token is shown only once, so a revoke cannot be undone; ask as instance invitations do (A03-5).
                ask({ title: `Revoke the invitation for ${invite.email}?`, detail: "Its token stops working at once.", action: "Revoke" }, () => {
                  action.run(async () => {
                    check(await api.DELETE("/workspaces/{workspace}/invites/{invite}", { params: { path: { workspace, invite: invite.id } } }));
                    await refresh();
                    focusAfter("open-invites-title");
                  });
                });
              } }]} />
            </div>}</td>
          </tr>;
        })}</tbody>
      </table></TableScroll>}</>}
    </section>}
  </>;
}
