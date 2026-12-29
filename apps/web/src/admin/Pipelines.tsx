import type { components } from "@schoty/sdk";
import { useQuery } from "@tanstack/react-query";
import { useCallback, useEffect, useRef, useState } from "react";
import { usePipelines, type Pipeline } from "../agents.ts";
import { api, data, versionTag } from "../api.ts";
import { Alert, Form, FormError } from "../forms.tsx";
import { StageGraph } from "../StageGraph.tsx";
import { useKey, useRefresh, useScope, type Project } from "../issues.ts";
import { ask } from "../confirm.tsx";
import { announce } from "../announce.tsx";
import { may } from "../may.ts";
import { Behind } from "../Conflict.tsx";
import { useEdits } from "../edits.ts";
import { useLeaveGuard } from "../leave.ts";
import { useRoute } from "../route.ts";
import { useAdminAction } from "./common.tsx";
import { Marker } from "../ux/Marker.tsx";
import { changeStage, removeStage } from "./stages.ts";
import { formatDateTime } from "../time.ts";
import { LoadFailed } from "../LoadFailed.tsx";
import { Loading, PageLoading } from "../loading.tsx";
import { focusSoon } from "../focus.ts";
import { EmptyState } from "../EmptyState.tsx";
import { parseNumber } from "../ux/forgiving.ts";
import { SearchSelect } from "../ux/SearchSelect.tsx";

type Definition = components["schemas"]["PipelineDefinition"];
type Stage = components["schemas"]["PipelineStage"];
type OutputType = components["schemas"]["PipelineStageOutput"]["type"];

const issueInputs = ["issue.title", "issue.description", "issue.key"];
const outputTypes: OutputType[] = ["string", "url", "pull_request"];
/** Output types and issue inputs in words, not their stored names (cognitive load, mental model). */
const outputLabel: Record<OutputType, string> = { string: "Text", url: "Link", pull_request: "Pull request" };
const issueInputLabel: Record<string, string> = { "issue.title": "Issue title", "issue.description": "Issue description", "issue.key": "Issue key" };

/** An input's source as a choice: the issue's own text, or "‹output› of ‹stage›". */
export function sourceOption(source: string, stages: readonly Pick<Stage, "id" | "name">[]) {
  const own = issueInputLabel[source];
  if (own) return { value: source, label: own, group: "This issue" };
  const at = source.indexOf(".");
  const stage = stages.find((item) => item.id === source.slice(0, at));
  return { value: source, label: `${source.slice(at + 1)} of ${stage?.name || source.slice(0, at)}`, group: "Other stages", ...(!stage && { hint: "no such stage" }) };
}

/** A stage id made strict: lower case, words joined by "-", starting with a letter, at most 32 characters. */
export const stageId = (typed: string) => typed.trim().toLowerCase().replace(/[^a-z0-9_-]+/gu, "-").replace(/^[^a-z]+/u, "").slice(0, 32).replace(/-+$/u, "");

/** A whole number typed as people write it ("3,600"): kept as typed while it is not one, and held to min and max (Postel's law). */
function Count({ value, min, max, onChange }: { value: number; min: number; max: number; onChange: (value: number) => void }) {
  const [typed, setTyped] = useState<string>();
  const read = (text: string) => { const number = parseNumber(text); return number === undefined ? undefined : Math.round(number); };
  const number = typed === undefined ? value : read(typed);
  const problem = number === undefined ? `Use a whole number from ${String(min)} to ${String(max)}.` : number < min || number > max ? `Use ${String(min)} to ${String(max)}.` : "";
  return <>
    <input type="text" inputMode="numeric" autoComplete="off" value={typed ?? String(value)} aria-invalid={typed !== undefined && problem ? true : undefined}
      onChange={(e) => { setTyped(e.target.value); const next = read(e.target.value); if (next !== undefined && next >= min && next <= max) onChange(next); }}
      onBlur={() => { if (!problem) setTyped(undefined); }} />
    {typed !== undefined && problem && <span className="notice error at-field">{problem}</span>}
  </>;
}

