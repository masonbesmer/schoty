import { Suspense, useEffect, useState } from "react";
import { AuthFrame, Consent, Invite, Login, Reset, Setup, type Instance, type Me } from "./Auth.tsx";
import { SessionEnded, Shell, ShellOutline } from "./Shell.tsx";
import { useSessionEnded } from "./session.ts";
import { Confirmer } from "./confirm.tsx";
import { Announcer } from "./announce.tsx";
import { api, check, data, message, safeNext } from "./api.ts";
import { Alert } from "./forms.tsx";
import { applyAccent, cachedAccent, showAccent } from "./accent.ts";
import { setTimeZonePreference, useTimeZone } from "./time.ts";
import { booting, PageLoading } from "./loading.tsx";
import { lazyComponent } from "./chunk.tsx";

// Signed-in pages other than the workspace load when opened (ADR 0164).
const Account = lazyComponent(() => import("./Account.tsx").then((m) => m.Account));
const InstanceAdmin = lazyComponent(() => import("./InstanceAdmin.tsx").then((m) => m.InstanceAdmin));
const Seed = lazyComponent(() => import("./Seed.tsx").then((m) => m.Seed));

/** The signed-in pages in a page column of their own: their title and column stand from the first frame (R11-7). */
const columnPages: Partial<Record<string, { title: string; preload: () => Promise<boolean>; className: string }>> = {
  "/account": { title: "Account", preload: Account.preload, className: "account-page" },
  "/admin": { title: "Instance administration", preload: InstanceAdmin.preload, className: "account-page wide" },
};

/** What an address other than the workspace shows until its page is here: that page's own frame, or the signed-out card. */
function Waiting({ path }: { path: string }) {
  const page = columnPages[path];
  return page ? <main className={page.className} id="main-content"><a href={safeNext(new URLSearchParams(location.search).get("next"))} className="back">← Workspace</a><h1>{page.title}</h1>
    <PageLoading shape="form">{booting}</PageLoading></main>
    : <AuthFrame title="Schoty"><PageLoading shape="form" rows={2}>{booting}</PageLoading></AuthFrame>;
}

type Context = { instance: Instance; user?: Me | undefined; mfaPending: boolean };

export function App() {
  const [context, setContext] = useState<Context>();
  const [error, setError] = useState("");
  const [retry, setRetry] = useState(0);
  // "/account/" is "/account": a trailing slash names the same page (P02-017).
  const path = location.pathname.replace(/(?<=.)\/+$/u, "");
  const ended = useSessionEnded();
  // Every date-time is formatted in this zone (ADR 0095); a change re-renders the whole tree.
  useTimeZone();
  useEffect(() => {
    const request = new AbortController();
    // The accent and time zone come with them, so the first page is drawn in them. They are cosmetic: without them it keeps
    // the ones this device last used.
    // `optional`: being signed out is no error here, so it is not one in the browser's console either (P01-023).
    const maybe = { signal: request.signal, params: { query: { optional: true } } };
    void Promise.all([api.GET("/instance", { signal: request.signal }), api.GET("/me", maybe), api.GET("/me/preferences", maybe).catch(() => undefined)])
      .then(([instance, current, prefs]) => {
        if (request.signal.aborted) return;
        if (current.response.status !== 401) check(current);
        if (prefs?.data) {
          showAccent(prefs.data.accent);
          setTimeZonePreference(prefs.data.timeZone);
        } else applyAccent(cachedAccent() ?? "blue");
        setContext({ instance: data(instance), user: current.data, mfaPending: current.error?.code === "mfa_required" });
      }).catch((reason: unknown) => { if (!request.signal.aborted) setError(message(reason)); });
    return () => { request.abort(); };
  }, [retry]);

  // Its code is asked for beside the session, not after it (R11-7).
  useEffect(() => { void columnPages[path]?.preload(); }, [path]);
  const redirect = context ? routeRedirect(context, path) : undefined;
  useEffect(() => { if (redirect) location.replace(redirect); }, [redirect]);
  useEffect(() => {
    const refreshOnRestore = (event: PageTransitionEvent) => { if (event.persisted) location.reload(); };
    window.addEventListener("pageshow", refreshOnRestore);
    return () => { window.removeEventListener("pageshow", refreshOnRestore); };
  }, []);
  let view;
  if (error) view = <AuthFrame title="Schoty unavailable"><Alert>{error}</Alert>
    <button type="button" className="secondary" onClick={() => { setError(""); setRetry(retry + 1); }}>Try again</button></AuthFrame>;
  // The workspace page (the usual first page) keeps its shape from the first paint (ADR 0164); Account and administration keep theirs, other pages are cards (Waiting).
  // A data request answered "sign in required": the whole tab says so, whatever page it shows (P01-004), with its data and event
  // stream gone, instead of an alert on every panel under a "Live" badge (A01-1, A09-3).
  else if (ended && context?.user && signedInPaths.has(path)) view = <SessionEnded />;
  // Every stage before the page itself says what index.html already says, so the words do not change under the spinner (R01-4).
  else if (!context && path === "/") view = <ShellOutline />;
  else if (!context || redirect) view = <Waiting path={path} />;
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
      case "/seed": view = instance.seedUiEnabled ? user && <Seed /> : <NotFound />; break;
      case "/": view = user && <Shell user={user} version={instance.version} />; break;
      default: view = <NotFound />;
    }
  }
  return <><a className="skip" href="#main-content">Skip to content</a>
    {/* The workspace shell has its own; the other pages announce too (/account and /admin have Undo toasts: Tesler's law, Flow). */}
    <Suspense fallback={<Waiting path={path} />}>{view}</Suspense><Confirmer />{path !== "/" && <Announcer quiet />}</>;
}

/** An address that is no page (P02-017): what happened in plain words and the way on, not a dead end (Flow, peak-end rule). */
const NotFound = () => <AuthFrame title="Page not found">
  <p>There is no page at this address. The link may be old or mistyped.</p>
  <p><a className="button" href="/">Back to Schoty</a></p>
</AuthFrame>;

const signedInPaths = new Set(["/", "/account", "/admin", "/authorize", "/seed"]);
const paths = new Set([...signedInPaths, "/setup", "/login", "/invite", "/reset"]);

function routeRedirect({ instance, user, mfaPending }: Context, path: string) {
  if (instance.setupRequired) return path === "/setup" ? undefined : "/setup";
  // An address that is no page says so, signed in or not (P02-017).
  if (!paths.has(path)) return undefined;
  if (path === "/setup") return user ? "/" : "/login?notice=set-up";
  if (path === "/login") {
    const params = new URLSearchParams(location.search);
    return user && !params.has("error") ? safeNext(params.get("next")) : undefined;
  }
  if (!user && path !== "/invite" && path !== "/reset") {
    return "/login?" + new URLSearchParams({ next: safeNext(path + location.search), ...(mfaPending && { mfa: "1" }) }).toString();
  }
  return undefined;
}
