import { Suspense, useEffect, useState } from "react";
import { AuthFrame, Consent, Invite, Login, Reset, Setup, type Instance, type Me } from "./Auth.tsx";
import { Shell, ShellOutline } from "./Shell.tsx";
import { Confirmer } from "./confirm.tsx";
import { api, data, message, safeNext } from "./api.ts";
import { Alert } from "./forms.tsx";
import { showAccent } from "./accent.ts";
import { setTimeZonePreference, useTimeZone } from "./time.ts";
import { Loading } from "./loading.tsx";
import { lazyComponent } from "./chunk.tsx";

// Signed-in pages other than the workspace load when opened (ADR 0164).
const Account = lazyComponent(() => import("./Account.tsx").then((m) => m.Account));
const InstanceAdmin = lazyComponent(() => import("./InstanceAdmin.tsx").then((m) => m.InstanceAdmin));
const Seed = lazyComponent(() => import("./Seed.tsx").then((m) => m.Seed));

type Context = { instance: Instance; user?: Me | undefined; mfaPending: boolean };

export function App() {
  const [context, setContext] = useState<Context>();
  const [error, setError] = useState("");
  const [retry, setRetry] = useState(0);
  const path = location.pathname;
  // Every date-time is formatted in this zone (ADR 0095); a change re-renders the whole tree.
  useTimeZone();
  useEffect(() => {
    const request = new AbortController();
    void Promise.all([api.GET("/instance", { signal: request.signal }), api.GET("/me", { signal: request.signal })])
      .then(([instance, current]) => {
        if (request.signal.aborted) return;
        if (current.response.status !== 401) data(current);
        setContext({ instance: data(instance), user: current.data, mfaPending: current.error?.code === "mfa_required" });
      }).catch((reason: unknown) => { if (!request.signal.aborted) setError(message(reason)); });
    return () => { request.abort(); };
  }, [retry]);

  const signedIn = Boolean(context?.user);
  useEffect(() => {
    if (!signedIn) return;
    const request = new AbortController();
    // Accent and time zone are cosmetic: without them the page keeps the cached or default ones.
    void api.GET("/me/preferences", { signal: request.signal }).then(({ data: prefs }) => {
      if (!prefs) return;
      showAccent(prefs.accent);
      setTimeZonePreference(prefs.timeZone);
    }, () => undefined);
    return () => { request.abort(); };
  }, [signedIn]);

  const redirect = context ? routeRedirect(context, path) : undefined;
  useEffect(() => { if (redirect) location.replace(redirect); }, [redirect]);
  useEffect(() => {
    const refreshOnRestore = (event: PageTransitionEvent) => { if (event.persisted) location.reload(); };
    window.addEventListener("pageshow", refreshOnRestore);
    return () => { window.removeEventListener("pageshow", refreshOnRestore); };
  }, []);
  let view;
  if (error) view = <AuthFrame title="Schoty unavailable"><Alert>{error}</Alert>
    <button onClick={() => { setError(""); setRetry(retry + 1); }}>Retry</button></AuthFrame>;
  // The workspace page (the usual first page) keeps its shape from the first paint (ADR 0164); other pages are cards.
  else if (!context && path === "/") view = <ShellOutline label="Connecting…" />;
  else if (!context || redirect) view = <AuthFrame title="Schoty"><Loading>Connecting…</Loading></AuthFrame>;
  else {
    const { instance, user, mfaPending } = context;
    switch (path) {
      case "/setup": view = <Setup instance={instance} />; break;
      case "/login": view = <Login instance={instance} user={user} mfaPending={mfaPending} />; break;
      case "/invite": view = <Invite user={user} />; break;
      case "/reset": view = <Reset />; break;
      case "/authorize": view = user && <Consent user={user} />; break;
      case "/account": view = user && <Account instance={instance} user={user} />; break;
      case "/admin": view = user && <InstanceAdmin user={user} />; break;
      // Demo data (ADR 0090): only while the instance serves it (the server answers 404 for /seed otherwise).
      case "/seed": view = instance.seedUiEnabled ? user && <Seed /> : <AuthFrame title="Page not found"><a href="/">Back to Schoty</a></AuthFrame>; break;
      case "/": view = user && <Shell user={user} />; break;
      default: view = <AuthFrame title="Page not found"><a href="/">Back to Schoty</a></AuthFrame>;
    }
  }
  return <><a className="skip" href="#main-content">Skip to content</a>
    <Suspense fallback={<AuthFrame title="Schoty"><Loading>Loading…</Loading></AuthFrame>}>{view}</Suspense><Confirmer /></>;
}

function routeRedirect({ instance, user, mfaPending }: Context, path: string) {
  if (instance.setupRequired) return path === "/setup" ? undefined : "/setup";
  if (path === "/setup") return "/";
  if (path === "/login") {
    const params = new URLSearchParams(location.search);
    return user && !params.has("error") ? safeNext(params.get("next")) : undefined;
  }
  if (!user && path !== "/invite" && path !== "/reset") {
    return "/login?" + new URLSearchParams({ next: safeNext(path + location.search), ...(mfaPending && { mfa: "1" }) }).toString();
  }
  return undefined;
}
