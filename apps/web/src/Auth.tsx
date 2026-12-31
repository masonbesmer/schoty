import type { components } from "@schoty/sdk";
import { useEffect, useState, type ReactNode } from "react";
import { api, check, data, safeNext } from "./api.ts";
import { Alert, Field, fieldError, Form, FormError, TokenField, totpCode, useAction, useWait, val } from "./forms.tsx";
import { passkeyLogin, supportsPasskeys } from "./passkeys.ts";
import { useAdminAction, withArticle } from "./admin/common.tsx";
import { useTitle } from "./title.ts";
import { isTouch } from "./touch.ts";
import { FieldGroup } from "./ux/Layout.tsx";
import { Notice } from "./ux/Notice.tsx";
import { Steps } from "./ux/Progress.tsx";
import { fill } from "./ux/remember.ts";
import { SuccessState } from "./ux/Result.tsx";

export type Instance = components["schemas"]["Instance"];
export type Me = components["schemas"]["Me"];
const query = new URLSearchParams(location.search);
const ssoNext = "schoty.sso.next";

function loginPath(next: string, mfa = false, notice?: "expired" | "set-up") {
  return "/login?" + new URLSearchParams({ next, ...(mfa && { mfa: "1" }), ...(notice && { notice }) }).toString();
}

/**
 * A code is six digits, as apps show them ("123 456", "123-456"): anything else is refused here instead of using up an
 * attempt (P01-015). The spaces and the dash are dropped before it is sent (Postel's law).
 */
export const sixDigits = {
  ...fill.oneTimeCode(), pattern: "\\s*[0-9]{3}[\\s\\-]?[0-9]{3}\\s*", title: "The 6 digits your authenticator app shows", "data-normalise": "code",
} as const;

/** The first field takes focus where there is a mouse or trackpad, so typing starts at once (A01-6, Parkinson's law); on a touch screen the keyboard would cover the page. */
const startHere = () => !isTouch();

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

/**
 * Which step of a one-screen flow the person is at, by the group of fields they are in (goal-gradient effect): the form is one
 * screen, so nothing typed is lost between steps, and the indicator still says how far along they are.
 */
function useStepByFocus() {
  const [step, setStep] = useState(0);
  return { step, at: (index: number) => ({ onFocus: () => { setStep(index); } }) };
}

