import { useEffect, useId, useRef, useState } from "react";
import { useAdminAction } from "./admin/common.tsx";
import { api, data, message } from "./api.ts";
import { AuthFrame } from "./Auth.tsx";
import { Alert, Form, FormError } from "./forms.tsx";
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
  // Creating a project needs a recent sign-in: the shared dialog asks for the password and the run goes on by itself (P27-025).
  const action = useAdminAction();
  const running = action.busy;
  const [done, setDone] = useState<{ workspace: string; project: string }>();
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
    {action.dialog}
    {workspaces && workspaces.length > 0 && <Form className="seed-form" action={action} fieldset={false} submit={() => {
      if (running) return;
      if (!validKey) { action.fail("Use 2–10 capital letters or digits for the key, starting with a letter.", "key"); return; }
      stop.current = false;
      setDone(undefined); setLog([]);
      const append = (line: string) => { setLog((lines) => [...lines, line]); };
      action.run(async () => {
        const result = await runSeed({ workspace, name: name.trim() || "Demo project", key, size, log: append, stopped: () => stop.current });
        if (!result.stopped) append("Done.");
        setDone({ workspace, project: result.project });
      });
    }}>
      <fieldset disabled={running}>
        <label className="field"><span>Workspace</span><select value={workspace} onChange={(event) => { setWorkspace(event.target.value); }}>
          {workspaces.map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}
        </select></label>
        <label className="field"><span>Project name</span><input value={name} maxLength={200} onChange={(event) => { setName(event.target.value); }} /></label>
        <label className="field"><span>Project key</span><input name="key" value={key} maxLength={10} aria-describedby={`${id}-key`}
          onChange={(event) => { setKey(event.target.value.toUpperCase()); }} /></label>
        <span id={`${id}-key`} className="hint">2–10 capital letters or digits, starting with a letter. If it is taken, a number is added.</span>
        <fieldset className="choices"><legend>Size</legend>
          {(Object.keys(seedSizes) as SeedSize[]).map((item) => <label key={item} className="check">
            <input type="radio" name="size" value={item} checked={size === item} onChange={() => { setSize(item); }} />{seedSizes[item].label}</label>)}
        </fieldset>
        <FormError />
      </fieldset>
      <div className="actions">
        <button type="submit" disabled={running}>{running ? "Creating…" : "Create demo data"}</button>
        {running && <button type="button" className="secondary" onClick={() => { stop.current = true; }}>Stop</button>}
      </div>
    </Form>}
    {!workspaces && !error && <Loading>Loading workspaces…</Loading>}
    {log.length > 0 && <ol className="seed-log" role="log" aria-label="Progress">{log.map((line, at) => <li key={at}>{line}</li>)}</ol>}
    {workspaces && !done && !running && <p className="auth-links"><a href="/">Back to Schoty</a></p>}
    {done && <p><a href={href({ workspace: done.workspace, project: done.project })}>Open the demo project</a></p>}
  </AuthFrame>;
}
