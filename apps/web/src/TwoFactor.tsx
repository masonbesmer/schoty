import type { components } from "@schoty/sdk";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { api, check, data, message, versionTag } from "./api.ts";
import { Alert } from "./forms.tsx";
import { useAdminAction } from "./admin/common.tsx";
import { useWorkspace } from "./admin/Publications.tsx";
import { useKey, useScope } from "./issues.ts";
import { navigate } from "./route.ts";
import { ask } from "./confirm.tsx";

type Workspace = components["schemas"]["Workspace"];

/** Workspace settings › Security (ADR 0057): owners require two-step verification, with recent authentication. */
export function TwoFactorPolicy() {
  const { workspace, role, user } = useScope();
  const key = useKey();
  const client = useQueryClient();
  const workspaceQuery = useWorkspace();
  const action = useAdminAction();
  const [saved, setSaved] = useState(false);
  const current = workspaceQuery.data;
  if (!current) return workspaceQuery.error ? <Alert>{message(workspaceQuery.error)}</Alert> : null;
  const required = current.requireTwoFactor === true;
  return <section className="panel" aria-labelledby="security-title">
    {action.dialog}
    <h2 id="security-title">Security</h2>
    <p>Two-step verification is {required ? "required" : "not required"} for members and guests. While it is required, people without an
      authenticator app or a passkey can only set one up, revoke their API tokens or leave the workspace. Service identities and plugins are not affected.</p>
    {role === "owner" ? <form onSubmit={(event) => {
      event.preventDefault();
      setSaved(false);
      action.run(async () => {
        const result = await api.PATCH("/workspaces/{workspace}", {
          params: { path: { workspace }, header: { "If-Match": versionTag(current.version) } },
          body: { name: current.name, requireTwoFactor: !required },
        });
        if (result.error?.code === "two_factor_not_enrolled") {
          throw new Error("Set up an authenticator app or a passkey on your account, and sign in with it, before requiring two-step verification.");
        }
        data(result);
        await Promise.all([client.invalidateQueries({ queryKey: key("workspace") }), client.invalidateQueries({ queryKey: ["schoty", user, "workspaces"] })]);
        setSaved(true);
      });
    }}>
      <fieldset disabled={action.busy}>
        <Alert>{action.error}</Alert>
        {saved && <p role="status">Saved.</p>}
        <button type="submit" className={required ? "secondary danger" : undefined}>{required ? "Stop requiring two-step verification" : "Require two-step verification"}</button>
      </fieldset>
    </form> : <p className="muted">Only workspace owners change this setting.</p>}
  </section>;
}

/**
 * Shown instead of the workspace while the workspace requires two-step verification and the
 * person has neither TOTP nor a passkey, or signed in without one (ADR 0066). Only the routes ADR 0057 leaves open are used here.
 */
export function TwoFactorRequired({ user, workspace, recheck }: { user: string; workspace: Workspace; recheck: () => Promise<{ data?: Workspace[] | undefined }> }) {
  const [stillRefused, setStillRefused] = useState(false);
  const client = useQueryClient();
  const action = useAdminAction();
  const tokens = useQuery({
    queryKey: ["schoty", user, workspace.id, "my-tokens"],
    queryFn: async ({ signal }) => data(await api.GET("/workspaces/{workspace}/me/api-tokens", { params: { path: { workspace: workspace.id } }, signal })).items,
  });
  const live = (tokens.data ?? []).filter((token) => !token.revokedAt);
  return <article className="workspace-main" id="main-content">
    {action.dialog}
    <h1>{workspace.name}</h1>
    <section className="panel" aria-labelledby="two-factor-title">
      <h2 id="two-factor-title">Two-step verification required</h2>
      <p>{workspace.name} requires two-step verification. Set up an authenticator app or a passkey on your account, then come back to continue.
        If you already have one, sign out and sign in again with your passkey, or with your password and authenticator code.</p>
      <div className="actions">
        <a className="button" href={`/account?${new URLSearchParams({ next: `/?workspace=${workspace.id}` }).toString()}`}>Set up two-step verification</a>
        <button type="button" className="secondary" disabled={action.busy} onClick={() => {
          setStillRefused(false);
          action.run(async () => {
            const next = (await recheck()).data?.find((item) => item.id === workspace.id);
            // When enrolled, the workspace replaces this screen; otherwise say so.
            setStillRefused(next?.requireTwoFactor === true && next.callerCompliant === false);
          });
        }}>I’ve set it up</button>
      </div>
      {stillRefused && <p role="status" className="notice">Your account still has no authenticator app or passkey, or you signed in without it. Set one up, or sign in again with it, then try again.</p>}
    </section>
    <section className="panel" aria-labelledby="refused-tokens-title">
      <h2 id="refused-tokens-title">Your API tokens here</h2>
      {tokens.error && <Alert>{message(tokens.error)}</Alert>}
      {tokens.data && (live.length === 0 ? <p className="muted">You have no active API tokens in this workspace.</p> :
        <ul className="records">{live.map((token) => <li key={token.id} className="trash-row">
          <span><strong>{token.name}</strong> <code>{token.prefix}…</code></span>
          <button className="quiet danger" disabled={action.busy} onClick={() => {
            action.run(async () => {
              check(await api.DELETE("/workspaces/{workspace}/me/api-tokens/{token}", { params: { path: { workspace: workspace.id, token: token.id } } }));
              await tokens.refetch();
            });
          }}>Revoke<span className="visually-hidden"> {token.name}</span></button>
        </li>)}</ul>)}
    </section>
    <section className="panel" aria-labelledby="leave-title">
      <h2 id="leave-title">Leave {workspace.name}</h2>
      <p>You lose access to its projects and issues until someone invites you again.</p>
      <button className="secondary danger" disabled={action.busy} onClick={() => {
        ask({ title: `Leave ${workspace.name}?`, action: "Leave" }, () => {
          action.run(async () => {
            const fresh = data(await api.GET("/workspaces/{workspace}", { params: { path: { workspace: workspace.id } } }));
            check(await api.DELETE("/workspaces/{workspace}/members/{user}", { params: { path: { workspace: workspace.id, user }, header: { "If-Match": versionTag(fresh.version) } } }));
            client.removeQueries({ queryKey: ["schoty", user, workspace.id] });
            await recheck();
            navigate({});
          });
        });
      }}>Leave workspace</button>
    </section>
    <Alert>{action.error}</Alert>
  </article>;
}