const ssoErrors: Record<string, string> = {
  sso_cancelled: "Single sign-on was canceled. Try again, or sign in with your password.",
  sso_unavailable: "Single sign-on is currently unavailable. Try again in a few minutes, or sign in with your password.",
  sso_failed: "Single sign-on could not be verified. Try again, or sign in with your password.",
  sso_not_linked: "No Schoty account matches this single sign-on account. Ask an administrator, or sign in with your password and link it in Account settings.",
  sso_not_allowed: "Your single sign-on account is not in the group allowed to use Schoty. Ask your identity administrator.",
  sso_linked_elsewhere: "This single sign-on account is already linked to another Schoty account. Sign in with that account, or ask an administrator.",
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
  const notice = !mfa && Object.hasOwn(loginNotices, query.get("notice") ?? "") ? loginNotices[query.get("notice") ?? ""] : undefined;
  return <AuthFrame title={mfa ? "Verify your sign-in" : "Sign in"}>
    <Alert>{ssoError && (Object.hasOwn(ssoErrors, ssoError) ? ssoErrors[ssoError] : "Single sign-on could not be completed. Try again, or sign in with your password.")}</Alert>
    <Alert>{action.error}</Alert>
    {/* The end of a password reset: said here, where the next step is (peak-end rule). */}
    {query.get("reset") === "1" && <Notice tone="success">Password updated. Sign in with your new password.</Notice>}
    {notice && <Notice tone="info" live={false}>{notice}</Notice>}
    {user && <p><a href={next}>Continue as {user.displayName}</a></p>}
    {mfa ? <>
      {/* One decision per screen (cognitive load): the code, and quieter ways out under it. */}
      <Form action={action} submit={(fields) => void action.run(async () => {
        const body = { code: recovery ? val(fields, "code") : totpCode(val(fields, "code")) };
        const result = await (recovery ? api.POST("/auth/recovery", { body }) : api.POST("/auth/totp/verify", { body }));
        if (result.response.status === 401) { location.replace(loginPath(next, false, "expired")); return; }
        check(result);
        finish(next);
      })}>
        {/* The code field replaces the password field, so it takes focus (A15-18); a refused code marks it. A recovery code is
            taken with or without its dashes and spaces, in any case (Postel's law). */}
        {recovery
          ? <TokenField key="recovery" name="code" label="Recovery code" autoComplete="one-time-code" data-normalise="code" autoFocus
            hint="One of the codes you saved when you set up two-step verification, like abcd-efgh-ijkl-mnop. Dashes, spaces and capitals don’t matter. Each works once." />
          : <Field key="totp" name="code" label="Authenticator code" {...sixDigits} autoFocus hint="The 6-digit code your authenticator app shows for Schoty now." />}
        <FormError />
        <button disabled={wait > 0}>{wait > 0 ? `Try again in ${String(wait)} s` : "Verify"}</button>
      </Form>
      <div className="actions auth-ways">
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
        <Field name="email" label="Email" {...fill.username()} autoFocus={startHere()} />
        <Field name="password" label="Password" {...fill.currentPassword()} />
        {/* Where every sign-in form has it (Jakob's law): beside the password, before the button. */}
        <p className="auth-forgot"><a href="/reset">Forgot password?</a></p>
        <FormError />
        <button disabled={wait > 0}>{wait > 0 ? `Try again in ${String(wait)} s` : "Sign in"}</button>
      </Form>
      {(instance.passkeysAvailable && supportsPasskeys() || instance.oidcProvider) && <>
        <p className="auth-or" aria-hidden="true"><span>or</span></p>
        <div className="actions alternate">
          {instance.passkeysAvailable && supportsPasskeys() && <button className="secondary" disabled={action.busy}
            onClick={() => void action.run(async () => { await passkeyLogin(); finish(next); })}>Use a passkey</button>}
          {instance.oidcProvider && <button className="secondary" disabled={action.busy} onClick={() => {
            sessionStorage.setItem(ssoNext, next);
            location.assign("/api/v4/auth/oidc/start?" + new URLSearchParams({ mode: "login", next }).toString());
          }}>Continue with {instance.oidcProvider}</button>}
        </div>
      </>}
      <nav className="auth-links" aria-label="Other ways in"><a href="/invite">Accept an invitation</a></nav>
    </>}
  </AuthFrame>;
}

/** First-run setup: the token from the server, then the first administrator, then a designed end (goal-gradient, peak-end). */
export function Setup({ instance }: { instance: Instance }) {
  const action = useAction();
  const { step, at } = useStepByFocus();
  const [done, setDone] = useState<string>();
  if (done) return <AuthFrame title="Set up Schoty">
    <Steps label="Setup" steps={["Setup token", "Administrator", "Done"]} current={2} />
    <SuccessState title="Schoty is set up" next={<a className="button button-lg" href="/">Open Schoty</a>}>
      <p>You are signed in as {done}, the instance administrator. Your first workspace is ready, with a Starter project to try things in.</p>
    </SuccessState>
  </AuthFrame>;
  return <AuthFrame title="Set up Schoty">
    <Steps label="Setup" steps={["Setup token", "Administrator", "Done"]} current={step} />
    {instance.oidcProvider && <div className="auth-sso-setup">
      <button className="secondary" onClick={() => {
        location.assign("/api/v4/auth/oidc/start?" + new URLSearchParams({ mode: "login", next: "/" }).toString());
      }}>Set up with {instance.oidcProvider}</button>
      <p className="hint">Only members of the configured admin group can set up Schoty this way.</p>
    </div>}
    <Alert>{action.error}</Alert>
    <Form action={action} submit={(fields) => void action.run(async () => {
      const name = val(fields, "name").trim();
      const result = await api.POST("/setup", { body: {
        setupToken: val(fields, "token").trim(), email: val(fields, "email"), displayName: name,
        password: val(fields, "password"),
      }});
      if (result.error?.code === "setup_completed") { location.replace(loginPath("/", false, "set-up")); return; }
      check(result);
      sessionStorage.removeItem(ssoNext);
      setDone(name);
    })}>
      <div {...at(0)}><FieldGroup legend="On the server" hint={<>Make a setup token there with <code>schoty admin setup-token</code> and paste it here.</>}>
        <TokenField name="token" label="Setup token" autoFocus={startHere()} />
      </FieldGroup></div>
      <div {...at(1)}><FieldGroup legend="The first administrator" hint="You. You can invite everyone else once you are in.">
        <Field name="name" label="Display name" {...fill.name()} maxLength={200} />
        <Field name="email" label="Email" {...fill.email()} />
        <Field name="password" label="Password" {...fill.newPassword()} />
      </FieldGroup></div>
      <FormError />
      <button>Create administrator</button>
    </Form>
  </AuthFrame>;
}