const newStage = (stages: Stage[]): Stage => {
  let n = stages.length + 1;
  while (stages.some((s) => s.id === `stage${String(n)}`)) n++;
  return { id: `stage${String(n)}`, name: `Stage ${String(n)}`, capability: "coding", needs: [], timeoutSeconds: 3600, approval: false, retries: 0, inputs: [], outputs: [] };
};

/**
 * Project settings › Pipelines (ADR 0046): managers edit drafts and publish immutable versions. Contributors only pick a
 * published pipeline when they run an agent, so they get no page for them (P19-008). An archived project's are read-only.
 */
export function Pipelines({ project }: { project: Project }) {
  const { workspace } = useScope();
  const { manage, configure } = may(project);
  const pipelines = usePipelines(project.id, manage);
  const refresh = useRefresh();
  const action = useAdminAction();
  const [selected, setSelected] = useState<string>();
  // Whether the open pipeline has edits: opening another one would drop them.
  const unsaved = useRef(false);
  const onDirty = useCallback((dirty: boolean) => { unsaved.current = dirty; }, []);
  const show = (id: string) => {
    if (id === selected) { focusSoon("pipeline-editor-title"); return; }
    // The editor opens under the list, from its heading, as a rule's does (R07-13).
    const go = () => { setSelected(id); focusSoon("pipeline-editor-title"); };
    if (unsaved.current) ask({ ...leaving, action: "Discard" }, () => { unsaved.current = false; go(); }); else go();
  };
  if (!manage) return null;
  const current = pipelines.data?.find((p) => p.id === selected);
  return <section className="panel" aria-labelledby="pipelines-title">
    {action.dialog}
    <h3 id="pipelines-title">Pipelines</h3>
    <p className="muted">A pipeline is a graph of stages an agent works through on an issue. Runs use a published version; editing the draft never changes it.</p>
    <Alert>{action.error}</Alert>
    {pipelines.error && <LoadFailed what="The pipelines" error={pipelines.error} busy={pipelines.isFetching} onRetry={() => pipelines.refetch()} />}
    {pipelines.isPending && <PageLoading shape="list" rows={2}>Loading pipelines…</PageLoading>}
    {pipelines.data && <>
    {pipelines.data.length > 0 && <ul className="records">{pipelines.data.map((p) => <li key={p.id} className="trash-row opens">
      <span>{p.name} <span className="muted">{p.publishedVersion ? `version ${String(p.publishedVersion)}` : "not published"}</span></span>
      <button className="quiet" aria-current={p.id === selected ? "true" : undefined} onClick={() => { show(p.id); }}>
        {configure ? "Edit" : "View"}<span className="visually-hidden"> {p.name}</span></button>
    </li>)}</ul>}
    {pipelines.data.length === 0 && <EmptyState icon="agents" title="No pipelines yet.">{configure ? "Name one below; it starts with one coding stage you can build on." : "A project manager can make one."}</EmptyState>}
    {current && <PipelineEditor key={current.id} project={project} pipeline={current} editable={configure} onDirty={onDirty} />}
    {configure && <Form className="inline-form" action={action} fieldset={false} submit={(fields, form) => {
      const name = fields.get("name");
      action.run(async () => {
        const created = data(await api.POST("/workspaces/{workspace}/projects/{project}/pipelines", {
          params: { path: { workspace, project: project.id } },
          body: { name: typeof name === "string" ? name.trim() : "", draft: { schemaVersion: 1, stages: [newStage([])] } },
        }));
        form.reset();
        await refresh();
        show(created.id);
      });
    }}>
      <label className="field"><span>New pipeline name</span><input name="name" required maxLength={100} /></label>
      <FormError />
      <button type="submit" className="secondary" disabled={action.busy}>Create pipeline</button>
    </Form>}
    </>}
  </section>;
}

const leaving = { title: "Discard the changes to this pipeline?", detail: "The pipeline has changes that are not saved in its draft." };

