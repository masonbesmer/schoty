import type { components } from "@schoty/sdk";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { sixDigits, type Instance, type Me } from "./Auth.tsx";
import { api, check, data, pages, problemCode, safeNext } from "./api.ts";
import { ask } from "./confirm.tsx";
import { holdUnsaved } from "./unsaved.ts";
import { Alert, CopyButton, Field, Form, FormError, totpCode, useAction, val } from "./forms.tsx";
import { registerPasskey, supportsPasskeys } from "./passkeys.ts";
import { CreateWorkspace, YourWorkspaces } from "./Workspaces.tsx";
import { ConfirmPassword, useAdminAction } from "./admin/common.tsx";
import { focusSoon } from "./focus.ts";
import { leaveSession } from "./session.ts";
import { Password } from "./Password.tsx";
import { Tokens, type TokenInput } from "./Tokens.tsx";
import { accents, showAccent, type Accent } from "./accent.ts";
import { Picker } from "./Picker.tsx";
import { QrCode } from "./QrCode.tsx";
import { describeClient, signInMethod } from "./sessions.ts";
import { counted } from "./naming.ts";
import { deviceTimeZone, formatDate, formatDateTime, setTimeZonePreference, timeZone, timeZones, zoneAliases, zoneLabel } from "./time.ts";
import { LoadFailed } from "./LoadFailed.tsx";
import { PageLoading } from "./loading.tsx";
import { useTitle } from "./title.ts";

type Security = {
  enabled: boolean;
  recoveryLeft: number;
  sessions: components["schemas"]["SessionInfo"][];
  passkeys: components["schemas"]["Passkey"][];
  sso: components["schemas"]["SSOLink"];
  /** Workspaces that require two-step verification: removing the last factor locks the person out of them (A02-10). */
  requiring: string[];
  /** The person's workspaces, for the sections that list them: read once, with the rest. */
  workspaces: Workspace[];
};

type Workspace = components["schemas"]["Workspace"];

/** Sessions shown before "Show all": this one and the five last active others (R01-11). */
const sessionsShown = 5;

async function loadSecurity(signal?: AbortSignal): Promise<Security> {
  const options = signal ? { signal } : {};
  const [status, codes, sessions, passkeys, sso, workspaces] = await Promise.all([
    api.GET("/me/totp", options), api.GET("/me/recovery-codes", options), api.GET("/me/sessions", options), api.GET("/me/passkeys", options), api.GET("/me/sso", options),
    pages(async (cursor) => data(await api.GET("/workspaces", { ...options, params: { query: cursor ? { cursor } : {} } }))),
  ]);
  return { enabled: data(status).enabled, recoveryLeft: data(codes).remaining, sessions: data(sessions).items, passkeys: data(passkeys).items, sso: data(sso),
    requiring: workspaces.filter((item) => item.requireTwoFactor === true).map((item) => item.name), workspaces };
}

const sessionName = (session: components["schemas"]["SessionInfo"]) => session.kind === "native" ? session.clientLabel || "Schoty for iOS" : describeClient(session.clientLabel);