/** The address the inviter copies (A03-2): it names the workspace; the one-time token travels separately, never in a URL. */
export const inviteLink = (workspace: string) => `${location.origin}/invite?${new URLSearchParams({ workspace }).toString()}`;

/** A workspace ID wherever it is in what was pasted: the ID itself, or the whole invitation link (Postel's law). */
const workspaceIn = (text: string) => /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/iu.exec(text)?.[0]?.toLowerCase();

export function Invite({ user }: { user?: Me | undefined }) {
  // An existing account needs a recent sign-in to accept (ADR 0010): the dialog asks for the password and retries (A03-15).
  const action = useAdminAction();
  const linked = query.get("workspace") ?? "";
  const [scoped, setScoped] = useState(Boolean(user) || Boolean(linked));
  const { step, at } = useStepByFocus();
  // The designed end (peak-end rule, goal-gradient effect): where the person now is, then on into it by itself.
  const [joined, setJoined] = useState<{ name: string; role?: string; to: string }>();
  const steps = user ? ["Invitation", "Done"] : ["Invitation", "Your account", "Done"];
  useEffect(() => {
    if (!joined) return;
    const timer = setTimeout(() => { finish(joined.to); }, 1600);
    return () => { clearTimeout(timer); };
  }, [joined]);
  if (joined) return <AuthFrame title="Accept an invitation">
    <Steps label="Accepting the invitation" steps={steps} current={steps.length - 1} />
    <SuccessState title={joined.role ? `You joined ${joined.name}` : "Your account is ready"} next={<a className="button button-lg" href={joined.to} onClick={(event) => { event.preventDefault(); finish(joined.to); }}>Open {joined.name} now</a>}>
      <p>{joined.role ? `You are ${withArticle(joined.role)} there. ` : ""}Opening {joined.name}…</p>
    </SuccessState>
  </AuthFrame>;
  return <AuthFrame title="Accept an invitation">
    {action.dialog}
    <Steps label="Accepting the invitation" steps={steps} current={Math.min(step, steps.length - 2)} />
    <p>{linked ? "Enter the invitation token you were sent with this link to join the workspace." : "Enter the token from your administrator. For a workspace invitation, also enter its workspace ID."}</p>
    {user && <p>Accepting as {user.email}. <button className="quiet" disabled={action.busy} onClick={() => { action.run(async () => {
      check(await api.POST("/auth/logout"));
      location.reload();
    }); }}>Sign out</button></p>}
    <Alert>{action.error}</Alert>
    <Form action={action} submit={(fields) => { action.run(async () => {
      const token = val(fields, "token").trim();
      const credentials = user ? {} : { displayName: val(fields, "name").trim(), password: val(fields, "password") };
      if (scoped) {
        const workspace = workspaceIn(val(fields, "workspace"));
        if (!workspace) throw fieldError("Workspace ID needs the ID from the invitation link or message, like 0f8fad5b-d9cb-469f-a165-70867728950e. You can paste the whole link.", "workspace");
        const redeemed = data(await api.POST("/workspaces/{workspace}/invites/redeem", {
          params: { path: { workspace } }, body: { token, ...credentials },
        }));
        // Now a member, the person can read the workspace's name; without it the end still says where they are going.
        const name = (await api.GET("/workspaces/{workspace}", { params: { path: { workspace: redeemed.workspaceId } } }).catch(() => undefined))?.data?.name ?? "the workspace";
        setJoined({ name, role: redeemed.role, to: "/?workspace=" + encodeURIComponent(redeemed.workspaceId) });
      } else {
        check(await api.POST("/invites/redeem", {
          body: { token, displayName: val(fields, "name").trim(), password: val(fields, "password") },
        }));
        setJoined({ name: "Schoty", to: "/" });
      }
    }); }}>
      {/* The link says which workspace: its ID and the kind of invitation are not the person's to fill in (P01-016). */}
      {linked && <input type="hidden" name="workspace" value={linked} />}
      <div {...at(0)}>
        {!user && !linked && <label className="check"><input type="checkbox" checked={scoped} onChange={(event) => { setScoped(event.target.checked); }} /> Workspace invitation</label>}
        {scoped && !linked && <Field name="workspace" label="Workspace ID" {...fill.token()} hint="From the invitation link or message. Pasting the whole link works too." />}
        <TokenField name="token" label="Invitation token" autoFocus={Boolean(linked) && startHere()} />
      </div>
      {!user && <div {...at(1)}><FieldGroup legend="Your account">
        <Field name="name" label="Display name" {...fill.name()} maxLength={200} />
        <Field name="password" label="Password" {...fill.newPassword()} />
      </FieldGroup></div>}
      <FormError />
      <button>Accept invitation</button>
    </Form>
    {!user && <p>Already have an account? <a href={"/login?" + new URLSearchParams({ next: location.pathname + location.search }).toString()}>Sign in</a>, then enter your token here.</p>}
  </AuthFrame>;
}

