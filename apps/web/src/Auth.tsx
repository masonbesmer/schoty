import type { components } from "@schoty/sdk";
import { useState, type ReactNode } from "react";
import { api, check, data, safeNext } from "./api.ts";
import { Alert, Field, Form, FormError, TokenField, totpCode, useAction, useWait, val } from "./forms.tsx";
import { passkeyLogin, supportsPasskeys } from "./passkeys.ts";
import { useAdminAction } from "./admin/common.tsx";
import { useTitle } from "./title.ts";

export type Instance = components["schemas"]["Instance"];
export type Me = components["schemas"]["Me"];
const query = new URLSearchParams(location.search);
const ssoNext = "schoty.sso.next";

function loginPath(next: string, mfa = false, notice?: "expired" | "set-up") {
  return "/login?" + new URLSearchParams({ next, ...(mfa && { mfa: "1" }), ...(notice && { notice }) }).toString();
}

/** A code is six digits, as apps show them ("123 456"): anything else is refused here instead of using up an attempt (P01-015). */
export const sixDigits = { inputMode: "numeric", autoComplete: "one-time-code", pattern: "\\s*[0-9]{3}\\s?[0-9]{3}\\s*", title: "The 6 digits your authenticator app shows" } as const;

const loginNotices: Record<string, string> = {
  // The pending second step lives ten minutes (ADR 0120 §2): past that the password is needed again (A02-3).
  expired: "Your sign-in timed out. Enter your password again.",
  // Someone else finished setup first (A01-3).
  "set-up": "This instance is already set up. Sign in.",
};

function finish(next: string) {
  sessionStorage.removeItem(ssoNext);
  location.replace(next);
}

export function AuthFrame({ title, children }: { title: string; children: ReactNode }) {
  useTitle(title === "Schoty" ? "" : title);
  return <main className="auth-layout" id="main-content">
    <div className="auth-band"><a className="brand" href="/"><span aria-hidden="true" className="mark">S</span>Schoty</a></div>
    <section className="auth-card">
      <h1>{title}</h1>
      {children}
    </section>
  </main>;
}

const ssoErrors: Record<string, string> = {
  sso_cancelled: "Single sign-on was canceled.",
  sso_unavailable: "Single sign-on is currently unavailable.",
  sso_failed: "Single sign-on could not be verified.",
  sso_not_linked: "No Schoty account matches this single sign-on account. Ask an administrator, or sign in with your password and link it in Account settings.",
  sso_not_allowed: "Your single sign-on account is not in the group allowed to use Schoty. Ask your identity administrator.",
  sso_linked_elsewhere: "This single sign-on account is already linked.",
  sso_account_has_link: "Your account already has a single sign-on link. Unlink it in Account settings first.",
  recent_auth_required: "Confirm your password before linking single sign-on.",
  sign_in_required: "Sign in to Schoty to continue.",
};