export function Account({ instance, user }: { instance: Instance; user: Me }) {
  useTitle("Account");
  const [security, setSecurity] = useState<Security>();
  // The failure stays while it is asked again (`busy`), and with it the sections below, where someone may be typing (REV1-5).
  const [loadError, setLoadError] = useState<{ error: unknown; busy: boolean }>();
  // Read with the security settings, so the page is drawn once, whole (R01-1). Without them Appearance reads its own.
  const [preferences, setPreferences] = useState<Preferences>();
  const [attempt, setAttempt] = useState(0);
  const [allSessions, setAllSessions] = useState(false);
  const [enrollment, setEnrollment] = useState<{ secret: string; uri: string }>();
  const [recovery, setRecovery] = useState<string[]>([]);
  const [notice, setNotice] = useState(() =>
    new URLSearchParams(location.search).get("sso") === "linked" ? `${instance.oidcProvider ?? "Single sign-on"} is linked. You can now sign in with it.` : "");
  // The server asks for the password again when a change needs a recent sign-in; one dialog does so for every section, and
  // the changes that follow it in the next minutes need no other (A02-9, P01-018).
  const account = useAdminAction();
  // A new action clears the last one's notice, so an old "Passkey added." never sits beside a new error (A02-1).
  const action = { ...account, run: (task: () => Promise<void>) => { setNotice(""); account.run(task); } };
  const refresh = async () => { setSecurity(await loadSecurity()); };
  // Another tab or device changed the authenticator first (409 totp_state): show its state now and say so (A02-2).
  const totp = async (task: () => Promise<void>) => {
    try {
      await task();
    } catch (error) {
      if (problemCode(error) !== "totp_state") throw error;
      await refresh();
      setEnrollment(undefined);
      throw new Error("Two-step verification was changed in another tab or on another device. This page now shows its current state.", { cause: error });
    }
  };
  // Removing a way to sign in is asked about first (P01-009), even while the password just confirmed still counts. Losing the
  // only second factor while a workspace requires one locks the person out of it, so that says more (A02-10).
  const lastFactor = (security?.enabled ? 1 : 0) + (security?.passkeys.length ?? 0) === 1;
  const askToRemove = (what: string, title: string, action: string, remove: () => void) => {
    if (!lastFactor || !security?.requiring.length) {
      ask({ title, detail: lastFactor ? "It is your only second factor: two-step verification is off after this." : `You can’t sign in with ${what} after this. Your other second factors keep working.`, action }, remove);
      return;
    }
    const names = security.requiring.join(", ");
    ask({ title: "Remove your only second factor?", detail: `${names} ${security.requiring.length === 1 ? "requires" : "require"} two-step verification. Without ${what} you can’t open ${security.requiring.length === 1 ? "it" : "them"} until you set up a factor again.`, action: "Remove anyway" }, remove);
  };
  // Recovery codes are shown once; leaving the page while they are shown asks first (A02-10).
  const showingCodes = recovery.length > 0;
  useEffect(() => showingCodes ? holdUnsaved(() => true) : undefined, [showingCodes]);
  const [passkeyForm, setPasskeyForm] = useState(0);
  const [renaming, setRenaming] = useState<string>();
  // Only the account's first second factor ends the other sessions (ADR 0120 §4), so only then does Account warn
  // and report it (A01-15, A02-12, A02-13).
  const firstFactor = security !== undefined && !security.enabled && security.passkeys.length === 0;
  // The button that was pressed is replaced by the next step, so focus follows it (A15-14, A15-17): into the code
  // field when enrollment starts, to the recovery codes once they appear, back to the authenticator button when
  // enrollment is cancelled, the codes are put away or the authenticator is disabled, to the passkey or session list
  // when the control pressed went away with what it removed. The fields are disabled while the action runs, so focus
  // moves once it has finished.
  const refocus = useRef<"totp-code" | "totp-setup" | "recovery-title" | "passkeys-title" | "sessions-title" | undefined>(undefined);
  useEffect(() => {
    if (account.busy || !refocus.current) return;
    const target = document.getElementById(refocus.current);
    if (target) {
      refocus.current = undefined;
      target.focus();
    }
  }, [enrollment, recovery, security, account.busy]);
  useEffect(() => {
    const request = new AbortController();
    const appearance = api.GET("/me/preferences", { signal: request.signal }).then((result) => data(result)).catch(() => undefined);
    void Promise.all([loadSecurity(request.signal), appearance]).then(([loaded, prefs]) => { setPreferences(prefs); setSecurity(loaded); }, (error: unknown) => {
      if (!request.signal.aborted) setLoadError({ error, busy: false });
    });
    return () => { request.abort(); };
  }, [attempt]);

  const others = security?.sessions.filter((session) => !session.current) ?? [];

  const signOut = () => {
    const leave = () => { action.run(async () => {
      const stay = leaveSession();
      try { check(await api.POST("/auth/logout")); } catch (error) { stay(); throw error; }
      location.replace("/login");
    }); };
    if (showingCodes) ask({ title: "Sign out without saving your recovery codes?", detail: "They are shown only now.", action: "Sign out" }, leave); else leave();
  };

  /** What the page is drawn from is here, or could not be read: until then it is its title and one loader. */
  const here = security !== undefined || loadError !== undefined;
  return <main className="account-page" id="main-content">
    {account.dialog}
    <div className="section-head">
      <a href={safeNext(new URLSearchParams(location.search).get("next"))} className="back">← Workspace</a>
      {here && <button type="button" className="secondary" disabled={action.busy} onClick={signOut}>Sign out</button>}
    </div>
    <h1>Account</h1>
    {here && <p>{user.displayName} · {user.email}{user.isInstanceAdmin && <> · <a href="/admin">Instance administration</a></>}</p>}
    <Alert>{action.error}</Alert>
    {notice && <p role="status" className="notice">{notice}</p>}
    {/* One loading state for the page, then every section at once (ADR 0185 §1, R01-1): a section that arrived late pushed the
        ones under it down. If the security settings cannot be read, the sections that do not need them still show. */}
    {!security && (loadError
      ? <LoadFailed what="Your security settings" error={loadError.error} busy={loadError.busy} onRetry={() => { setLoadError({ ...loadError, busy: true }); setAttempt((n) => n + 1); }} />
      : <PageLoading>Loading your account…</PageLoading>)}
    {(security ?? loadError) && <Appearance initial={preferences} />}
    {security && <Password user={user} onChanged={refresh} />}
    {security && <>
      <section className="panel" aria-labelledby="two-step-title">
        <h2 id="two-step-title">Two-step verification</h2>
        <p>{enrollment ? "Setting up your authenticator app…" : security.enabled ? "Authenticator enabled" : "Authenticator is off"}</p>
        {enrollment && <>
          <p>Scan this code with your authenticator app, or enter the setup key below, then verify a code.</p>
          <QrCode text={enrollment.uri} label="QR code for your authenticator app" />
          {/* Groups of four are easier to type over; the gaps are drawn, so a copied key has none (P01-014). */}
          <code className="one-time setup-key">{(enrollment.secret.match(/.{1,4}/gu) ?? []).map((group, at) => <span key={at}>{group}</span>)}</code>
          <div className="actions"><CopyButton text={enrollment.secret}>Copy setup key</CopyButton></div>
          <Form action={action} submit={(fields) => { action.run(() => totp(async () => {
            const codes = data(await api.POST("/me/totp/confirm", { body: { code: totpCode(val(fields, "code")) } }));
            setEnrollment(undefined);
            setRecovery(codes.recoveryCodes);
            refocus.current = "recovery-title";
            // The first factor ends the other sessions (ADR 0120); say so (A02-12).
            if (firstFactor) setNotice("Two-step verification is on. Any other sessions you had are signed out.");
            await refresh();
          })); }}>
            <Field id="totp-code" name="code" label="Verify authenticator code" {...sixDigits} />
            <FormError />
            <div className="actions">
              <button>Verify and enable</button>
              <button type="button" className="secondary" onClick={() => { refocus.current = "totp-setup"; setEnrollment(undefined); }}>Cancel enrollment</button>
            </div>
          </Form>
        </>}
        {recovery.length > 0 && <div className="notice">
          <h3 id="recovery-title" tabIndex={-1}>Recovery codes</h3>
          <p>Save these in a secure place now. Each code can be used once.</p>
          <ul className="codes">{recovery.map((code) => <li key={code}><code>{code}</code></li>)}</ul>
          <div className="actions">
            <CopyButton text={recovery.join("\n")}>Copy codes</CopyButton>
            <button type="button" className="secondary" onClick={() => { downloadCodes(recovery, user.email); }}>Download codes</button>
            <button type="button" className="secondary" onClick={() => { refocus.current = "totp-setup"; setRecovery([]); }}>I’ve saved my codes</button>
          </div>
        </div>}
        {!enrollment && !showingCodes && <>
          {/* Count and replace the recovery codes (A02-7, ADR 0102). */}
          {security.enabled && <p>{counted(security.recoveryLeft, "recovery code")} left.
            {security.recoveryLeft <= 3 && " Make new ones before you run out."} <span className="muted">Making new ones stops the current codes from working.</span></p>}
          <div className="actions">
            {security.enabled && <button type="button" className="secondary" disabled={action.busy} onClick={() => { action.run(() => totp(async () => {
              setRecovery(data(await api.POST("/me/recovery-codes")).recoveryCodes);
              refocus.current = "recovery-title";
              await refresh();
            })); }}>Make new recovery codes</button>}
            {security.enabled
              ? <button type="button" id="totp-setup" className="secondary danger" disabled={action.busy} onClick={() => {
                askToRemove("the authenticator", "Disable two-step verification with your authenticator?", "Disable authenticator", () => { action.run(() => totp(async () => {
                  check(await api.DELETE("/me/totp"));
                  refocus.current = "totp-setup";
                  setNotice("Two-step verification disabled.");
                  await refresh();
                })); });
              }}>Disable authenticator</button>
              : <button type="button" id="totp-setup" className="secondary" disabled={action.busy} onClick={() => { action.run(() => totp(async () => {
                const next = data(await api.POST("/me/totp"));
                refocus.current = "totp-code";
                setEnrollment({ secret: next.secret, uri: next.otpauthUri });
              })); }}>Set up authenticator</button>}
          </div>
          {firstFactor && <p className="muted">Turning it on signs you out of your other sessions.</p>}
        </>}
      </section>
      <section className="panel" aria-labelledby="passkeys-title">
        <h2 id="passkeys-title" tabIndex={-1}>Passkeys</h2>
        {security.passkeys.length === 0 ? <p>No passkeys registered.</p> : <ul className="records">
          {security.passkeys.map((key) => <li key={key.id}>
            <strong>{key.name || "Passkey"}</strong>
            <p className="muted">Added {formatDate(key.createdAt)} · {key.lastUsedAt ? `Last used ${formatDate(key.lastUsedAt)}` : "Not used yet"}</p>
            {/* A label only: no password needed (A02-7, ADR 0102). */}
            {renaming === key.id ? <Form action={action} submit={(fields) => { action.run(async () => {
              check(await api.PATCH("/me/passkeys/{passkey}", { params: { path: { passkey: key.id } }, body: { name: val(fields, "name") } }));
              setNotice("Passkey renamed.");
              await refresh();
              setRenaming(undefined);
              focusSoon(`rename-${key.id}`);
            }); }}>
              <Field name="name" label={`New name for ${key.name || "this passkey"}`} maxLength={100} defaultValue={key.name} autoFocus />
              <FormError />
              <div className="actions">
                <button>Save name</button>
                <button type="button" className="secondary" onClick={() => { setRenaming(undefined); focusSoon(`rename-${key.id}`); }}>Cancel</button>
              </div>
            </Form> : <div className="actions">
              <button type="button" id={`rename-${key.id}`} className="secondary" disabled={action.busy} onClick={() => { action.clear(); setRenaming(key.id); }}>Rename<span className="visually-hidden"> {key.name || "this passkey"}</span></button>
              <button type="button" className="secondary danger" disabled={action.busy} onClick={() => { askToRemove("this passkey", `Remove ${key.name || "this passkey"}?`, "Remove passkey", () => { action.run(async () => {
                check(await api.DELETE("/me/passkeys/{passkey}", { params: { path: { passkey: key.id } } }));
                refocus.current = "passkeys-title";
                setNotice("Passkey removed.");
                await refresh();
              }); }); }}>Remove passkey<span className="visually-hidden">: {key.name || "unnamed"}</span></button>
            </div>}
          </li>)}
        </ul>}
        {/* Keyed so a successful add empties the name (A02-6). */}
        {instance.passkeysAvailable && supportsPasskeys() ? <Form key={passkeyForm} action={action} submit={(fields) => { action.run(async () => {
          await registerPasskey(val(fields, "name"));
          setNotice(firstFactor ? "Passkey added. Any other sessions you had are signed out." : "Passkey added.");
          setPasskeyForm((n) => n + 1);
          await refresh();
        }); }}>
          <Field name="name" label="Passkey name" maxLength={100} />
          <FormError />
          <button className="secondary">Add passkey</button>
          {firstFactor && <p className="muted">Adding your first passkey signs you out of your other sessions.</p>}
        </Form> : <p>Passkey enrollment requires HTTPS and a browser with passkey support.</p>}
      </section>
      {instance.oidcProvider && <section className="panel" aria-labelledby="sso-title">
        <h2 id="sso-title">Single sign-on</h2>
        {security.sso.linked ? <>
          <p>Linked to {instance.oidcProvider}{security.sso.linkedAt && ` since ${formatDate(security.sso.linkedAt)}`}.
            If you did not link it, unlink it now and change your password.</p>
          <button type="button" className="secondary danger" disabled={action.busy} onClick={() => { action.run(async () => {
            check(await api.DELETE("/me/sso"));
            setNotice(`${instance.oidcProvider ?? "Single sign-on"} is unlinked.`);
            await refresh();
          }); }}>Unlink {instance.oidcProvider}</button>
        </> : <button type="button" className="secondary" disabled={action.busy} onClick={() => { action.run(async () => {
          // Linking leaves the page, where nothing can ask for the password: ask before.
          if ((data(await api.GET("/me")).recentAuthSeconds ?? 0) < 60) throw new ConfirmPassword();
          location.assign("/api/v4/auth/oidc/start?" + new URLSearchParams({ mode: "link", next: "/account" }).toString());
        }); }}>Link {instance.oidcProvider}</button>}
      </section>}
      <section className="panel" aria-labelledby="sessions-title">
        {/* One call ends them all at once (A01-8, ADR 0102); it stands in the section's head, in reach however long the list is. */}
        <div className="section-head">
          <h2 id="sessions-title" tabIndex={-1}>Sessions</h2>
          {others.length > 1 && <button className="secondary danger" disabled={action.busy} onClick={() => { action.run(async () => {
            const { revoked } = data(await api.POST("/me/sessions/revoke-others"));
            refocus.current = "sessions-title";
            setNotice(`Signed out of ${counted(revoked, "other session")}.`);
            await refresh();
          }); }}>Sign out all other sessions</button>}
        </div>
        <p className="muted">Times are shown in {timeZone()}.</p>
        <ul className="records" id="sessions-list">
          {/* This session first, the others as the server lists them: last active first (P01-012). */}
          {[...security.sessions.filter((session) => session.current), ...(allSessions ? others : others.slice(0, sessionsShown))].map((session) => <li key={session.id}>
            <div><strong>{sessionName(session)}</strong>
              {session.current && <> <span className="badge">This session</span></>}
              <p>Signed in {formatDateTime(session.createdAt)}{signInMethod[session.authMethod] && ` with ${signInMethod[session.authMethod] ?? ""}`}
                {!session.current && <> · Last active {formatDateTime(session.lastSeenAt)}</>}</p></div>
            {!session.current && <button className="secondary" disabled={action.busy} onClick={() => { action.run(async () => {
              check(await api.DELETE("/me/sessions/{session}", { params: { path: { session: session.id } } }));
              refocus.current = "sessions-title";
              setNotice("Session revoked.");
              await refresh();
            }); }}>Revoke session<span className="visually-hidden">: {sessionName(session)}, signed in {formatDateTime(session.createdAt)}</span></button>}
          </li>)}
        </ul>
        {others.length > sessionsShown && <button type="button" className="secondary" aria-expanded={allSessions} aria-controls="sessions-list"
          onClick={() => { setAllSessions(!allSessions); }}>{allSessions ? "Show fewer" : `Show all (${String(security.sessions.length)})`}</button>}
      </section>
      <APITokens workspaces={security.workspaces} />
    </>}
    {(security ?? loadError) && <>
      <YourWorkspaces user={user.id} initial={security?.workspaces} />
      <CreateWorkspace />
    </>}
  </main>;
}