export function Reset() {
  const action = useAction();
  const { step, at } = useStepByFocus();
  return <AuthFrame title="Reset password">
    <Steps label="Resetting your password" steps={["Recovery token", "New password", "Sign in"]} current={step} />
    <p>Ask an administrator for a recovery token. It works once, for 24 hours.</p>
    <Alert>{action.error}</Alert>
    <Form action={action} submit={(fields) => void action.run(async () => {
      check(await api.POST("/auth/password-reset", { body: { token: val(fields, "token").trim(), password: val(fields, "password") } }));
      location.replace("/login?reset=1");
    })}>
      <div {...at(0)}><TokenField name="token" label="Recovery token" autoFocus={startHere()} /></div>
      <div {...at(1)}><Field name="password" label="New password" {...fill.newPassword()} /></div>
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
      <Notice tone="warn" live={false}>Only allow this if you just started signing in from Schoty for iOS. If you followed a link to get here, choose Cancel: another app could be asking for your account.</Notice>
      <Alert>{action.error}</Alert>
      {needPassword ? <Form action={action} submit={(fields) => {
        void action.run(async () => {
          check(await api.POST("/auth/reauthenticate", { body: { password: val(fields, "password") } }));
          await approve();
        });
      }}>
        <Field label="Password to allow this sign-in" name="password" {...fill.currentPassword()} data-autofocus />
        <FormError />
        <button type="submit">Confirm and allow</button>
      </Form> : <div className="actions consent-actions">
        {/* Cancel first and the one primary last, as in every dialog footer (Jakob's law). */}
        <button className="secondary" disabled={action.busy}
          onClick={() => { location.replace("schoty://auth/callback?" + new URLSearchParams({ error: "access_denied", state }).toString()); }}>Cancel</button>
        <button disabled={action.busy} onClick={() => void action.run(approve)}>Allow sign-in</button>
      </div>}
      <button className="quiet" disabled={action.busy} onClick={() => void action.run(async () => {
        check(await api.POST("/auth/logout"));
        location.replace(loginPath(location.pathname + location.search));
      })}>Use another account</button>
    </> : <Alert>This sign-in request is invalid. Start again in the iOS app.</Alert>}
  </AuthFrame>;
}