export function Login({ instance, mfaPending, user }: { instance: Instance; mfaPending: boolean; user?: Me | undefined }) {
  const action = useAction();
  const [recovery, setRecovery] = useState(false);
  const wait = useWait(action);
  const ssoError = query.get("error");
  const next = safeNext(query.get("next") ?? (ssoError ? sessionStorage.getItem(ssoNext) : null));
  const mfa = mfaPending;
  return <AuthFrame title={mfa ? "Verify your sign-in" : "Sign in"}>
    <Alert>{ssoError && (Object.hasOwn(ssoErrors, ssoError) ? ssoErrors[ssoError] : "Single sign-on could not be completed.")}</Alert>
    <Alert>{action.error}</Alert>
    {query.get("reset") === "1" && <p role="status" className="notice">Password updated. Sign in with your new password.</p>}
    {!mfa && Object.hasOwn(loginNotices, query.get("notice") ?? "") && <p role="status" className="notice">{loginNotices[query.get("notice") ?? ""]}</p>}
    {user && <p><a href={next}>Continue as {user.displayName}</a></p>}
    {mfa ? <>
      <Form action={action} submit={(fields) => void action.run(async () => {
        const body = { code: recovery ? val(fields, "code") : totpCode(val(fields, "code")) };
        const result = await (recovery ? api.POST("/auth/recovery", { body }) : api.POST("/auth/totp/verify", { body }));
        if (result.response.status === 401) { location.replace(loginPath(next, false, "expired")); return; }
        check(result);
        finish(next);
      })}>
        {/* The code field replaces the password field, so it takes focus (A15-18); a refused code marks it. */}
        {recovery
          ? <TokenField key="recovery" name="code" label="Recovery code" autoComplete="one-time-code" autoFocus hint="One of the codes you saved when you set up two-step verification, like abcd-efgh-ijkl-mnop. Each works once." />
          : <Field key="totp" name="code" label="Authenticator code" {...sixDigits} autoFocus hint="The 6-digit code your authenticator app shows for Schoty now." />}
        <FormError />
        <button disabled={wait > 0}>{wait > 0 ? `Try again in ${String(wait)} s` : "Verify"}</button>
      </Form>
      <div className="actions">
        <button className="quiet" disabled={action.busy} onClick={() => { action.clear(); setRecovery(!recovery); }}>
          {recovery ? "Use an authenticator code" : "Use a recovery code"}
        </button>
        <button className="quiet" disabled={action.busy} onClick={() => void action.run(async () => {
          check(await api.POST("/auth/logout"));
          location.replace(loginPath(next));
        })}>Start over</button>
      </div>
    </> : <>
      <Form action={action} submit={(fields) => void action.run(async () => {
        const result = data(await api.POST("/auth/login", { body: { email: val(fields, "email"), password: val(fields, "password") } }));
        if (result.mfaRequired) location.replace(loginPath(next, true));
        else finish(next);
      })} refuses={{ invalid_credentials: ["password", "email"] }}>
        {/* The first field takes focus, so typing starts at once (A01-6). */}
        <Field name="email" label="Email" type="email" autoComplete="username" autoFocus />
        <Field name="password" label="Password" type="password" autoComplete="current-password" />
        <FormError />
        <button disabled={wait > 0}>{wait > 0 ? `Try again in ${String(wait)} s` : "Sign in"}</button>
      </Form>
      {(instance.passkeysAvailable && supportsPasskeys() || instance.oidcProvider) && <div className="actions alternate">
        {instance.passkeysAvailable && supportsPasskeys() && <button className="secondary" disabled={action.busy}
          onClick={() => void action.run(async () => { await passkeyLogin(); finish(next); })}>Use a passkey</button>}
        {instance.oidcProvider && <button className="secondary" disabled={action.busy} onClick={() => {
          sessionStorage.setItem(ssoNext, next);
          location.assign("/api/v4/auth/oidc/start?" + new URLSearchParams({ mode: "login", next }).toString());
        }}>Continue with {instance.oidcProvider}</button>}
      </div>}
      <nav className="auth-links"><a href="/invite">Accept an invitation</a><a href="/reset">Reset password</a></nav>
    </>}
  </AuthFrame>;
}

export function Setup({ instance }: { instance: Instance }) {
  const action = useAction();
  return <AuthFrame title="Set up Schoty">
    <p>Create the first administrator.</p>
    {instance.oidcProvider && <p><button className="secondary" onClick={() => {
      location.assign("/api/v4/auth/oidc/start?" + new URLSearchParams({ mode: "login", next: "/" }).toString());
    }}>Set up with {instance.oidcProvider}</button> <span className="muted">Only members of the configured admin group can set up Schoty this way.</span></p>}
    <p className="instruction">Generate the setup token with <code>schoty admin setup-token</code>.</p>
    <Alert>{action.error}</Alert>
    <Form action={action} submit={(fields) => void action.run(async () => {
      const result = await api.POST("/setup", { body: {
        setupToken: val(fields, "token").trim(), email: val(fields, "email"), displayName: val(fields, "name"),
        password: val(fields, "password"),
      }});
      if (result.error?.code === "setup_completed") { location.replace(loginPath("/", false, "set-up")); return; }
      check(result);
      finish("/");
    })}>
      <TokenField name="token" label="Setup token" autoFocus />
      <Field name="name" label="Display name" autoComplete="name" maxLength={200} />
      <Field name="email" label="Email" type="email" autoComplete="email" />
      <Field name="password" label="Password" type="password" autoComplete="new-password" />
      <FormError />
      <button>Create administrator</button>
    </Form>
  </AuthFrame>;
}

/** The address the inviter copies (A03-2): it names the workspace; the one-time token travels separately, never in a URL. */
export const inviteLink = (workspace: string) => `${location.origin}/invite?${new URLSearchParams({ workspace }).toString()}`;