/** Saves the recovery codes as a text file (A02-4). */
function downloadCodes(codes: string[], email: string) {
  const url = URL.createObjectURL(new Blob([`Schoty recovery codes for ${email}\nEach code works once.\n\n${codes.join("\n")}\n`], { type: "text/plain" }));
  const link = document.createElement("a");
  link.href = url;
  link.download = "schoty-recovery-codes.txt";
  link.click();
  setTimeout(() => { URL.revokeObjectURL(url); }, 60_000);
}

/** Account › Appearance: the accent color and display time zone, stored per account (ADRs 0059, 0095). */
function Appearance({ initial }: { initial: Preferences | undefined }) {
  const [own, setPrefs] = useState(initial);
  // The page's own read may arrive later, when its Try again succeeds.
  const prefs = own ?? initial;
  const [loadError, setLoadError] = useState<{ error: unknown; busy: boolean }>();
  const [attempt, setAttempt] = useState(0);
  const action = useAction();
  useEffect(() => {
    if (initial) return;
    const request = new AbortController();
    void api.GET("/me/preferences", { signal: request.signal }).then((result) => { setPrefs(data(result)); })
      .catch((error: unknown) => { if (!request.signal.aborted) setLoadError({ error, busy: false }); });
    return () => { request.abort(); };
  }, [initial, attempt]);
  // Shown at once; restored if the server refuses the change.
  const save = (change: components["schemas"]["UserPreferencesPatch"], previous = prefs) => {
    if (!prefs || !previous) return;
    setPrefs({ ...prefs, ...change });
    void action.run(async () => {
      try {
        const next = data(await api.PATCH("/me/preferences", { body: change }));
        setPrefs(next);
        showAccent(next.accent);
        setTimeZonePreference(next.timeZone);
      } catch (error) {
        setPrefs(previous);
        showAccent(previous.accent);
        throw error;
      }
    });
  };
  // Arrow keys pass through every accent on the way to one: each shows at once, and only the one they stop on is saved.
  const waiting = useRef<{ timer: number; before: Preferences; save: () => void }>(undefined);
  const pickAccent = (accent: Accent) => {
    if (!prefs) return;
    window.clearTimeout(waiting.current?.timer);
    const before = waiting.current?.before ?? prefs;
    setPrefs({ ...prefs, accent });
    showAccent(accent);
    const flush = () => { window.clearTimeout(waiting.current?.timer); waiting.current = undefined; if (accent !== before.accent) save({ accent }, before); };
    waiting.current = { timer: window.setTimeout(flush, 400), before, save: flush };
  };
  useEffect(() => () => { waiting.current?.save(); }, []);
  return <section className="panel" aria-labelledby="appearance-title">
    <h2 id="appearance-title">Appearance</h2>
    {prefs ? <>
      <fieldset className="accents" disabled={action.busy}>
        <legend>Accent color</legend>
        {(Object.keys(accents) as Accent[]).map((item) => <label key={item} className="check">
          <input type="radio" name="accent" value={item} checked={prefs.accent === item} onChange={() => { pickAccent(item); }} />
          <span className="swatch" aria-hidden="true" style={{ background: `light-dark(${accents[item].light.accent}, ${accents[item].dark.accent})` }} />{accents[item].label}
        </label>)}
      </fieldset>
      <TimeZoneSetting value={prefs.timeZone ?? null} disabled={action.busy} onChange={(timeZone) => { save({ timeZone }); }} />
    </> : !loadError ? <PageLoading>Loading appearance…</PageLoading>
      : <LoadFailed inline what="Your appearance settings" error={loadError.error} busy={loadError.busy} onRetry={() => { setLoadError({ ...loadError, busy: true }); setAttempt((n) => n + 1); }} />}
    <Alert>{action.error}</Alert>
  </section>;
}

