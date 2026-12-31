import type { components } from "@schoty/sdk";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { api, check, data, versionTag } from "./api.ts";
import { Alert, Form, FormError } from "./forms.tsx";
import { useAdminAction } from "./admin/common.tsx";
import { useWorkspace } from "./admin/Publications.tsx";
import { useKey, useScope } from "./issues.ts";
import { navigate } from "./route.ts";
import { LoadFailed } from "./LoadFailed.tsx";
import { askToLeave } from "./Workspaces.tsx";
import { carryNext } from "./carried.ts";
import { ask } from "./confirm.tsx";
import { announce } from "./announce.tsx";
import { Notice } from "./ux/Notice.tsx";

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
  // The form above it on this page says when the workspace could not be read, and asks again.
  if (!current) return null;
  const required = current.requireTwoFactor === true;
  return <section className="panel" aria-labelledby="security-title">
    {action.dialog}
    <h2 id="security-title">Security</h2>
    {/* The current value first, with a shape as well as words (working memory, Von Restorff effect), then what it does. */}
    <p className="state-line"><span className={required ? "chip-note" : "chip-off"}>{required ? "Required" : "Not required"}</span> Two-step verification is {required ? "required" : "not required"}.</p>
    <p className="hint">When it is, it applies to everyone in the workspace, owners included: anyone without an authenticator app or a passkey can only set one up,
      revoke their API tokens or leave the workspace. Service identities and plugins are not affected.</p>
    {role === "owner" ? <Form action={action} submit={() => {
      setSaved(false);
      const change = (requireTwoFactor: boolean, version: number) => {
        action.run(async () => {
          const result = await api.PATCH("/workspaces/{workspace}", {
            params: { path: { workspace }, header: { "If-Match": versionTag(version) } },
            body: { name: current.name, requireTwoFactor },
          });
          if (result.error?.code === "two_factor_not_enrolled") {
            throw new Error("Set up an authenticator app or a passkey on your account, and sign in with it, before requiring two-step verification.");
          }
          const next = data(result);
          await Promise.all([client.invalidateQueries({ queryKey: key("workspace") }), client.invalidateQueries({ queryKey: ["schoty", user, "workspaces"] })]);
          setSaved(true);
          // Stopping it lowers everyone's protection at once: said plainly, and undone in one press (cognitive bias, Tesler's law).
          if (!requireTwoFactor) announce(`Two-step verification is no longer required in ${current.name}. Members can now work without a second factor.`, { undo: () => { change(true, next.version); } });
        });
      };
      change(!required, current.version);
    }}>
      <FormError />
      {/* After the button, on its line: above it, it moved the button just pressed (R08b-9). */}
      <div className="actions">
        <button type="submit" className={required ? "secondary danger" : "secondary"}>{required ? "Stop requiring two-step verification" : "Require two-step verification"}</button>
        {saved && <span role="status" className="muted">Saved.</span>}
      </div>
    </Form> : <p className="muted">Only workspace owners change this setting.</p>}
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
  return <main className="workspace-main" id="main-content">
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
      {stillRefused && <Notice tone="warn">Your account still has no authenticator app or passkey, or you signed in without it. Set one up, or sign in again with it, then try again.</Notice>}
    </section>
    <section className="panel" aria-labelledby="refused-tokens-title">
      <h2 id="refused-tokens-title">Your API tokens here</h2>
      {tokens.error && !tokens.data && <LoadFailed inline what="Your API tokens" error={tokens.error} onRetry={() => tokens.refetch()} busy={tokens.isFetching} />}
      {tokens.data && (live.length === 0 ? <p className="muted">You have no active API tokens in this workspace.</p> :
        <ul className="records">{live.map((token) => <li key={token.id} className="trash-row">
          <span><strong>{token.name}</strong> <code>{token.prefix}…</code></span>
          <button className="quiet danger" disabled={action.busy} onClick={() => {
            // A revoked token cannot come back: the question names it and what stops (cognitive bias).
            ask({ title: `Revoke the token ${token.name}?`, detail: "Anything using it stops working.", action: "Revoke" }, () => {
              action.run(async () => {
                check(await api.DELETE("/workspaces/{workspace}/me/api-tokens/{token}", { params: { path: { workspace: workspace.id, token: token.id } } }));
                await tokens.refetch();
              });
            });
          }}>Revoke<span className="visually-hidden"> {token.name}</span></button>
        </li>)}</ul>)}
    </section>
    <section className="panel" aria-labelledby="leave-title">
      <h2 id="leave-title">Leave {workspace.name}</h2>
      <p>You lose access to its projects and issues until someone invites you again.</p>
      <button className="secondary danger" disabled={action.busy} onClick={() => {
        askToLeave(workspace, user, action.run, async () => {
          client.removeQueries({ queryKey: ["schoty", user, workspace.id] });
          // This page has no toast of its own: the page it gives way to says so (peak-end rule).
          carryNext("workspace-left", workspace.name);
          await recheck();
          navigate({});
        });
      }}>Leave workspace</button>
    </section>
    <Alert>{action.error}</Alert>
  </main>;
}
