import type { components } from "@schoty/sdk";
import { useCallback, useEffect, useState } from "react";
import type { Instance, Me } from "./Auth.tsx";
import { api, check, data, message, pages, safeNext } from "./api.ts";
import { Alert, Field, Form, useAction, val } from "./forms.tsx";
import { registerPasskey, supportsPasskeys } from "./passkeys.ts";
import { Workspaces } from "./Workspaces.tsx";
import { Password } from "./Password.tsx";
import { Tokens, type TokenInput } from "./Tokens.tsx";
import { accents, showAccent, type Accent } from "./accent.ts";

type Security = {
  enabled: boolean;
  sessions: components["schemas"]["SessionInfo"][];
  passkeys: components["schemas"]["Passkey"][];
  sso: components["schemas"]["SSOLink"];
};

async function loadSecurity(signal?: AbortSignal): Promise<Security> {
  const options = signal ? { signal } : {};
  const [status, sessions, passkeys, sso] = await Promise.all([
    api.GET("/me/totp", options), api.GET("/me/sessions", options), api.GET("/me/passkeys", options), api.GET("/me/sso", options),
  ]);
  return { enabled: data(status).enabled, sessions: data(sessions).items, passkeys: data(passkeys).items, sso: data(sso) };
}

const confirmPassword = async (fields: FormData) => {
  check(await api.POST("/auth/reauthenticate", { body: { password: val(fields, "password") } }));
};

function PasswordField({ label = "Current password" }: { label?: string }) {
  return <Field label={label} name="password" type="password" autoComplete="current-password" />;
}