type Preferences = components["schemas"]["UserPreferences"];

/**
 * The display time zone (ADR 0095): the device's own, or one IANA zone picked from a searchable
 * list. Every date-time in the app follows it at once; calendar dates never shift.
 */
function TimeZoneSetting({ value, disabled, onChange }: { value: string | null; disabled: boolean; onChange: (zone: string | null) => void }) {
  const device = deviceTimeZone();
  const [choosing, setChoosing] = useState(value !== null);
  const options = useMemo(() => timeZones().map((zone) => ({ id: zone, label: zoneLabel(zone), keywords: zoneAliases(zone).join(" ") })), []);
  return <fieldset className="time-zone" disabled={disabled}>
    <legend>Time zone</legend>
    <p className="muted">Dates and times are shown in this zone. Due and start dates stay on their day.</p>
    <label className="check"><input type="radio" name="time-zone" checked={!choosing} onChange={() => {
      setChoosing(false);
      if (value !== null) onChange(null);
    }} />Use this device&apos;s time zone ({device})</label>
    <label className="check"><input type="radio" name="time-zone" checked={choosing} onChange={() => { setChoosing(true); }} />Choose a time zone</label>
    {choosing && <Picker label="Search time zones" single options={options} selected={value === null ? [] : [value]} nameOf={(zone) => zone}
      onChange={([zone]) => {
        if (zone) onChange(zone);
        else { setChoosing(false); if (value !== null) onChange(null); }
      }} />}
    <p className="muted" aria-live="polite">Now: {formatDateTime(new Date(), { month: "short", day: "numeric", hour: "numeric", minute: "2-digit", timeZoneName: "short" }, value ?? device)}</p>
  </fieldset>;
}