function PipelineEditor({ project, pipeline, editable, onDirty }: { project: Project; pipeline: Pipeline; editable: boolean; onDirty: (dirty: boolean) => void }) {
  const { workspace } = useScope();
  const refresh = useRefresh();
  const action = useAdminAction();
  // The edits stay over refetches of the pipeline and the project (P19-001).
  const edits = useEdits(pipeline.version, { name: pipeline.name, def: pipeline.draft });
  const { name, def } = edits.value;
  const setName = (value: string) => { edits.set((now) => ({ ...now, name: value })); };
  const setDef = (value: Definition) => { edits.set((now) => ({ ...now, def: value })); };
  const path = { workspace, project: project.id, pipeline: pipeline.id };
  const versions = useQuery({
    queryKey: useKey()("pipeline-versions", pipeline.id, pipeline.publishedVersion),
    queryFn: async ({ signal }) => data(await api.GET("/workspaces/{workspace}/projects/{project}/pipelines/{pipeline}/versions", { params: { path }, signal })).items,
  });
  const { dirty } = edits;
  // Publishing a draft that is already live would only make the same version again (P19-007).
  const unchanged = !dirty && pipeline.published !== undefined && JSON.stringify(pipeline.draft) === JSON.stringify(pipeline.published);
  // The one filled button is what comes next: saving what was typed, then publishing what is saved.
  const publish = !dirty && !unchanged && pipeline.draftProblems.length === 0;
  useEffect(() => { onDirty(dirty); return () => { onDirty(false); }; }, [dirty, onDirty]);
  const route = useRoute();
  useLeaveGuard(dirty, leaving, (to) => to.workspace === route.workspace && to.settings === route.settings && to.item === route.item);
  const setStage = (i: number, stage: Stage) => { setDef({ ...def, stages: changeStage(def.stages, i, stage) }); };
  /** The saved pipeline; undefined when someone else saved first, which the notice then says. */
  const save = async (version = edits.version) => {
    const result = await api.PUT("/workspaces/{workspace}/projects/{project}/pipelines/{pipeline}", {
      params: { path, header: { "If-Match": versionTag(version) } }, body: { name: name.trim(), draft: def },
    });
    if (result.response.status === 412) { await refresh(); edits.refused(version, "This pipeline"); return undefined; }
    const saved = data(result);
    edits.saved(saved.version, { name: saved.name, def: saved.draft });
    return saved;
  };

  return <section className="editor-frame" aria-labelledby="pipeline-editor-title">
    {action.dialog}
    <h4 id="pipeline-editor-title">{editable ? "Edit" : "View"} {pipeline.name}</h4>
    <Alert>{action.error}</Alert>
    {/* Looks like the problem it is, as in Automations: icon, tint and words (selective attention). */}
    {pipeline.draftProblems.length > 0 && <div className="notice error" role="status"><p>Fix these before publishing:</p>
      <ul>{pipeline.draftProblems.map((p, i) => <li key={i}>{p.message}</li>)}</ul></div>}
    <fieldset disabled={!editable || action.busy}>
      <legend className="visually-hidden">Pipeline</legend>
      <label className="field"><span>Pipeline name</span><input value={name} maxLength={100} onChange={(e) => { setName(e.target.value); }} /></label>
      {def.stages.length > 0 && <StageGraph stages={def.stages} caption="Preview of the stages and their needs (read-only); the forms below have the same content." />}
      {/* One line through the stages, in their order (uniform connectedness): the forms read as one sequence. */}
      <ol className="stages ux-timeline">{def.stages.map((stage, i) => <li key={i}>
        <span className="ux-timeline-mark" aria-hidden="true" />
        <StageForm stage={stage} index={i} stages={def.stages} onChange={(s) => { setStage(i, s); }}
          onRemove={() => { setDef({ ...def, stages: removeStage(def.stages, i) }); }} />
      </li>)}</ol>
      <Behind edits={edits} what="This pipeline" onOverwrite={() => { action.run(async () => { await save(pipeline.version); await refresh(); }); }} onLoad={edits.load} />
      {editable && dirty && <p className="muted"><Marker tone="unsaved">Not saved</Marker> Save the draft, or publish it, to keep these changes.</p>}
      {editable && !dirty && pipeline.published !== undefined && <p className="muted" role="status">{unchanged ? `The saved draft is the same as version ${String(pipeline.publishedVersion)}, which runs use now.`
        : `This draft has changes that are not in version ${String(pipeline.publishedVersion)}, which runs use until you publish.`}</p>}
      {editable && <div className="actions">
        <button type="button" className="secondary" onClick={() => { setDef({ ...def, stages: [...def.stages, newStage(def.stages)] }); }}>Add stage</button>
        <button type="button" className={publish ? "secondary" : undefined} disabled={!dirty || edits.behind} onClick={() => { action.run(async () => { if (!await save()) return; await refresh(); announce(`Draft of ${name.trim()} saved.`); }); }}>Save draft</button>
        <button type="button" className={publish ? undefined : "secondary"} disabled={edits.behind || unchanged} onClick={() => {
          action.run(async () => {
            const saved = dirty ? await save() : pipeline;
            if (!saved) return;
            const live = data(await api.POST("/workspaces/{workspace}/projects/{project}/pipelines/{pipeline}/publish", { params: { path, header: { "If-Match": versionTag(saved.version) } } }));
            await refresh();
            announce(`Version ${String(live.publishedVersion ?? "")} of ${live.name} published.`);
          });
        }}>Publish</button>
      </div>}
    </fieldset>
    <h5>Published versions</h5>
    {versions.error && !versions.data && <LoadFailed inline what="The published versions" error={versions.error} busy={versions.isFetching} onRetry={() => versions.refetch()} />}
    {versions.isPending && <Loading shape="list" rows={2}>Loading versions…</Loading>}
    {versions.data?.length === 0 && <p className="muted">Not published yet.</p>}
    {(versions.data?.length ?? 0) > 0 && <ul className="records" aria-label="Published versions">{versions.data?.map((v) => <li key={v.number}>
      Version {v.number}: {v.definition.stages.map((s) => s.name).join(" → ")} <span className="muted">(<time dateTime={v.publishedAt}>{formatDateTime(v.publishedAt)}</time>)</span>
    </li>)}</ul>}
  </section>;
}