export function Account({ instance, user }: { instance: Instance; user: Me }) {
  const [security, setSecurity] = useState<Security>();
  const [loadError, setLoadError] = useState("");
  const [enrollment, setEnrollment] = useState<string>();
  const [recovery, setRecovery] = useState<string[]>([]);
  const [notice, setNotice] = useState(() =>
    new URLSearchParams(location.search).get("sso") === "linked" ? `${instance.oidcProvider ?? "Single sign-on"} is linked. You can now sign in with it.` : "");
  const action = useAction();
  const refresh = async () => { setSecurity(await loadSecurity()); };
  useEffect(() => {
    const request = new AbortController();
    void loadSecurity(request.signal).then(setSecurity, (error: unknown) => {
      if (!request.signal.aborted) setLoadError(message(error));
    });
    return () => { request.abort(); };
  }, []);

  return <main className="account-page" id="main-content">
    <a href={safeNext(new URLSearchParams(location.search).get("next"))} className="back">← Workspace</a>
    <h1>Account</h1>
    <p>{user.displayName} · {user.email}{user.isInstanceAdmin && <> · <a href="/admin">Instance administration</a></>}</p>
    <Alert>{action.error || loadError}</Alert>
    {notice && <p role="status" className="notice">{notice}</p>}
    {!security && (loadError
      ? <button onClick={() => { setLoadError(""); void action.run(refresh); }}>Retry</button>
      : <p role="status">Loading account security…</p>)}
    {security && <>
      <section className="panel">
        <h2>Two-step verification</h2>
        <p>{security.enabled ? "Authenticator enabled" : "Authenticator is off"}</p>
        {enrollment ? <>
          <p>Enter this setup key in your authenticator app, then verify a code.</p>
          <code className="one-time">{enrollment}</code>
          <Form busy={action.busy} submit={(fields) => void action.run(async () => {
            const codes = data(await api.POST("/me/totp/confirm", { body: { code: val(fields, "code") } }));
            setEnrollment(undefined);
            setRecovery(codes.recoveryCodes);
            await refresh();
          })}>
            <Field name="code" label="Verify authenticator code" autoComplete="one-time-code" inputMode="numeric" />
            <button>Verify and enable</button>
          </Form>
          <button className="quiet" disabled={action.busy} onClick={() => { setEnrollment(undefined); }}>Cancel enrollment</button>
        </> : recovery.length === 0 && <Form busy={action.busy} submit={(fields) => void action.run(async () => {
          await confirmPassword(fields);
          if (security.enabled) {
            check(await api.DELETE("/me/totp"));
            setNotice("Two-step verification disabled.");
            await refresh();
          } else {
            const next = data(await api.POST("/me/totp"));
            setEnrollment(next.secret);
          }
        })}>
          <PasswordField label="Password for two-step verification" />
          <button className="secondary">{security.enabled ? "Disable authenticator" : "Set up authenticator"}</button>
        </Form>}
        {recovery.length > 0 && <div className="notice">
          <h3>Recovery codes</h3>
          <p>Save these in a secure place now. Each code can be used once.</p>
          <ul className="codes">{recovery.map((code) => <li key={code}><code>{code}</code></li>)}</ul>
          <button type="button" className="secondary" onClick={() => { setRecovery([]); }}>I’ve saved my codes</button>
        </div>}
      </section>
      <section className="panel">
        <h2>Passkeys</h2>
        {security.passkeys.length === 0 ? <p>No passkeys registered.</p> : <ul className="records">
          {security.passkeys.map((key) => <li key={key.id}>
            <strong>{key.name || "Passkey"}</strong>
            <Form busy={action.busy} submit={(fields) => void action.run(async () => {
              await confirmPassword(fields);
              check(await api.DELETE("/me/passkeys/{passkey}", { params: { path: { passkey: key.id } } }));
              setNotice("Passkey removed.");
              await refresh();
            })}>
              <PasswordField label={`Password to remove ${key.name || "this passkey"}`} />
              <button className="secondary">Remove passkey</button>
            </Form>
          </li>)}
        </ul>}
        {instance.passkeysAvailable && supportsPasskeys() ? <Form busy={action.busy} submit={(fields) => void action.run(async () => {
          await confirmPassword(fields);
          await registerPasskey(val(fields, "name"));
          setNotice("Passkey added.");
          await refresh();
        })}>
          <Field name="name" label="Passkey name" maxLength={100} />
          <PasswordField label="Password to add a passkey" />
          <button className="secondary">Add passkey</button>
        </Form> : <p>Passkey enrollment requires HTTPS and a browser with passkey support.</p>}
      </section>
      {instance.oidcProvider && <section className="panel">
        <h2>Single sign-on</h2>
        {security.sso.linked ? <>
          <p>Linked to {instance.oidcProvider}{security.sso.linkedAt && ` since ${new Date(security.sso.linkedAt).toLocaleDateString()}`}.
            If you did not link it, unlink it now and change your password.</p>
          <Form busy={action.busy} submit={(fields) => void action.run(async () => {
            await confirmPassword(fields);
            check(await api.DELETE("/me/sso"));
            setNotice(`${instance.oidcProvider ?? "Single sign-on"} is unlinked.`);
            await refresh();
          })}>
            <PasswordField label="Password to unlink single sign-on" />
            <button className="secondary danger">Unlink {instance.oidcProvider}</button>
          </Form>
        </> : <Form busy={action.busy} submit={(fields) => void action.run(async () => {
          await confirmPassword(fields);
          location.assign("/api/v2/auth/oidc/start?" + new URLSearchParams({ mode: "link", next: "/account" }).toString());
        })}>
          <PasswordField label="Password to link single sign-on" />
          <button className="secondary">Link {instance.oidcProvider}</button>
        </Form>}
      </section>}
      <section className="panel">
        <h2>Sessions</h2>
        <ul className="records">
          {security.sessions.map((session) => <li key={session.id}>
            <div><strong>{session.kind === "native" ? (session.clientLabel || "Schoty for iOS") : "Browser"}</strong>
              <p>{session.current ? "Current session" : `Last active ${new Date(session.lastSeenAt).toLocaleString()}`}</p></div>
            {!session.current && <button className="secondary" disabled={action.busy} onClick={() => void action.run(async () => {
              check(await api.DELETE("/me/sessions/{session}", { params: { path: { session: session.id } } }));
              setNotice("Session revoked.");
              await refresh();
            })}>Revoke session</button>}
          </li>)}
        </ul>
      </section>
      <APITokens />
    </>}
    {security && <Password user={user} />}
    <Workspaces user={user} />
    <Appearance />
  </main>;
}