/** Account › API tokens: personal tokens act as the account in one workspace. */
function APITokens({ workspaces }: { workspaces: Workspace[] }) {
  const [workspace, setWorkspace] = useState(workspaces[0]?.id ?? "");
  const load = useCallback(async () => data(await api.GET("/workspaces/{workspace}/me/api-tokens", { params: { path: { workspace } } })).items, [workspace]);
  const name = workspaces.find((item) => item.id === workspace)?.name ?? "";
  return <section className="panel" aria-labelledby="api-tokens-title">
    <h2 id="api-tokens-title">API tokens</h2>
    <p>A personal token acts as you in one workspace, limited to its scopes. It cannot change your account, and it changes workspace settings only with the scope for them.</p>
    {workspaces.length === 0 && <p className="notice">You are in no workspace yet. Join or <a href="#new-workspace">create one</a> to make a token for it.</p>}
    {workspaces.length > 1 && <label className="field"><span>Workspace</span>
      <select value={workspace} onChange={(event) => { setWorkspace(event.target.value); }}>
        {workspaces.map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}
      </select></label>}
    {workspace && <Tokens key={workspace} owner={name} personal load={load}
      create={async (body: TokenInput) => data(await api.POST("/workspaces/{workspace}/me/api-tokens", { params: { path: { workspace } }, body }))}
      revoke={async (token) => { check(await api.DELETE("/workspaces/{workspace}/me/api-tokens/{token}", { params: { path: { workspace, token } } })); }} />}
  </section>;
}