function StageForm({ stage, index, stages, onChange, onRemove }: {
  stage: Stage; index: number; stages: Stage[]; onChange: (s: Stage) => void; onRemove: () => void;
}) {
  const others = stages.filter((_, i) => i !== index);
  const sources = [...issueInputs, ...others.flatMap((s) => s.outputs.map((o) => `${s.id}.${o.name}`))];
  // A stage that is gone stays listed, so that it can be unticked.
  const gone = stage.needs.filter((id) => !others.some((o) => o.id === id));
  const label = `stage ${String(index + 1)}`;
  return <fieldset className="stage">
    <legend>Stage {index + 1}: {stage.name || stage.id}</legend>
    <div className="row">
      {/* Typed in any case or with spaces, the id is made strict when the field is left (Postel's law): "Review PR" → "review-pr". */}
      <label className="field"><span>Stage id</span><input value={stage.id} required pattern="[a-z][a-z0-9_\-]{0,31}" spellCheck={false} autoComplete="off"
        onChange={(e) => { onChange({ ...stage, id: e.target.value }); }} onBlur={(e) => { const tidy = stageId(e.target.value); if (tidy && tidy !== stage.id) onChange({ ...stage, id: tidy }); }} /></label>
      <label className="field"><span>Stage name</span><input value={stage.name} required maxLength={100} onChange={(e) => { onChange({ ...stage, name: e.target.value }); }} /></label>
      <label className="field"><span>Capability</span><input value={stage.capability} required onChange={(e) => { onChange({ ...stage, capability: e.target.value }); }} /></label>
    </div>
    <div className="row">
      <label className="field"><span>Timeout (seconds)</span><Count value={stage.timeoutSeconds} min={60} max={86400} onChange={(timeoutSeconds) => { onChange({ ...stage, timeoutSeconds }); }} /></label>
      {/* Four fixed choices: a plain select, none the default (Hick's law). */}
      <label className="field"><span>Retries</span><select value={stage.retries} onChange={(e) => { onChange({ ...stage, retries: Number(e.target.value) }); }}>
        {[0, 1, 2, 3].map((count) => <option key={count} value={count}>{count === 0 ? "None" : count}</option>)}</select></label>
      <label className="field"><span>Workspace</span><select value={stage.workspace ?? "repository"}
        onChange={(e) => { onChange({ ...stage, workspace: e.target.value as NonNullable<Stage["workspace"]> }); }}>
        <option value="repository">Repository: branch and pull request</option>
        <option value="none">None: no repository, no pull request</option>
      </select></label>
    </div>
    <label className="check"><input type="checkbox" checked={stage.approval} onChange={(e) => { onChange({ ...stage, approval: e.target.checked }); }} /> Needs approval before it starts</label>
    <label className="check"><input type="checkbox" checked={stage.plan ?? false} onChange={(e) => { onChange({ ...stage, plan: e.target.checked }); }} /> Plan stage: writes a plan that a person approves before the stages that need it act</label>
    {others.length + gone.length > 0 && <fieldset>
      <legend>Needs</legend>
      <div className="check-row">{others.map((o) => <label key={o.id} className="check"><input type="checkbox" checked={stage.needs.includes(o.id)} onChange={() => {
        onChange({ ...stage, needs: stage.needs.includes(o.id) ? stage.needs.filter((n) => n !== o.id) : [...stage.needs, o.id] });
      }} /> {o.name || o.id}</label>)}
      {gone.map((id) => <label key={`gone:${id}`} className="check"><input type="checkbox" checked onChange={() => { onChange({ ...stage, needs: stage.needs.filter((n) => n !== id) }); }} /> <code>{id}</code> (no such stage)</label>)}</div>
    </fieldset>}
    <fieldset>
      <legend>Inputs</legend>
      {stage.inputs.map((input, i) => <div key={i} className="row">
        <label className="field"><span>Input name</span><input value={input.name} onChange={(e) => {
          onChange({ ...stage, inputs: stage.inputs.map((x, j) => j === i ? { ...x, name: e.target.value } : x) });
        }} /></label>
        {/* Where an input comes from, in words, grouped (cognitive load, choice overload): the issue's own text, or another stage's output. */}
        <label className="field"><span>From</span><SearchSelect value={input.from} onChange={(from) => {
          onChange({ ...stage, inputs: stage.inputs.map((x, j) => j === i ? { ...x, from } : x) });
        }} options={[...new Set([input.from, ...sources])].map((source) => sourceOption(source, stages))} /></label>
        <button type="button" className="quiet danger" onClick={() => { onChange({ ...stage, inputs: stage.inputs.filter((_, j) => j !== i) }); }}>
          Remove input<span className="visually-hidden"> {input.name} of {label}</span></button>
      </div>)}
      <button type="button" className="secondary" onClick={() => { onChange({ ...stage, inputs: [...stage.inputs, { name: `input${String(stage.inputs.length + 1)}`, from: "issue.title" }] }); }}>
        Add input<span className="visually-hidden"> to {label}</span></button>
    </fieldset>
    <fieldset>
      <legend>Outputs</legend>
      {stage.outputs.map((output, i) => <div key={i} className="row">
        <label className="field"><span>Output name</span><input value={output.name} onChange={(e) => {
          onChange({ ...stage, outputs: stage.outputs.map((x, j) => j === i ? { ...x, name: e.target.value } : x) });
        }} /></label>
        <label className="field"><span>Type</span><select value={output.type} onChange={(e) => {
          onChange({ ...stage, outputs: stage.outputs.map((x, j) => j === i ? { ...x, type: e.target.value as OutputType } : x) });
        }}>{outputTypes.map((t) => <option key={t} value={t}>{outputLabel[t]}</option>)}</select></label>
        <button type="button" className="quiet danger" onClick={() => { onChange({ ...stage, outputs: stage.outputs.filter((_, j) => j !== i) }); }}>
          Remove output<span className="visually-hidden"> {output.name} of {label}</span></button>
      </div>)}
      <button type="button" className="secondary" onClick={() => { onChange({ ...stage, outputs: [...stage.outputs, { name: `output${String(stage.outputs.length + 1)}`, type: "string" }] }); }}>
        Add output<span className="visually-hidden"> to {label}</span></button>
    </fieldset>
    <button type="button" className="quiet danger" onClick={onRemove}>Remove {label}</button>
  </fieldset>;
}
