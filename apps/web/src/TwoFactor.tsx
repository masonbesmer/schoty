import type { components } from "@schoty/sdk";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { api, check, data, message, versionTag } from "./api.ts";
import { Alert } from "./forms.tsx";
import { useAdminAction } from "./admin/common.tsx";
import { useOrganization } from "./admin/Publications.tsx";
import { useKey, useScope } from "./issues.ts";
import { navigate } from "./route.ts";
import { ask } from "./confirm.tsx";

type Org = components["schemas"]["Organization"];

/** Organization settings › Security (ADR 0057): owners require two-step verification, with recent authentication. */
export function TwoFactorPolicy() {
  const { org, role, user } = useScope();
  const key = useKey();
  const client = useQueryClient();
  const organization = useOrganization();
  const action = useAdminAction();
  const [saved, setSaved] = useState(false);
  const current = organization.data;
  if (!current) return organization.error ? <Alert>{message(organization.error)}</Alert> : null;
  const required = current.requireTwoFactor === true;
  return <section className="panel" aria-labelledby="security-title">
    {action.dialog}
    <h2 id="security-title">Security</h2>
    <p>Two-step verification is {required ? "required" : "not required"} for members and guests. While it is required, people without an
      authenticator app or a passkey can only set one up, revoke their API tokens or leave the organization. Service identities and plugins are not affected.</p>
    {role === "owner" ? <form onSubmit={(event) => {
      event.preventDefault();
      setSaved(false);
      action.run(async () => {
        const result = await api.PATCH("/orgs/{org}", {
          params: { path: { org }, header: { "If-Match": versionTag(current.version) } },
          body: { name: current.name, requireTwoFactor: !required },
        });
        if (result.error?.code === "two_factor_not_enrolled") {
          throw new Error("Set up an authenticator app or a passkey on your account, and sign in with it, before requiring two-step verification.");
        }
        data(result);
        await Promise.all([client.invalidateQueries({ queryKey: key("organization") }), client.invalidateQueries({ queryKey: ["schoty", user, "orgs"] })]);
        setSaved(true);
      });
    }}>
      <fieldset disabled={action.busy}>
        <Alert>{action.error}</Alert>
        {saved && <p role="status">Saved.</p>}
        <button type="submit" className={required ? "secondary danger" : undefined}>{required ? "Stop requiring two-step verification" : "Require two-step verification"}</button>
      </fieldset>
    </form> : <p className="muted">Only organization owners change this setting.</p>}
  </section>;
}

/**
 * Shown instead of the workspace while the organization requires two-step verification and the
 * person has neither TOTP nor a passkey, or signed in without one (ADR 0066). Only the routes ADR 0057 leaves open are used here.
 */
export function TwoFactorRequired({ user, org, recheck }: { user: string; org: Org; recheck: () => Promise<{ data?: Org[] | undefined }> }) {
  const [stillRefused, setStillRefused] = useState(false);
  const client = useQueryClient();
  const action = useAdminAction();
  const tokens = useQuery({
    queryKey: ["schoty", user, org.id, "my-tokens"],
    queryFn: async ({ signal }) => data(await api.GET("/orgs/{org}/me/api-tokens", { params: { path: { org: org.id } }, signal })).items,
  });
  const live = (tokens.data ?? []).filter((token) => !token.revokedAt);
  return <article className="workspace-main" id="main-content">
    {action.dialog}
    <h1>{org.name}</h1>
    <section className="panel" aria-labelledby="two-factor-title">
      <h2 id="two-factor-title">Two-step verification required</h2>
      <p>{org.name} requires two-step verification. Set up an authenticator app or a passkey on your account, then come back to continue.
        If you already have one, sign out and sign in again with your passkey, or with your password and authenticator code.</p>
      <div className="actions">
        <a className="button" href={`/account?${new URLSearchParams({ next: `/?org=${org.id}` }).toString()}`}>Set up two-step verification</a>
        <button type="button" className="secondary" disabled={action.busy} onClick={() => {
          setStillRefused(false);
          action.run(async () => {
            const next = (await recheck()).data?.find((item) => item.id === org.id);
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
      {tokens.data && (live.length === 0 ? <p className="muted">You have no active API tokens in this organization.</p> :
        <ul className="records">{live.map((token) => <li key={token.id} className="trash-row">
          <span><strong>{token.name}</strong> <code>{token.prefix}…</code></span>
          <button className="quiet danger" disabled={action.busy} onClick={() => {
            action.run(async () => {
              check(await api.DELETE("/orgs/{org}/me/api-tokens/{token}", { params: { path: { org: org.id, token: token.id } } }));
              await tokens.refetch();
            });
          }}>Revoke<span className="visually-hidden"> {token.name}</span></button>
        </li>)}</ul>)}
    </section>
    <section className="panel" aria-labelledby="leave-title">
      <h2 id="leave-title">Leave {org.name}</h2>
      <p>You lose access to its projects and issues until someone invites you again.</p>
      <button className="secondary danger" disabled={action.busy} onClick={() => {
        ask({ title: `Leave ${org.name}?`, action: "Leave" }, () => {
          action.run(async () => {
            const fresh = data(await api.GET("/orgs/{org}", { params: { path: { org: org.id } } }));
            check(await api.DELETE("/orgs/{org}/members/{user}", { params: { path: { org: org.id, user }, header: { "If-Match": versionTag(fresh.version) } } }));
            client.removeQueries({ queryKey: ["schoty", user, org.id] });
            await recheck();
            navigate({});
          });
        });
      }}>Leave organization</button>
    </section>
    <Alert>{action.error}</Alert>
  </article>;
}
