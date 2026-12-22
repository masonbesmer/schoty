import { useEffect, useId, useRef, useState } from "react";
import { api, data, message, problemCode } from "./api.ts";
import { AuthFrame } from "./Auth.tsx";
import { Alert } from "./forms.tsx";
import { href } from "./route.ts";
import { runSeed, seedSizes, type SeedSize } from "./seed.ts";
import { Loading } from "./loading.tsx";

type Workspace = { id: string; name: string };

/**
 * The /seed page (ADR 0090), served only while SCHOTY_SEED_UI is on: it fills a workspace with a demo project through
 * the normal API as the signed-in user. Only workspaces where the user may create projects (owner or admin) are offered.
 * Nothing happens until Create demo data is pressed; Stop ends the run between steps; the log says what was made.
 */
export function Seed() {
  const id = useId();
  const [workspaces, setWorkspaces] = useState<Workspace[]>();
  const [error, setError] = useState("");
  const [workspace, setWorkspace] = useState("");
  const [name, setName] = useState("Demo project");
  const [key, setKey] = useState("DEMO");
  const [size, setSize] = useState<SeedSize>("medium");
  const [log, setLog] = useState<string[]>([]);
  const [running, setRunning] = useState(false);
  const [done, setDone] = useState<{ workspace: string; project: string }>();
  // Creating a project needs a recent sign-in; the server says so, and the page asks for the password once.
  const [needPassword, setNeedPassword] = useState(false);
  const [password, setPassword] = useState("");
  const stop = useRef(false);
  useEffect(() => {
    const request = new AbortController();
    void api.GET("/workspaces", { signal: request.signal }).then((result) => {
      const usable = data(result).items.filter((item) => item.role === "owner" || item.role === "admin");
      setWorkspaces(usable);
      setWorkspace((current) => current || usable[0]?.id || "");
    }, (problem: unknown) => { if (!request.signal.aborted) setError(message(problem)); });
    return () => { request.abort(); };
  }, []);
  const validKey = /^[A-Z][A-Z0-9]{1,9}$/u.test(key);
  return <AuthFrame title="Seed demo data">
    <p className="instruction">Creates a demo project with labels, milestones, issues of every type, priority and status, sub-issues, relations
      and comments, through the normal API as you. For dev and demo instances; nothing is removed.</p>
    <Alert>{error}</Alert>
    {workspaces && workspaces.length === 0 && <p>You are not an owner or admin of any workspace, so you cannot create projects here.</p>}
    {workspaces && workspaces.length > 0 && <form className="seed-form" onSubmit={(event) => {
      event.preventDefault();
      if (!validKey || running) return;
      stop.current = false;
      setRunning(true); setError(""); setDone(undefined); setLog([]);
      const append = (line: string) => { setLog((lines) => [...lines, line]); };
      const run = async () => {
        if (needPassword) {
          const confirmed = await api.POST("/auth/reauthenticate", { body: { password } });
          if (!confirmed.response.ok) throw new Error(confirmed.error?.title ?? "That password is not right.");
          setNeedPassword(false); setPassword("");
        }
        return runSeed({ workspace, name: name.trim() || "Demo project", key, size, log: append, stopped: () => stop.current });
      };
      run().then((result) => { if (!result.stopped) append("Done."); setDone({ workspace, project: result.project }); }, (problem: unknown) => {
        if (problemCode(problem) === "recent_auth_required") { setNeedPassword(true); setError("Creating a project needs your password again. Enter it and press Create demo data."); }
        else setError(message(problem));
      }).finally(() => { setRunning(false); });
    }}>
      <fieldset disabled={running}>
        <label className="field"><span>Workspace</span><select value={workspace} onChange={(event) => { setWorkspace(event.target.value); }}>
          {workspaces.map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}
        </select></label>
        <label className="field"><span>Project name</span><input value={name} maxLength={200} onChange={(event) => { setName(event.target.value); }} /></label>
        <label className="field"><span>Project key</span><input value={key} maxLength={10} aria-describedby={`${id}-key`} aria-invalid={!validKey}
          onChange={(event) => { setKey(event.target.value.toUpperCase()); }} /></label>
        <span id={`${id}-key`} className="hint">2–10 capital letters or digits, starting with a letter. If it is taken, a number is added.</span>
        <fieldset className="choices"><legend>Size</legend>
          {(Object.keys(seedSizes) as SeedSize[]).map((item) => <label key={item} className="check">
            <input type="radio" name="size" value={item} checked={size === item} onChange={() => { setSize(item); }} />{seedSizes[item].label}</label>)}
        </fieldset>
        {needPassword && <label className="field"><span>Your password</span><input type="password" autoComplete="current-password" required value={password}
          onChange={(event) => { setPassword(event.target.value); }} /></label>}
      </fieldset>
      <div className="actions">
        <button type="submit" disabled={running || !validKey}>{running ? "Creating…" : "Create demo data"}</button>
        {running && <button type="button" className="secondary" onClick={() => { stop.current = true; }}>Stop</button>}
      </div>
    </form>}
    {!workspaces && !error && <Loading>Loading workspaces…</Loading>}
    {log.length > 0 && <ol className="seed-log" role="log" aria-label="Progress">{log.map((line, at) => <li key={at}>{line}</li>)}</ol>}
    {workspaces && !done && !running && <p className="auth-links"><a href="/">Back to Schoty</a></p>}
    {done && <p><a href={href({ workspace: done.workspace, project: done.project })}>Open the demo project</a></p>}
  </AuthFrame>;
}