/** Account › Appearance: the accent color, stored per account and applied in light and dark mode. */
function Appearance() {
  const [accent, setAccent] = useState<Accent>();
  const [loadError, setLoadError] = useState("");
  const action = useAction();
  useEffect(() => {
    const request = new AbortController();
    void api.GET("/me/preferences", { signal: request.signal }).then((result) => { setAccent(data(result).accent); })
      .catch((reason: unknown) => { if (!request.signal.aborted) setLoadError(message(reason)); });
    return () => { request.abort(); };
  }, []);
  return <section className="panel" aria-labelledby="appearance-title">
    <h2 id="appearance-title">Appearance</h2>
    {accent ? <fieldset className="accents" disabled={action.busy}>
      <legend>Accent color</legend>
      {(Object.keys(accents) as Accent[]).map((item) => <label key={item} className="check">
        <input type="radio" name="accent" value={item} checked={accent === item} onChange={() => {
          // Shown at once; restored if the server refuses it.
          const previous = accent;
          setAccent(item);
          void action.run(async () => {
            try {
              showAccent(data(await api.PATCH("/me/preferences", { body: { accent: item } })).accent);
            } catch (error) {
              setAccent(previous);
              throw error;
            }
          });
        }} />
        <span className="swatch" aria-hidden="true" style={{ background: accents[item].light.accent }} />{accents[item].label}
      </label>)}
    </fieldset> : !loadError && <p role="status">Loading appearance…</p>}
    <Alert>{action.error || loadError}</Alert>
  </section>;
}

/** Account › API tokens: personal tokens act as the account in one workspace. */
function APITokens() {
  const [workspaces, setWorkspaces] = useState<components["schemas"]["Workspace"][]>();
  const [workspace, setWorkspace] = useState("");
  const [error, setError] = useState("");
  useEffect(() => {
    const request = new AbortController();
    void pages(async (cursor) => data(await api.GET("/workspaces", { params: { query: cursor ? { cursor } : {} }, signal: request.signal }))).then((items) => {
      setWorkspaces(items);
      setWorkspace(items[0]?.id ?? "");
    }, (reason: unknown) => { if (!request.signal.aborted) setError(message(reason)); });
    return () => { request.abort(); };
  }, []);
  const load = useCallback(async () => data(await api.GET("/workspaces/{workspace}/me/api-tokens", { params: { path: { workspace } } })).items, [workspace]);
  const name = workspaces?.find((item) => item.id === workspace)?.name ?? "";
  return <section className="panel" aria-labelledby="api-tokens-title">
    <h2 id="api-tokens-title">API tokens</h2>
    <p>A personal token acts as you in one workspace, limited to its scopes. It cannot change your account or workspace settings.</p>
    <Alert>{error}</Alert>
    {workspaces && workspaces.length > 1 && <label className="field"><span>Workspace</span>
      <select value={workspace} onChange={(event) => { setWorkspace(event.target.value); }}>
        {workspaces.map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}
      </select></label>}
    {workspace && <Tokens key={workspace} owner={name} load={load}
      create={async (body: TokenInput) => data(await api.POST("/workspaces/{workspace}/me/api-tokens", { params: { path: { workspace } }, body }))}
      revoke={async (token) => { check(await api.DELETE("/workspaces/{workspace}/me/api-tokens/{token}", { params: { path: { workspace, token } } })); }} />}
  </section>;
}
