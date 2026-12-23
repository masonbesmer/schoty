import { useEffect, useId, useRef, useState } from "react";
import { useAdminAction } from "./admin/common.tsx";
import { api, data, message, pages } from "./api.ts";
import { AuthFrame } from "./Auth.tsx";
import { Alert, Form, FormError } from "./forms.tsx";
import { issueCount } from "./naming.ts";
import { href } from "./route.ts";
import { runSeed, seedSizes, suggestDemo, type SeedResult, type SeedSize } from "./seed.ts";
import { Loading } from "./loading.tsx";

type Workspace = { id: string; name: string };
type Project = { key: string; name: string };

/** What to say when a run did not make all it set out to; undefined when it did or when the person stopped it (P27-020, P27-026). */
function shortfall({ failure, missing, planned, stopped }: SeedResult): string | undefined {
  if (failure) return `The run was cut off with ${missing === planned ? "no issues" : issueCount(planned - missing)} created. ${failure}`;
  if (stopped || missing === 0) return undefined;
  return missing === planned ? "The server refused every issue, so the project is empty. The log says why."
    : `${String(missing)} of ${issueCount(planned)} could not be created. The log says why.`;
}

/** The progress log: follows its newest line unless the person scrolled up in it, and comes into view when a run starts (P27-024). */
function Log({ lines }: { lines: string[] }) {
  const ref = useRef<HTMLOListElement>(null);
  const follow = useRef(true);
  useEffect(() => { ref.current?.scrollIntoView({ block: "nearest" }); }, []);
  useEffect(() => { if (ref.current && follow.current) ref.current.scrollTop = ref.current.scrollHeight; }, [lines]);
  return <ol ref={ref} className="seed-log" role="log" aria-label="Progress" tabIndex={0} onScroll={(event) => {
    const { scrollTop, scrollHeight, clientHeight } = event.currentTarget;
    follow.current = scrollHeight - scrollTop - clientHeight < 24;
  }}>{lines.map((line, at) => <li key={at}>{line}</li>)}</ol>;
}

/**
 * The /seed page (ADR 0090), served only while SCHOTY_SEED_UI is on: it fills a workspace with a demo project through
 * the normal API as the signed-in user. Only workspaces where the user may create projects (owner or admin) are offered.
 * Nothing happens until Create demo data is pressed; Stop ends the run between steps; the log says what was made.
 */
export function Seed() {
  const id = useId();
  const [workspaces, setWorkspaces] = useState<Workspace[]>();
  const [error, setError] = useState("");
  // Nothing is chosen for the person when there is a choice: a run writes up to 96 issues (P27-009).
  const [workspace, setWorkspace] = useState("");
  const [projects, setProjects] = useState<Project[]>([]);
  // Key and name follow the suggestion for the workspace until the person edits them.
  const [ownKey, setOwnKey] = useState<string>();
  const [ownName, setOwnName] = useState<string>();
  const taken = new Set(projects.map((project) => project.key));
  const suggested = suggestDemo(taken, ownKey);
  const key = suggested.key;
  const name = ownName ?? suggested.name;
  const [size, setSize] = useState<SeedSize>("medium");
  const [log, setLog] = useState<string[]>([]);
  // Creating a project needs a recent sign-in: the shared dialog asks for the password and the run goes on by itself (P27-025).
  const action = useAdminAction();
  // Set at once, not with the next render, so that two submits in a row start one run (P27-028).
  const started = useRef(false);
  const running = action.busy;
  const [done, setDone] = useState<SeedResult & { workspace: string }>();
  const stop = useRef(false);
  useEffect(() => {
    const request = new AbortController();
    void api.GET("/workspaces", { signal: request.signal }).then((result) => {
      const usable = data(result).items.filter((item) => item.role === "owner" || item.role === "admin");
      setWorkspaces(usable);
      setWorkspace((current) => current || (usable.length === 1 ? usable[0]?.id ?? "" : ""));
    }, (problem: unknown) => { if (!request.signal.aborted) setError(message(problem)); });
    return () => { request.abort(); };
  }, []);
  useEffect(() => {
    if (!workspace) return;
    const request = new AbortController();
    // Only for the suggestions; a key they miss (a deleted project's) still gets a number when the project is created.
    void pages(async (cursor) => data(await api.GET("/workspaces/{workspace}/projects", { params: { path: { workspace }, query: cursor ? { cursor } : {} }, signal: request.signal })))
      .then(setProjects, () => undefined);
    return () => { request.abort(); };
  }, [workspace, done]);
  // A run ends with the page, so leaving it asks first (P27-023).
  useEffect(() => {
    if (!running) return;
    const warn = (event: BeforeUnloadEvent) => { event.preventDefault(); };
    addEventListener("beforeunload", warn);
    return () => { removeEventListener("beforeunload", warn); };
  }, [running]);
  const validKey = /^[A-Z][A-Z0-9]{1,9}$/u.test(key);
  const demos = projects.filter((project) => /^demo\b/iu.test(project.name)).length;
  return <AuthFrame title="Seed demo data">
    <p className="instruction">Creates a demo project with labels, milestones, issues of every type, priority and status, sub-issues, relations,
      comments and a dashboard, through the normal API as you. For dev and demo instances; nothing is removed.</p>
    <Alert>{error}</Alert>
    {workspaces && workspaces.length === 0 && <p>You are not an owner or admin of any workspace, so you cannot create projects here.</p>}
    {action.dialog}
    {workspaces && workspaces.length > 0 && <Form className="seed-form" action={action} fieldset={false} submit={() => {
      if (running || started.current) return;
      if (!validKey) { action.fail("Use 2 to 10 capital letters or digits for the key, starting with a letter.", "key"); return; }
      started.current = true;
      stop.current = false;
      setDone(undefined); setLog([]);
      const append = (line: string) => { setLog((lines) => [...lines, line]); };
      action.run(async () => {
        started.current = true;
        try {
          const result = await runSeed({ workspace, name: name.trim() || suggested.name, key, size, log: append, stopped: () => stop.current });
          if (!result.stopped && !result.failure) append("Done.");
          setDone({ ...result, workspace });
          setOwnKey(undefined); setOwnName(undefined);
        } finally { started.current = false; }
      });
    }}>
      <fieldset disabled={running}>
        <label className="field"><span>Workspace</span><select value={workspace} required onChange={(event) => { setProjects([]); setWorkspace(event.target.value); }}>
          {workspaces.length > 1 && <option value="" disabled>Choose a workspace…</option>}
          {workspaces.map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}
        </select></label>
        {demos > 0 && <p className="hint">This workspace already has {demos === 1 ? "a demo project" : `${String(demos)} demo projects`}; a run adds another one.</p>}
        <label className="field"><span>Project name</span><input value={name} maxLength={200} onChange={(event) => { setOwnName(event.target.value || undefined); }} /></label>
        <label className="field"><span>Project key</span><input name="key" value={key} maxLength={10} aria-describedby={`${id}-key`}
          onChange={(event) => { setOwnKey(event.target.value.toUpperCase()); }} /></label>
        <span id={`${id}-key`} className="hint">2 to 10 capital letters or digits, starting with a letter. If it is taken, a number is added.</span>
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
    {log.length > 0 && <Log lines={log} />}
    {workspaces && !done && !running && <p className="auth-links"><a href="/">Back to Schoty</a></p>}
    {done && <Alert>{shortfall(done)}</Alert>}
    {done && <p><a href={href({ workspace: done.workspace, project: done.project })}>Open the demo project ({done.key})</a></p>}
  </AuthFrame>;
}