export function Invite({ user }: { user?: Me | undefined }) {
  // An existing account needs a recent sign-in to accept (ADR 0010): the dialog asks for the password and retries (A03-15).
  const action = useAdminAction();
  const linked = query.get("workspace") ?? "";
  const [scoped, setScoped] = useState(Boolean(user) || Boolean(linked));
  return <AuthFrame title="Accept an invitation">
    {action.dialog}
    <p>{linked ? "Enter the invitation token you were sent with this link to join the workspace." : "Enter the token from your administrator. For a workspace invitation, also enter its workspace ID."}</p>
    {user && <p>Accepting as {user.email}. <button className="quiet" disabled={action.busy} onClick={() => { action.run(async () => {
      check(await api.POST("/auth/logout"));
      location.reload();
    }); }}>Sign out</button></p>}
    <Alert>{action.error}</Alert>
    <Form action={action} submit={(fields) => { action.run(async () => {
      const token = val(fields, "token").trim();
      const credentials = user ? {} : { displayName: val(fields, "name"), password: val(fields, "password") };
      if (scoped) {
        const joined = data(await api.POST("/workspaces/{workspace}/invites/redeem", {
          params: { path: { workspace: val(fields, "workspace").trim() } }, body: { token, ...credentials },
        }));
        finish("/?workspace=" + encodeURIComponent(joined.workspaceId));
      } else {
        check(await api.POST("/invites/redeem", {
          body: { token, displayName: val(fields, "name"), password: val(fields, "password") },
        }));
        finish("/");
      }
    }); }}>
      {/* The link says which workspace: its ID and the kind of invitation are not the person's to fill in (P01-016). */}
      {linked && <input type="hidden" name="workspace" value={linked} />}
      {!user && !linked && <label className="check"><input type="checkbox" checked={scoped} onChange={(event) => { setScoped(event.target.checked); }} /> Workspace invitation</label>}
      {scoped && !linked && <Field name="workspace" label="Workspace ID" autoComplete="off" spellCheck={false}
        pattern="[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}" title="The workspace ID from the invitation link or message" />}
      <TokenField name="token" label="Invitation token" autoFocus={Boolean(linked)} />
      {!user && <>
        <Field name="name" label="Display name" autoComplete="name" maxLength={200} />
        <Field name="password" label="Password" type="password" autoComplete="new-password" />
      </>}
      <FormError />
      <button>Accept invitation</button>
    </Form>
    {!user && <p>Already have an account? <a href={"/login?" + new URLSearchParams({ next: location.pathname + location.search }).toString()}>Sign in</a>, then enter your token here.</p>}
  </AuthFrame>;
}

export function Reset() {
  const action = useAction();
  return <AuthFrame title="Reset password">
    <p>Use the recovery token from your administrator.</p>
    <Alert>{action.error}</Alert>
    <Form action={action} submit={(fields) => void action.run(async () => {
      check(await api.POST("/auth/password-reset", { body: { token: val(fields, "token").trim(), password: val(fields, "password") } }));
      location.replace("/login?reset=1");
    })}>
      <TokenField name="token" label="Recovery token" autoFocus />
      <Field name="password" label="New password" type="password" autoComplete="new-password" />
      <FormError />
      <button>Reset password</button>
    </Form>
    <p className="auth-links"><a href="/login">Back to sign-in</a></p>
  </AuthFrame>;
}

export function Consent({ user }: { user: Me }) {
  const action = useAction();
  const [needPassword, setNeedPassword] = useState(false);
  const state = query.get("state") ?? "";
  const challenge = query.get("code_challenge") ?? "";
  const valid = query.get("client_id") === "schoty-ios" && query.get("redirect_uri") === "schoty://auth/callback" &&
    query.get("code_challenge_method") === "S256" && /^[A-Za-z0-9_-]{43}$/u.test(challenge) &&
    /^[A-Za-z0-9_-]{16,128}$/u.test(state);
  async function approve() {
    const res = await api.POST("/auth/authorize", { body: {
      clientId: "schoty-ios", redirectUri: "schoty://auth/callback", codeChallenge: challenge, codeChallengeMethod: "S256", state,
    } });
    if (res.error?.code === "recent_auth_required") { setNeedPassword(true); return; }
    const result = data(res);
    const target = new URL(result.redirectTo);
    if (target.protocol !== "schoty:" || target.host !== "auth" || target.pathname !== "/callback" ||
        target.searchParams.get("state") !== state || !target.searchParams.get("code")) throw new Error("Invalid callback.");
    location.replace(target.href);
  }
  return <AuthFrame title="Connect Schoty for iOS">
    {valid ? <>
      <p>Allow Schoty for iOS on this device to sign in as <strong>{user.displayName}</strong> ({user.email})?</p>
      <p className="muted">Only allow this if you just started signing in from Schoty for iOS. If you followed a link to get here, choose Cancel: another app could be asking for your account.</p>
      <Alert>{action.error}</Alert>
      {needPassword ? <Form action={action} submit={(fields) => {
        void action.run(async () => {
          check(await api.POST("/auth/reauthenticate", { body: { password: val(fields, "password") } }));
          await approve();
        });
      }}>
        <Field label="Password to allow this sign-in" name="password" type="password" autoComplete="current-password" data-autofocus />
        <FormError />
        <button type="submit">Confirm and allow</button>
      </Form> : <div className="actions">
        <button disabled={action.busy} onClick={() => void action.run(approve)}>Allow sign-in</button>
        <button className="secondary" disabled={action.busy}
          onClick={() => { location.replace("schoty://auth/callback?" + new URLSearchParams({ error: "access_denied", state }).toString()); }}>Cancel</button>
      </div>}
      <button className="quiet" disabled={action.busy} onClick={() => void action.run(async () => {
        check(await api.POST("/auth/logout"));
        location.replace(loginPath(location.pathname + location.search));
      })}>Use another account</button>
    </> : <Alert>This sign-in request is invalid. Start again in the iOS app.</Alert>}
  </AuthFrame>;
}
