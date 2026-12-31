import { NavIcon } from "@schoty/design-tokens";
import type { components } from "@schoty/sdk";
import { labelOptions } from "../labels.tsx";
import { useQuery } from "@tanstack/react-query";
import { Background, Controls, Handle, Position, ReactFlow, type Connection, type Edge as FlowEdge, type Node as FlowNode, type NodeChangeset, type NodeProps, type ReactFlowInstance } from "@xyflow/react";
import "@xyflow/react/dist/style.css";
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { api, check, data, problemCode, versionTag } from "../api.ts";
import { Alert, CopyButton, fieldError, Form, FormError, TextAreaField, TimeField, val } from "../forms.tsx";
import { useMilestones } from "../Milestones.tsx";
import { isWorkspaceAdmin, priorities, priorityLabel, statusesOf, useKey, useProjectLabels, useProjectTypes, useRefresh, useScope, useTemplates, type Project } from "../issues.ts";
import { useAgentProfiles, usePipelines } from "../agents.ts";
import { useAdminAction } from "./common.tsx";
import { Marker } from "../ux/Marker.tsx";
import { days, describeRule, weekdayOf, ZoneInput, zoneProblem } from "./schedule.tsx";
import { useServiceIdentities } from "./ServiceIdentities.tsx";
import { ask } from "../confirm.tsx";
import { announce } from "../announce.tsx";
import { may } from "../may.ts";
import { useMedia } from "../swipe.ts";
import { Behind } from "../Conflict.tsx";
import { useEdits } from "../edits.ts";
import { sameDoc } from "../richtext.ts";
import { useLeaveGuard } from "../leave.ts";
import { follow, href, useRoute } from "../route.ts";
import { categoryLabel } from "../IssueRows.tsx";
import { formatDateTime, formatDay, timeZone, today } from "../time.ts";
import { TableScroll } from "../Table.tsx";
import { LoadFailed } from "../LoadFailed.tsx";
import { Loading, PageLoading } from "../loading.tsx";
import { Picker } from "../Picker.tsx";
import { focusSoon } from "../focus.ts";
import { openingView, reveal, room } from "./graphView.ts";
import { EmptyState } from "../EmptyState.tsx";
import { parseDate, parseNumber } from "../ux/forgiving.ts";
import { MoreMenu } from "../ux/Menu.tsx";
import { SearchSelect } from "../ux/SearchSelect.tsx";

type Rule = components["schemas"]["AutomationRule"];
type Definition = components["schemas"]["AutomationDefinition"];
type AutoNode = components["schemas"]["AutomationNode"];
type AutoEdge = components["schemas"]["AutomationEdge"];
type Trigger = components["schemas"]["AutomationTrigger"];
type Action = components["schemas"]["AutomationAction"];
type Condition = components["schemas"]["AutomationCondition"];
type Run = components["schemas"]["AutomationRun"];

const triggerLabel: Record<Trigger["type"], string> = {
  "issue.created": "Issue created", "issue.updated": "Issue updated", "issue.transitioned": "Issue changed status",
  "issue.assigned": "Issue assigned", "git.pull_request": "Pull request state", "git.ci": "CI result", schedule: "Schedule", webhook: "Incoming webhook",
};
const actionLabel: Record<Action["type"], string> = {
  "issue.update": "Update issue", "issue.transition": "Move to status", "issue.comment": "Add comment",
  "issue.create": "Create issue", notify: "Notify", webhook: "Send webhook", "agent.queue": "Queue agent run",
};
const fieldLabel: Record<NonNullable<Condition["field"]>, string> = {
  priority: "Priority", status: "Status", statusCategory: "Status category", type: "Type", labels: "Labels",
  assignees: "Assignees", milestone: "Milestone", title: "Title",
};
const opsFor: Record<NonNullable<Condition["field"]>, NonNullable<Condition["op"]>[]> = {
  priority: ["in"], status: ["in"], statusCategory: ["in"], type: ["in"], labels: ["hasAny", "hasNone"],
  assignees: ["isEmpty", "isNotEmpty", "hasAny", "hasNone"], milestone: ["in", "isEmpty", "isNotEmpty"], title: ["contains"],
};
const opLabel: Record<NonNullable<Condition["op"]>, string> = {
  in: "is one of", hasAny: "has any of", hasNone: "has none of", isEmpty: "is empty", isNotEmpty: "is not empty", contains: "contains",
};
/** Copies base with changes; undefined removes a property (strict optional types). */
function patch<T extends object>(base: T, changes: { [K in keyof T]?: T[K] | undefined }): T {
  const merged = { ...base, ...changes } as Record<string, unknown>;
  return Object.fromEntries(Object.entries(merged).filter(([, v]) => v !== undefined)) as T;
}

const emptyDefinition = (): Definition => ({ schemaVersion: 1, trigger: { type: "issue.created" }, nodes: [], edges: [], layout: {} });

/** How a step's text is kept, said under its fields of several lines (Jakob's law): the rule is saved as a whole. */
const keptBy = "Save draft keeps it with the rest of the rule.";

/** The way out of a condition. */
const whenLabel = { true: "If true", false: "If false" };

/**
 * A step in words, by its place in the rule: "Step 2: Set priority". The number tells two steps of a kind apart; the id the
 * server keeps is shown only under the step's "Technical details" (cognitive load). A step no longer in the rule (an old run's)
 * is "A removed step".
 */
function stepName(def: Pick<Definition, "nodes">, id: string) {
  if (id === "trigger") return "Trigger";
  const at = def.nodes.findIndex((n) => n.id === id);
  const node = def.nodes[at];
  return node ? `Step ${String(at + 1)}: ${summary(node)}` : "A removed step";
}

/** A short summary of a step for the canvas and lists. */
function summary(node: AutoNode): string {
  if (node.label) return node.label;
  if (node.type === "delay") {
    const s = node.delaySeconds ?? 0;
    return s % 86400 === 0 ? `Wait ${String(s / 86400)} d` : s % 3600 === 0 ? `Wait ${String(s / 3600)} h` : `Wait ${String(Math.round(s / 60))} min`;
  }
  if (node.type === "action" && node.action) return actionLabel[node.action.type];
  const c = node.condition;
  if (c?.field) return `If ${fieldLabel[c.field]} ${opLabel[c.op ?? "in"]}`;
  if (c?.all) return `If all of ${String(c.all.length)} tests`;
  if (c?.any) return `If any of ${String(c.any.length)} tests`;
  return "Condition";
}

function StepNode({ data: d }: NodeProps<FlowNode<{ node?: AutoNode; trigger?: Trigger; problem?: string }>>) {
  const isCondition = d.node?.type === "condition";
  // What needs fixing is said in words in the step's panel and the list above the graph, not in a hover-only title (GLOB-15).
  return <div className={`flow-node${d.problem ? " flow-node-problem" : ""}`}>
    {d.node && <Handle type="target" position={Position.Top} />}
    <strong>{d.trigger ? `When: ${triggerLabel[d.trigger.type]}` : d.node ? summary(d.node) : ""}</strong>
    {d.problem && <span className="danger">Needs fixing</span>}
    {isCondition
      ? <><Handle type="source" id="true" position={Position.Bottom} style={{ left: "30%" }} /><Handle type="source" id="false" position={Position.Bottom} style={{ left: "70%" }} />
        <span className="flow-branches"><span>true</span><span>false</span></span></>
      : <Handle type="source" position={Position.Bottom} />}
  </div>;
}
const nodeTypes = { step: StepNode };

/** Positions nodes without a stored layout in rows by distance from the trigger. */
function positions(d: Definition): Record<string, { x: number; y: number }> {
  const out: Record<string, { x: number; y: number }> = { trigger: d.layout?.trigger ?? { x: 0, y: 0 } };
  const depth: Record<string, number> = { trigger: 0 };
  for (let pass = 0; pass < d.nodes.length; pass++) {
    for (const e of d.edges) if (depth[e.from] !== undefined) depth[e.to] = Math.max(depth[e.to] ?? 0, (depth[e.from] ?? 0) + 1);
  }
  const perRow: Record<number, number> = {};
  for (const n of d.nodes) {
    const row = depth[n.id] ?? 1;
    const col = perRow[row] ?? 0;
    perRow[row] = col + 1;
    out[n.id] = d.layout?.[n.id] ?? { x: col * 220, y: row * 120 };
  }
  return out;
}

function newID(d: Definition, prefix: string) {
  for (let i = 1; ; i++) if (!d.nodes.some((n) => n.id === `${prefix}${String(i)}`)) return `${prefix}${String(i)}`;
}

const leaving = { title: "Discard the changes to this rule?", detail: "The rule has changes that are not saved in its draft." };

/** Project settings: automation rules (V3-5, V3-6). */
export function Automations({ project }: { project: Project }) {
  const { workspace } = useScope();
  const key = useKey();
  const refresh = useRefresh();
  const action = useAdminAction();
  const [open, setOpen] = useState<string>();
  // Whether the open rule has edits: opening another one, or closing it, would drop them.
  const unsaved = useRef(false);
  const onDirty = useCallback((dirty: boolean) => { unsaved.current = dirty; }, []);
  const show = (id: string | undefined) => {
    // The editor opens under the list, from its heading (R07-13).
    const go = () => { setOpen(id); if (id) focusSoon("rule-title"); };
    if (unsaved.current) ask({ ...leaving, action: "Discard" }, () => { unsaved.current = false; go(); }); else go();
  };
  const [imported, setImported] = useState("");
  const { manage, configure } = may(project);
  const rules = useQuery({
    queryKey: key("automations", project.id),
    enabled: manage,
    queryFn: async ({ signal }) => data(await api.GET("/workspaces/{workspace}/projects/{project}/automations", { params: { path: { workspace, project: project.id } }, signal })).items,
  });
  if (!manage) return null;
  const path = { workspace, project: project.id };
  const current = rules.data?.find((r) => r.id === open);
  return <section className="panel" aria-labelledby="automations-title">
    {action.dialog}
    <h3 id="automations-title">Automations</h3>
    <Alert>{action.error}</Alert>
    {imported && <p className="notice" role="status">{imported}</p>}
    {rules.error && <LoadFailed what="The automation rules" error={rules.error} busy={rules.isFetching} onRetry={() => rules.refetch()} />}
    {rules.isPending && <PageLoading shape="list" rows={2}>Loading automation rules…</PageLoading>}
    {rules.data && <>
    {rules.data.length > 0 && <ul className="records">{rules.data.map((r) => <li key={r.id} aria-label={r.name} className="trash-row opens">
      <span><strong>{r.name}</strong> · {r.enabled ? "Enabled" : r.disabledReason === "owner_lost_access" ? "Disabled: its owner lost access" : r.disabledReason === "run_as_lost_access" ? "Disabled: its service identity lost access"
        : r.disabledReason === "owner_two_factor" ? "Disabled: its owner must turn on two-step verification" : "Disabled"}
        {r.publishedVersion ? <> · <span className="nowrap">version {String(r.publishedVersion)}</span></> : " · not published"}
        {r.skippedRuns > 0 && <span className="danger"> · {String(r.skippedRuns)} triggers skipped ({r.lastSkipReason === "depth_limit" ? "loop limit" : "run limit"})</span>}</span>
      <button className="quiet" onClick={() => { show(open === r.id ? undefined : r.id); }} aria-expanded={open === r.id}>{open === r.id ? "Close" : "Open"}<span className="visually-hidden"> {r.name}</span></button>
    </li>)}</ul>}
    {rules.data.length === 0 && <EmptyState icon="agents" title="No rules yet.">A rule runs steps, such as moving an issue or sending a message, when something happens in this project. Name one below to start.</EmptyState>}
    {current && <RuleEditor key={current.id} project={project} rule={current} editable={configure} onDirty={onDirty} onClose={() => { setOpen(undefined); }} />}
    {configure && <Form className="inline-form" action={action} fieldset={false} submit={(fields, form) => {
      const name = val(fields, "name").trim();
      action.run(async () => {
        const created = data(await api.POST("/workspaces/{workspace}/projects/{project}/automations", { params: { path }, body: { name, draft: emptyDefinition() } }));
        // Open the new rule at once: the old rule's editor must not stay editable while the lists reload (A10-1).
        show(created.id);
        form.reset();
        await refresh();
      });
    }}>
      <label className="field"><span>New rule name</span><input name="name" required maxLength={100} /></label>
      <FormError />
      <button type="submit" className="secondary" disabled={action.busy}>Create rule</button>
      {/* Importing is rare: behind "…" beside the everyday way to start (Hick's law, Pareto). The file field stays for the keyboard and tests. */}
      <MoreMenu label="More ways to add a rule" items={[{ label: "Import a rule from a file…", disabled: action.busy, run: () => { document.getElementById("import-rule-file")?.click(); } }]} />
      <input id="import-rule-file" type="file" hidden aria-label="Import rule (JSON)" accept="application/json,.json" onChange={(event) => {
        const file = event.target.files?.[0];
        if (!file) return;
        setImported("");
        action.run(async () => {
          let body: components["schemas"]["AutomationExport"];
          try {
            body = JSON.parse(await file.text()) as components["schemas"]["AutomationExport"];
          } catch (error) {
            throw new Error(`${file.name} is not valid JSON. Choose a file made by Export.`, { cause: error });
          }
          const result = data(await api.POST("/workspaces/{workspace}/projects/{project}/automations/import", { params: { path }, body }));
          show(result.rule.id);
          setImported(`Imported as ${result.rule.name}, a disabled draft.${result.missing.length > 0 ? ` Not found in this project: ${result.missing.join(", ")}.` : ""}`);
          await refresh();
        });
        event.target.value = "";
      }} />
    </Form>}
    </>}
  </section>;
}

const px = (length: number) => `${String(length)}px` as `${number}px`;
/** What the button for the whole graph shows: small rules at their own size, long ones down to a fifth (A10-2, P19-015). */
const fit = { padding: { top: px(room.top), right: px(room.right), bottom: px(room.bottom), left: px(room.left) }, minZoom: 0.2, maxZoom: 1 } as const;

function RuleEditor({ project, rule, editable, onDirty, onClose }: { project: Project; rule: Rule; editable: boolean; onDirty: (dirty: boolean) => void; onClose: () => void }) {
  const { workspace } = useScope();
  const refresh = useRefresh();
  const action = useAdminAction();
  // The edits stay over refetches: enabling the rule elsewhere, or a change to the project, is no reason to drop them (P19-001).
  const edits = useEdits(rule.version, { name: rule.name, runAs: rule.runAs ?? "", def: rule.draft });
  const { name, runAs, def } = edits.value;
  const setName = (value: string) => { edits.set((now) => ({ ...now, name: value })); };
  const setDef = (value: Definition) => { edits.set((now) => ({ ...now, def: value })); };
  const setRunAs = (value: string) => { edits.set((now) => ({ ...now, runAs: value })); };
  const [selected, setSelected] = useState<string>("trigger");
  const [secret, setSecret] = useState<string>();
  const { dirty } = edits;
  useEffect(() => { onDirty(dirty); return () => { onDirty(false); }; }, [dirty, onDirty]);
  const route = useRoute();
  useLeaveGuard(dirty, leaving, (to) => to.workspace === route.workspace && to.settings === route.settings && to.item === route.item);
  // A saved draft equal to the published version has nothing to publish (A10-3, ADR 0043).
  const unchanged = rule.published !== undefined && JSON.stringify(rule.draft) === JSON.stringify(rule.published);
  const path = { workspace, project: project.id, automation: rule.id };
  const header = { "If-Match": versionTag(rule.version) };
  // Wheel and swipe scroll the page over the graph (P19-004). The wheel zooms with Ctrl or ⌘ held; on a touch screen a tap
  // turns moving and zooming on until something outside the graph is pressed.
  const touch = useMedia("(pointer: coarse)");
  const [held, setHeld] = useState(false);
  const live = !touch || held;
  const canvas = useRef<HTMLDivElement>(null);
  const panel = useRef<HTMLElement>(null);
  useEffect(() => {
    if (!held) return undefined;
    const leave = (event: PointerEvent) => { if (!canvas.current?.contains(event.target as Node)) setHeld(false); };
    document.addEventListener("pointerdown", leave);
    return () => { document.removeEventListener("pointerdown", leave); };
  }, [held]);
  const [flow, setFlow] = useState<ReactFlowInstance>();
  // The graph shows once it is placed, so that it does not jump there from the corner.
  const [placed, setPlaced] = useState(false);
  const steps = def.nodes.length;
  const problems = useMemo(() => new Map(rule.draftProblems.filter((p) => p.nodeId).map((p) => [p.nodeId ?? "", p.message])), [rule.draftProblems]);
  const pos = positions(def);
  /** The steps where they are drawn. One that is not drawn yet counts at its usual size. */
  const boxes = () => new Map(["trigger", ...def.nodes.map((n) => n.id)].map((id) => {
    const drawn = canvas.current?.querySelector<HTMLElement>(`.react-flow__node[data-id="${CSS.escape(id)}"]`);
    return [id, { ...(pos[id] ?? { x: 0, y: 0 }), width: drawn?.offsetWidth || 150, height: drawn?.offsetHeight || 64 }];
  }));
  const place = useRef<() => void>(undefined);
  useEffect(() => {
    place.current = () => {
      if (!flow || !canvas.current) return;
      const all = boxes();
      void flow.setViewport(openingView([...all.values()], { width: canvas.current.clientWidth, height: canvas.current.clientHeight }, all.get(selected), touch ? 40 : room.top));
      setPlaced(true);
    };
  });
  // A step added or removed changes what fits; the frame later it is drawn and has its size.
  useEffect(() => {
    if (!flow) return undefined;
    const frame = requestAnimationFrame(() => place.current?.());
    return () => { cancelAnimationFrame(frame); };
  }, [flow, steps]);
  /** Selects a step by name: a long rule does not show all of them, so the graph goes to it. */
  const choose = (id: string) => {
    setSelected(id);
    const step = boxes().get(id);
    if (flow && canvas.current && step) void flow.setViewport(reveal(flow.getViewport(), { width: canvas.current.clientWidth, height: canvas.current.clientHeight }, step));
  };
  const nodes: FlowNode[] = [
    { id: "trigger", type: "step", position: pos.trigger ?? { x: 0, y: 0 }, data: { trigger: def.trigger, problem: problems.get("trigger") }, deletable: false },
    ...def.nodes.map((n) => ({ id: n.id, type: "step", position: pos[n.id] ?? { x: 0, y: 0 }, data: { node: n, problem: problems.get(n.id) }, selected: n.id === selected })),
  ];
  const edges: FlowEdge[] = def.edges.map((e) => ({ id: `${e.from}->${e.to}`, source: e.from, target: e.to, sourceHandle: e.when ?? null, label: e.when, animated: false }));
  const update = (next: Partial<Definition>) => { setDef({ ...def, ...next }); };
  const setNode = (node: AutoNode) => { update({ nodes: def.nodes.map((n) => n.id === node.id ? node : n) }); };
  const add = (type: AutoNode["type"]) => {
    const id = newID(def, type === "condition" ? "if" : type === "delay" ? "wait" : "do");
    const node: AutoNode = type === "condition" ? { id, type, condition: { field: "priority", op: "in", values: ["urgent"] } }
      : type === "delay" ? { id, type, delaySeconds: 3600 } : { id, type, action: { type: "issue.comment", text: "Automated note" } };
    const from = def.nodes.some((n) => n.id === selected) || selected === "trigger" ? selected : "trigger";
    const fromNode = def.nodes.find((n) => n.id === from);
    const edge: AutoEdge = { from, to: id, ...(fromNode?.type === "condition" && { when: "true" as const }) };
    update({ nodes: [...def.nodes, node], edges: [...def.edges, edge] });
    setSelected(id);
  };
  const connect = (from: string, to: string, when?: "true" | "false") => {
    if (from === to || def.edges.some((e) => e.from === from && e.to === to)) return;
    update({ edges: [...def.edges, { from, to, ...(when && { when }) }] });
  };

  const zone = def.trigger.schedule ? zoneProblem(def.trigger.schedule.timeZone) : "";
  // A rule without steps is new, not wrong: it gets a hint instead of an error (P19-014).
  const empty = rule.draft.nodes.length === 0;
  const faults = rule.draftProblems.filter((p) => !empty || p.nodeId);

  // The one filled button is what comes next: saving what was typed, then publishing what is saved.
  const publish = !dirty && !unchanged && rule.draftProblems.length === 0;

  const save = (version: number) => {
    if (zone) { setSelected("trigger"); action.fail(zone); return; }
    action.run(async () => {
      const result = await api.PUT("/workspaces/{workspace}/projects/{project}/automations/{automation}", {
        params: { path, header: { "If-Match": versionTag(version) } }, body: { name: name.trim(), draft: def, ...(runAs && { runAs }) },
      });
      if (result.response.status === 412) { await refresh(); edits.refused(version, "This rule"); return; }
      const saved = data(result);
      edits.saved(saved.version, { name: saved.name, runAs: saved.runAs ?? "", def: saved.draft });
      await refresh();
      announce(saved.draftProblems.length > 0 ? `Draft saved. ${String(saved.draftProblems.length)} ${saved.draftProblems.length === 1 ? "thing needs" : "things need"} fixing before it can be published.` : "Draft saved.");
    });
  };

  return <section className="automation-editor editor-frame" aria-labelledby="rule-title">
    {action.dialog}
    <h4 id="rule-title">{rule.name}</h4>
    <div className="section-head">
      <label className="field"><span>Rule name</span><input value={name} maxLength={100} readOnly={!editable} onChange={(e) => { setName(e.target.value); }} /></label>
      {editable && <RunAs value={runAs} onChange={setRunAs} />}
      <div className="actions">
        {editable && <><button className={publish ? "secondary" : undefined} disabled={action.busy || !dirty || edits.behind} onClick={() => { save(edits.version); }}>Save draft</button>
        <button className={publish ? undefined : "secondary"} disabled={action.busy || !publish} onClick={() => {
          action.run(async () => {
            const live = data(await api.POST("/workspaces/{workspace}/projects/{project}/automations/{automation}/publish", { params: { path, header } }));
            await refresh();
            announce(`Version ${String(live.publishedVersion ?? "")} of ${live.name} published. The rule is ${live.enabled ? "enabled" : "disabled"}.`);
          });
        }}>Publish</button>
        <button className="secondary" disabled={action.busy || dirty || !rule.publishedVersion} onClick={() => {
          const enabled = !rule.enabled;
          action.run(async () => {
            data(await api.POST("/workspaces/{workspace}/projects/{project}/automations/{automation}/state", { params: { path, header }, body: { enabled } }));
            await refresh();
            // What came of it (Flow): the list row changes too, but out of sight of the button.
            announce(enabled ? `${rule.name} is enabled: it runs when its trigger happens.` : `${rule.name} is disabled: it does not run until you enable it.`);
          });
        }}>{rule.enabled ? "Disable" : "Enable"}</button></>}
        {/* Rare and destructive actions behind "…", Delete last (Hick's law, Pareto, serial position). */}
        <MoreMenu label={`More actions for ${rule.name}`} items={[
          { label: "Export", disabled: action.busy, run: () => {
            action.run(async () => {
              const exported = data(await api.GET("/workspaces/{workspace}/projects/{project}/automations/{automation}/export", { params: { path } }));
              const url = URL.createObjectURL(new Blob([JSON.stringify(exported, null, 2)], { type: "application/json" }));
              const a = document.createElement("a");
              a.href = url;
              a.download = `${rule.name}.automation.json`;
              a.click();
              URL.revokeObjectURL(url);
              announce(`${rule.name} exported as ${rule.name}.automation.json.`);
            });
          } },
          ...(editable ? [{ label: "Delete", danger: true, disabled: action.busy, run: () => {
            ask({ title: `Delete ${rule.name}?`, object: rule.name, detail: "Its versions and runs are deleted too. This can’t be undone.", action: "Delete" }, () => {
              action.run(async () => {
                check(await api.DELETE("/workspaces/{workspace}/projects/{project}/automations/{automation}", { params: { path, header } }));
                onClose();
                await refresh();
                announce(`Rule ${rule.name} deleted.`);
              });
            });
          } }] : []),
        ]} />
      </div>
    </div>
    <Alert>{action.error}</Alert>
    <Behind edits={edits} what="This rule" busy={action.busy} onOverwrite={() => { save(rule.version); }} onLoad={edits.load} />
    {dirty ? <p className="muted" role="status"><Marker tone="unsaved">Not saved</Marker> Save the draft to check it; publishing uses the saved draft.</p>
      : rule.publishedVersion !== undefined && rule.publishedVersion > 0 && <p className="muted" role="status">{unchanged ? `The saved draft is the same as version ${String(rule.publishedVersion)}, which is live.`
        : `The saved draft has changes that are not live yet; version ${String(rule.publishedVersion)} is live until you publish.`}</p>}
    {!dirty && empty && <p className="muted">This rule has no steps yet. Add a condition, an action or a delay after the trigger, then save the draft.</p>}
    {!dirty && faults.length > 0 && <div className="notice error" role="alert"><p>Fix these before publishing:</p>
      <ul>{faults.map((p, i) => <li key={i}>{p.nodeId && <strong>{stepName(rule.draft, p.nodeId)}: </strong>}{p.message}</li>)}</ul></div>}
    <div className="automation-layout">
      <div ref={canvas} className="automation-canvas" aria-label="Rule graph" data-live={live || undefined} data-placed={placed || undefined} onClick={() => { if (touch) setHeld(true); }}>
        <ReactFlow nodes={nodes} edges={edges} nodeTypes={nodeTypes} onInit={setFlow}
          // A long rule fits the canvas: the default minimum zoom (0.5) cut off rules of eight steps (A10-2).
          minZoom={fit.minZoom} proOptions={{ hideAttribution: true }}
          zoomOnScroll={false} preventScrolling={false} panOnDrag={live} zoomOnPinch={live} zoomOnDoubleClick={!touch}
          nodesDraggable={editable && live} nodesConnectable={editable} deleteKeyCode={editable ? "Backspace" : null}
          onNodeClick={() => { if (matchMedia(stacked).matches) panel.current?.scrollIntoView({ block: "nearest", behavior: matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth" }); }}
          onNodesChange={(changes: NodeChangeset) => {
            const sel = changes.getByType("select").find((c) => c.selected);
            if (sel) setSelected(sel.id);
            if (changes.getByType("position").length > 0) {
              const layout = { ...(def.layout ?? {}) };
              for (const n of changes.applyTo(nodes)) layout[n.id] = { x: Math.round(n.position.x), y: Math.round(n.position.y) };
              update({ layout });
            }
          }}
          onConnect={(c: Connection) => {
            const when = c.sourceHandle === "true" || c.sourceHandle === "false" ? c.sourceHandle : undefined;
            if (c.source && c.target) connect(c.source, c.target, when);
          }}
          onEdgesDelete={(removed) => { update({ edges: def.edges.filter((e) => !removed.some((r) => r.source === e.from && r.target === e.to)) }); }}
          onNodesDelete={(removed) => {
            const ids = new Set(removed.map((n) => n.id));
            update({ nodes: def.nodes.filter((n) => !ids.has(n.id)), edges: def.edges.filter((e) => !ids.has(e.from) && !ids.has(e.to)) });
          }}>
          <Background /><Controls showInteractive={false} fitViewOptions={fit} />
        </ReactFlow>
        {touch && !held && <p className="canvas-hint">Tap to move and zoom</p>}
      </div>
      <section ref={panel} className="automation-panel" aria-label="Step settings">
        {editable && <div className="actions" role="group" aria-label="Add a step after the selected one">
          <button className="secondary" onClick={() => { add("condition"); }}>Add condition</button>
          <button className="secondary" onClick={() => { add("action"); }}>Add action</button>
          <button className="secondary" onClick={() => { add("delay"); }}>Add delay</button>
        </div>}
        {/* Steps are data and a long rule has many: a searchable list (choice overload). */}
        <label className="field"><span>Selected step</span><SearchSelect value={selected} onChange={choose}
          options={[{ value: "trigger", label: "Trigger" }, ...def.nodes.map((n) => ({ value: n.id, label: stepName(def, n.id), ...(problems.has(n.id) && { hint: "needs fixing" }) }))]} /></label>
        <fieldset className="plain-fieldset" disabled={!editable}>
        {selected === "trigger"
          ? <TriggerForm trigger={def.trigger} problem={dirty ? undefined : problems.get("trigger")} onChange={(trigger) => { update({ trigger }); }}>
            <WebhookAccess rule={rule} secret={secret} busy={action.busy} onSecret={() => {
              action.run(async () => { setSecret(data(await api.POST("/workspaces/{workspace}/projects/{project}/automations/{automation}/webhook-secret", { params: { path } })).secret); await refresh(); });
            }} />
          </TriggerForm>
          : def.nodes.filter((n) => n.id === selected).map((n) => <StepForm key={n.id} project={project} node={n} name={stepName(def, n.id)} problem={dirty ? undefined : problems.get(n.id)} onChange={setNode} onRemove={() => {
            update({ nodes: def.nodes.filter((x) => x.id !== n.id), edges: def.edges.filter((e) => e.from !== n.id && e.to !== n.id) });
            setSelected("trigger");
          }} />)}
        <Connections def={def} from={selected} onConnect={connect} onRemove={(e) => { update({ edges: def.edges.filter((x) => x !== e) }); }} />
        </fieldset>
      </section>
    </div>
    {editable && <DryRun project={project} rule={rule} />}
    <Runs project={project} rule={rule} editable={editable} />
  </section>;
}

/**
 * Who the rule acts as (V4-1): its publisher, or a service identity. Only
 * workspace admins can list identities; others keep the stored choice.
 */
function RunAs({ value, onChange }: { value: string; onChange: (id: string) => void }) {
  const { role } = useScope();
  const identities = useServiceIdentities(isWorkspaceAdmin(role));
  if (!isWorkspaceAdmin(role)) return value ? <p className="muted">Runs as a service identity. A workspace admin can change it.</p> : null;
  // A plugin's identity cannot run rules (ADR 0053 F7), so it is not offered (A10-6).
  const options = (identities.data ?? []).filter((i) => !i.plugin && i.active || i.id === value);
  return <label className="field"><span>Run as</span><SearchSelect value={value} onChange={onChange} recommended=""
    options={[{ value: "", label: "The person who publishes or enables it" }, ...options.map((i) => ({ value: i.id, label: i.name, group: "Service identities", ...(!i.active && { hint: "disabled" }) }))]} /></label>;
}

/** Outgoing connections of a step, editable without a pointer. */
function Connections({ def, from, onConnect, onRemove }: { def: Definition; from: string; onConnect: (from: string, to: string, when?: "true" | "false") => void; onRemove: (e: AutoEdge) => void }) {
  const [to, setTo] = useState("");
  const [when, setWhen] = useState<"true" | "false">("true");
  const isCondition = def.nodes.find((n) => n.id === from)?.type === "condition";
  const out = def.edges.filter((e) => e.from === from);
  return <fieldset>
    <legend>Next steps</legend>
    {out.length > 0 && <ul className="plain">{out.map((e) => <li key={e.to} className="trash-row"><span>{e.when && <strong>{whenLabel[e.when]}: </strong>}{stepName(def, e.to)}</span>
      <button className="quiet danger" onClick={() => { onRemove(e); }} aria-label={`Remove connection to ${stepName(def, e.to)}`}>Remove</button></li>)}</ul>}
    <div className="row">
      <label className="field"><span>Connect to</span><SearchSelect value={to} onChange={setTo}
        options={def.nodes.filter((n) => n.id !== from).map((n) => ({ value: n.id, label: stepName(def, n.id) }))} /></label>
      {isCondition && <label className="field"><span>When</span><select value={when} onChange={(e) => { setWhen(e.target.value as "true" | "false"); }}>
        <option value="true">{whenLabel.true}</option><option value="false">{whenLabel.false}</option></select></label>}
      <button className="secondary" disabled={!to} onClick={() => { onConnect(from, to, isCondition ? when : undefined); setTo(""); }}>Connect</button>
    </div>
  </fieldset>;
}

/** Where the step form moves under the graph (styles.css). */
const stacked = "(max-width: 900px)";

/** What the draft check says about the step whose form this is. */
const StepProblem = ({ children }: { children: string | undefined }) => children ? <p className="notice error at-field">{children}</p> : null;

/** The address and secret of a rule whose live version starts from an incoming webhook (P19-006). */
function WebhookAccess({ rule, secret, busy, onSecret }: { rule: Rule; secret: string | undefined; busy: boolean; onSecret: () => void }) {
  if (!rule.webhookPath) return <p className="hint">Save and publish the rule to get its URL and secret.</p>;
  const url = location.origin + rule.webhookPath;
  return <div className="webhook-access">
    <p>URL: <code className="one-time">{url}</code></p>
    <CopyButton text={url}>Copy URL</CopyButton>
    {/* Publishing makes the first secret without showing it, so asking for a new one is also how to get the first (P19-006). */}
    {secret ? <><p className="notice" role="status">Secret (shown once): <code className="one-time">{secret}</code></p><CopyButton text={secret}>Copy secret</CopyButton></>
      : <p className="muted">The secret is shown only when it is made. If the sender does not have it, make a new one.</p>}
    <button type="button" className="secondary" disabled={busy} onClick={() => {
      ask({ title: `Make a new secret for ${rule.name}?`, detail: "The current secret stops working at once: deliveries are refused until the sender has the new one.", action: "Make new secret" }, onSecret);
    }}>New secret</button>
  </div>;
}

function TriggerForm({ trigger, problem, onChange, children }: { trigger: Trigger; problem: string | undefined; onChange: (t: Trigger) => void; children: ReactNode }) {
  const toggle = <T extends string>(list: T[] | undefined, v: T) => list?.includes(v) ? list.filter((x) => x !== v) : [...(list ?? []), v];
  const schedule = trigger.schedule ?? { frequency: "daily" as const, startDate: today(), time: "09:00", timeZone: timeZone() };
  const setSchedule = (changes: { [K in keyof typeof schedule]?: (typeof schedule)[K] | undefined }) => { onChange({ ...trigger, schedule: patch(schedule, changes) }); };
  const weekdays = schedule.byDay?.length ? schedule.byDay : [weekdayOf(schedule.startDate)];
  const zone = trigger.type === "schedule" ? zoneProblem(schedule.timeZone) : "";
  return <fieldset>
    <legend>Trigger</legend>
    <StepProblem>{problem}</StepProblem>
    {/* Eight triggers in three groups, searchable (choice overload, chunking). */}
    <label className="field"><span>When</span><SearchSelect value={trigger.type} recommended="issue.created" onChange={(next) => {
      const type = next as Trigger["type"];
      onChange(type === "git.pull_request" ? { type, states: ["merged"] } : type === "git.ci" ? { type, statuses: ["failure"] } : type === "schedule" ? { type, schedule } : { type });
    }} options={(Object.entries(triggerLabel) as [Trigger["type"], string][]).map(([value, label]) => ({ value, label,
      group: value.startsWith("issue.") ? "Issues" : value.startsWith("git.") ? "Code" : "Time and outside" }))} /></label>
    {trigger.type === "git.pull_request" && <div className="check-row">{(["open", "draft", "closed", "merged"] as const).map((s) =>
      <label key={s} className="check"><input type="checkbox" checked={trigger.states?.includes(s) ?? false} onChange={() => { onChange({ ...trigger, states: toggle(trigger.states, s) }); }} /> {s}</label>)}</div>}
    {trigger.type === "git.ci" && <div className="check-row">{(["success", "failure", "pending"] as const).map((s) =>
      <label key={s} className="check"><input type="checkbox" checked={trigger.statuses?.includes(s) ?? false} onChange={() => { onChange({ ...trigger, statuses: toggle(trigger.statuses, s) }); }} /> {s}</label>)}</div>}
    {trigger.type === "schedule" && <>
      <label className="field"><span>Repeats</span><select value={schedule.frequency} onChange={(e) => {
        // The days belong to one frequency: the server refuses weekdays on a monthly rule.
        setSchedule({ frequency: e.target.value as typeof schedule.frequency, byDay: undefined, byMonthDay: undefined });
      }}>
        <option value="daily">Daily</option><option value="weekly">Weekly</option><option value="monthly">Monthly</option></select></label>
      {schedule.frequency === "weekly" && <fieldset className="choices"><legend>On</legend>{days.map(([day, label]) => <label key={day}>
        <input type="checkbox" checked={weekdays.includes(day)} onChange={() => {
          const next = days.map(([item]) => item).filter((item) => item === day ? !weekdays.includes(day) : weekdays.includes(item));
          // A weekly rule needs a day: the last one stays.
          if (next.length > 0) setSchedule({ byDay: next });
        }} /> {label}</label>)}</fieldset>}
      {/* 32 choices: searchable, typing "15" or "last" finds it (choice overload). */}
      {schedule.frequency === "monthly" && <label className="field"><span>Day of the month</span><SearchSelect
        value={String(schedule.byMonthDay?.length === 1 ? schedule.byMonthDay[0] : schedule.byMonthDay?.length ? "several" : Number(schedule.startDate.slice(8)))}
        onChange={(next) => { if (next !== "several") setSchedule({ byMonthDay: [Number(next)] }); }}
        options={[...((schedule.byMonthDay?.length ?? 0) > 1 ? [{ value: "several", label: schedule.byMonthDay?.join(", ") ?? "" }] : []),
          ...Array.from({ length: 31 }, (_, at) => ({ value: String(at + 1), label: String(at + 1) })), { value: "-1", label: "Last day" }]} /></label>}
      <StartDate value={schedule.startDate} onChange={(startDate) => { setSchedule({ startDate }); }} />
      <TimeField label="At" value={schedule.time} onTime={(time) => { setSchedule({ time }); }} />
      <label className="field"><span>Time zone</span><ZoneInput value={schedule.timeZone} aria-invalid={zone ? true : undefined} aria-describedby={zone ? "schedule-zone-error" : undefined} onChange={(e) => { setSchedule({ timeZone: e.target.value }); }} /></label>
      {/* An error at its field: icon, tint and words, never red ink alone (BUG-06, GLOB-12). */}
      {zone ? <p id="schedule-zone-error" className="notice error at-field">{zone}</p> : schedule.startDate && <p className="hint">{describeRule(schedule)}.</p>}
    </>}
    {trigger.type === "webhook" && <p className="muted">POST JSON (optionally {"{\"issueKey\": \"ENG-1\"}"}) with a unique <code>X-Schoty-Delivery</code>, <code>X-Schoty-Timestamp</code> (Unix seconds), and <code>X-Schoty-Signature: sha256=</code>HMAC-SHA256 of <code>inbound.&lt;timestamp&gt;.&lt;delivery&gt;.&lt;body&gt;</code> with the rule's secret.</p>}
    {trigger.type === "webhook" && children}
  </fieldset>;
}

/**
 * The first day of a schedule, typed as people write it: "2027-01-04", "1/4", "mon", "tomorrow" (Postel's law). The text stays
 * as typed until it is understood; the day it means is said under it, and the rule takes it when the field is left.
 */
function StartDate({ value, onChange }: { value: string; onChange: (day: string) => void }) {
  const [typed, setTyped] = useState<string>();
  const text = typed ?? value;
  const day = parseDate(text, today());
  return <label className="field"><span>Starting</span>
    <input type="text" autoComplete="off" value={text} placeholder="e.g. tomorrow, mon or 2027-01-04" aria-invalid={typed !== undefined && !day ? true : undefined}
      onChange={(e) => { setTyped(e.target.value); const next = parseDate(e.target.value, today()); if (next) onChange(next); }}
      onBlur={() => { if (day) setTyped(undefined); }} />
    {typed !== undefined && (day ? <span className="hint">{formatDay(day)}</span>
      : <span className="notice error at-field">Starting needs a date, like 2027-01-04, 1/4, mon or tomorrow.</span>)}</label>;
}

function StepForm({ project, node, name, problem, onChange, onRemove }: { project: Project; node: AutoNode; name: string; problem: string | undefined; onChange: (n: AutoNode) => void; onRemove: () => void }) {
  return <fieldset>
    <legend>{name}</legend>
    <StepProblem>{problem}</StepProblem>
    <label className="field"><span>Label (optional)</span><input value={node.label ?? ""} maxLength={100} onChange={(e) => { onChange(patch(node, { label: e.target.value || undefined })); }} /></label>
    {node.type === "delay" && <DelayForm node={node} onChange={onChange} />}
    {node.type === "condition" && node.condition && <ConditionForm project={project} condition={node.condition} onChange={(condition) => { onChange({ ...node, condition }); }} />}
    {node.type === "action" && node.action && <ActionForm project={project} action={node.action} refused={Boolean(problem)} onChange={(a) => { onChange({ ...node, action: a }); }} />}
    {/* The id exports and run records use, out of the way: people tell steps apart by number and words. */}
    <details className="folded"><summary><NavIcon name="expand" />Technical details</summary>
      <p className="hint">This step’s id in exported rules and run records: <code>{node.id}</code></p></details>
    <button className="quiet danger" onClick={onRemove}>Remove step</button>
  </fieldset>;
}

function DelayForm({ node, onChange }: { node: AutoNode; onChange: (n: AutoNode) => void }) {
  const seconds = node.delaySeconds ?? 3600;
  // The unit and the text stay as chosen and typed: 120 minutes does not turn into 2 hours while typing (P19-011).
  const [unit, setUnit] = useState(seconds % 86400 === 0 ? 86400 : seconds % 3600 === 0 ? 3600 : 60);
  const [typed, setTyped] = useState<string>();
  // "1.5", "1,5" and "90" are understood (Postel's law); what cannot be is kept as typed and said.
  const amount = (text: string) => parseNumber(text.replace(/^(\d+),(\d{1,2})$/u, "$1.$2"));
  const typedAmount = typed === undefined ? undefined : amount(typed);
  const keepTyped = typed !== undefined && (typed.trim() === "" || typedAmount === undefined || Math.round(typedAmount * unit) === seconds);
  const shown = keepTyped ? typed : String(Number((seconds / unit).toFixed(4)));
  const unclear = typed !== undefined && typed.trim() !== "" && !((typedAmount ?? 0) > 0);
  return <div className="row">
    <label className="field"><span>Wait</span><input type="text" inputMode="decimal" autoComplete="off" value={shown} aria-invalid={unclear || undefined} onChange={(e) => {
      setTyped(e.target.value);
      const next = Math.round((amount(e.target.value) ?? 0) * unit);
      if (next > 0) onChange({ ...node, delaySeconds: next });
    }} onBlur={() => { if (!unclear) setTyped(undefined); }} />
      {unclear && <span className="notice error at-field">Wait needs a number above 0, like 2 or 1.5.</span>}</label>
    <label className="field"><span>Unit</span><select value={unit} onChange={(e) => { setTyped(undefined); setUnit(Number(e.target.value)); }}>
      <option value={60}>minutes</option><option value={3600}>hours</option><option value={86400}>days</option></select></label>
  </div>;
}

/** Edits one test, or "all"/"any" of tests; other shapes are edited as JSON. */
function ConditionForm({ project, condition, onChange }: { project: Project; condition: Condition; onChange: (c: Condition) => void }) {
  const tests = condition.field ? [condition] : condition.all ?? condition.any;
  const simple = tests?.every((t) => t.field) ?? false;
  // The text stays as typed while it says what the condition is; another condition (their version was loaded) replaces it.
  const [json, setJson] = useState({ text: JSON.stringify(condition, null, 2), of: condition });
  if (!sameDoc(json.of, condition)) setJson({ text: JSON.stringify(condition, null, 2), of: condition });
  if (!simple || !tests) {
    return <TextAreaField label="Condition (JSON)" submit={undefined} otherwise={keptBy} rows={6} value={json.text} spellCheck={false} onChange={(e) => {
      const text = e.target.value;
      let next = json.of;
      try { next = JSON.parse(text) as Condition; } catch { /* keep typing */ }
      setJson({ text, of: next });
      if (next !== json.of) onChange(next);
    }} />;
  }
  const mode = condition.any ? "any" : "all";
  const set = (list: Condition[], m = mode) => { onChange(list.length === 1 && !condition.all && !condition.any ? list[0] ?? condition : m === "any" ? { any: list } : { all: list }); };
  return <>
    {tests.length > 1 && <label className="field"><span>Match</span><select value={mode} onChange={(e) => { set(tests, e.target.value); }}>
      <option value="all">all tests</option><option value="any">any test</option></select></label>}
    {tests.map((t, i) => <TestForm key={i} project={project} test={t} onChange={(next) => { set(tests.map((x, j) => j === i ? next : x)); }}
      onRemove={tests.length > 1 ? () => { set(tests.filter((_, j) => j !== i)); } : undefined} />)}
    <button className="quiet" onClick={() => { onChange({ [mode]: [...tests, { field: "priority", op: "in", values: ["high"] }] }); }}>Add test</button>
  </>;
}

function TestForm({ project, test, onChange, onRemove }: { project: Project; test: Condition; onChange: (c: Condition) => void; onRemove: (() => void) | undefined }) {
  const options = useOptions(project);
  const field = test.field ?? "priority";
  const op = test.op ?? "in";
  const choices = options[field];
  // The text stays as typed while it says the same ids, or a comma before the next one could not be typed.
  const [typed, setTyped] = useState("");
  const ids = (text: string) => text.split(",").map((v) => v.trim()).filter(Boolean);
  const values = test.values ?? [];
  return <div className="row automation-test">
    <label className="field"><span>Field</span><SearchSelect value={field} onChange={(next) => {
      const f = next as NonNullable<Condition["field"]>;
      onChange({ field: f, op: opsFor[f][0] ?? "in", values: [] });
    }} options={Object.entries(fieldLabel).map(([value, label]) => ({ value, label }))} /></label>
    <label className="field"><span>Test</span><select value={op} onChange={(e) => { onChange({ ...test, op: e.target.value as NonNullable<Condition["op"]> }); }}>
      {opsFor[field].map((o) => <option key={o} value={o}>{opLabel[o]}</option>)}</select></label>
    {op !== "isEmpty" && op !== "isNotEmpty" && (choices
      ? <div data-field="values"><Picker label="Values" options={choices.map(([id, label]) => ({ id, label }))} selected={values}
        onChange={(next) => { onChange({ ...test, values: next }); }} /></div>
      : <label className="field" data-field="values"><span>{field === "title" ? "Text" : "Values (comma-separated ids)"}</span><input value={field !== "title" && ids(typed).join() === values.join() ? typed : values.join(",")}
        onChange={(e) => { setTyped(e.target.value); onChange({ ...test, values: field === "title" ? [e.target.value] : ids(e.target.value) }); }} /></label>)}
    {onRemove && <button className="quiet danger" onClick={onRemove}>Remove test</button>}
  </div>;
}

/** Choices for condition values and action references in this project. */
function useOptions(project: Project): Partial<Record<NonNullable<Condition["field"]>, [string, string][]>> {
  const types = useProjectTypes(project.id).data ?? [];
  const labels = labelOptions(useProjectLabels(project.id).data);
  const milestones = useMilestones(project.id).data ?? [];
  const statuses = statusesOf(types).map((s): [string, string] => [s.id, s.name]);
  return {
    priority: priorities.map((p) => [p, priorityLabel[p] ?? p]),
    status: statuses,
    statusCategory: Object.entries(categoryLabel),
    type: types.map((t) => [t.type.key, t.type.settings.name]),
    labels: labels.map((l) => [l.id, l.label]),
    milestone: milestones.map((m) => [m.id, m.name]),
  };
}

function ActionForm({ project, action: a, refused, onChange }: { project: Project; action: Action; refused: boolean; onChange: (a: Action) => void }) {
  const options = useOptions(project);
  const templates = useTemplates(project.id).data ?? [];
  const profiles = useAgentProfiles().data ?? [];
  const pipelines = (usePipelines(project.id, a.type === "agent.queue").data ?? []).filter((p) => p.publishedVersion !== undefined);
  return <>
    <label className="field"><span>Action</span><select value={a.type} onChange={(e) => {
      const type = e.target.value as Action["type"];
      onChange(type === "issue.update" ? { type, priority: "high" } : type === "issue.transition" ? { type, toStatus: options.status?.[0]?.[0] ?? "done" }
        : type === "notify" ? { type, recipients: ["assignees"], text: "Please take a look." } : type === "webhook" ? { type }
        : type === "agent.queue" ? patch<Action>({ type }, { agentProfileId: profiles[0]?.id, pipelineId: pipelines[0]?.id })
        : { type, text: type === "issue.create" ? "New issue" : "Automated note" });
    }}>{Object.entries(actionLabel).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select></label>
    {a.type === "issue.update" && <>
      <label className="field"><span>Set priority</span><select value={a.priority ?? ""} onChange={(e) => { onChange(patch(a, { priority: (e.target.value || undefined) as Action["priority"] })); }}>
        <option value="">Keep</option>{priorities.map((p) => <option key={p} value={p}>{priorityLabel[p]}</option>)}</select></label>
      {/* Labels, milestones and statuses are data: searchable lists, the last ones picked first (choice overload, working memory). */}
      <label className="field"><span>Add label</span><SearchSelect value={a.addLabelIds?.[0] ?? ""} recentKey={`recent:labels:${project.id}`}
        onChange={(v) => { onChange(patch(a, { addLabelIds: v ? [v] : undefined })); }}
        options={[{ value: "", label: "None" }, ...(options.labels ?? []).map(([value, label]) => ({ value, label }))]} /></label>
      <label className="field"><span>Milestone</span><SearchSelect value={a.clearMilestone ? "clear" : a.milestoneId ?? ""} onChange={(v) => {
        onChange(patch(a, { milestoneId: v && v !== "clear" ? v : undefined, clearMilestone: v === "clear" || undefined }));
      }} options={[{ value: "", label: "Keep" }, { value: "clear", label: "Clear" }, ...(options.milestone ?? []).map(([value, label]) => ({ value, label, group: "Milestones" }))]} /></label>
      <label className="field"><span>Due in days</span><input type="text" inputMode="numeric" autoComplete="off" value={a.dueInDays ?? ""}
        onChange={(e) => { const days = parseNumber(e.target.value); onChange(patch(a, { dueInDays: e.target.value.trim() === "" || days === undefined ? undefined : Math.min(3650, Math.max(0, Math.round(days))) })); }} /></label>
    </>}
    {a.type === "issue.transition" && <label className="field"><span>Status</span><SearchSelect value={a.toStatus ?? ""} onChange={(v) => { onChange({ ...a, toStatus: v }); }}
      options={(options.status ?? []).map(([value, label]) => ({ value, label }))} /></label>}
    {(a.type === "issue.comment" || a.type === "notify") && <TextAreaField label={a.type === "notify" ? "Message" : "Comment"} submit={undefined} otherwise={keptBy}
      rows={3} maxLength={a.type === "notify" ? 500 : 5000} value={a.text ?? ""} onChange={(e) => { onChange({ ...a, text: e.target.value }); }} />}
    {a.type === "notify" && <div className="check-row">{(["assignees", "creator"] as const).map((r) => <label key={r} className="check">
      <input type="checkbox" checked={a.recipients?.includes(r) ?? false} onChange={() => {
        const list = a.recipients?.includes(r) ? a.recipients.filter((x) => x !== r) : [...(a.recipients ?? []), r];
        onChange({ ...a, recipients: list });
      }} /> {r === "assignees" ? "Assignees" : "Creator"}</label>)}</div>}
    {a.type === "issue.create" && <>
      <label className="field"><span>Title</span><input value={a.text ?? ""} maxLength={500} onChange={(e) => { onChange({ ...a, text: e.target.value }); }} /></label>
      <label className="field"><span>Template</span><SearchSelect value={a.templateId ?? ""} recentKey={`recent:templates:${project.id}`}
        onChange={(v) => { onChange(patch(a, { templateId: v || undefined })); }}
        options={[{ value: "", label: "None" }, ...templates.map((t) => ({ value: t.id, label: t.name }))]} /></label>
    </>}
    {a.type === "agent.queue" && <>
      <label className="field"><span>Agent</span><SearchSelect value={a.agentProfileId ?? ""} recentKey="recent:agents" onChange={(v) => { onChange(patch(a, { agentProfileId: v || undefined })); }}
        options={profiles.map((p) => ({ value: p.id, label: p.displayName, ...(!p.enabled && { hint: "turned off" }) }))} /></label>
      <label className="field"><span>Pipeline</span><SearchSelect value={a.pipelineId ?? ""} recentKey={`recent:pipelines:${project.id}`} onChange={(v) => { onChange(patch(a, { pipelineId: v || undefined })); }}
        options={pipelines.map((p) => ({ value: p.id, label: p.name }))} /></label>
    </>}
    {a.type === "webhook" && <label className="field"><span>URL (https)</span><input type="url" placeholder="https://example.com/hooks/schoty" aria-invalid={refused || undefined} value={a.url ?? ""} onChange={(e) => { onChange(patch(a, { url: e.target.value || undefined })); }} /></label>}
  </>;
}

function DryRun({ project, rule }: { project: Project; rule: Rule }) {
  const { workspace } = useScope();
  const action = useAdminAction();
  const [result, setResult] = useState<components["schemas"]["AutomationDryRun"]>();
  return <section aria-labelledby="dry-run-title">
    <h5 id="dry-run-title">Dry run</h5>
    <Form className="row" action={action} fieldset={false} submit={(fields) => {
      const issueKey = val(fields, "issueKey").trim().toUpperCase();
      // Only the latest run's outcome is shown, so a failed run never sits beside an older result (A10-4).
      setResult(undefined);
      action.run(async () => {
        let issueId: string | undefined;
        if (issueKey) {
          const found = await api.GET("/workspaces/{workspace}/issues/by-key/{issueKey}", { params: { path: { workspace, issueKey } } });
          if (found.response.status === 404) throw fieldError(`There is no issue ${issueKey} in this workspace.`, "issueKey");
          issueId = data(found).id;
        }
        try {
          setResult(data(await api.POST("/workspaces/{workspace}/projects/{project}/automations/{automation}/dry-run", {
            params: { path: { workspace, project: project.id, automation: rule.id } }, body: issueId ? { issueId } : {} })));
        } catch (error) {
          if (problemCode(error) === "validation_failed" || problemCode(error) === "invalid_automation") throw fieldError(issueKey ? `${issueKey} is not in ${project.name}. Choose an issue of this project.` : "Enter the key of an issue to test the rule on.", "issueKey");
          throw error;
        }
      });
    }}>
      <label className="field"><span>Issue key</span><input name="issueKey" placeholder={`${project.key}-1`} /></label>
      <FormError />
      <button type="submit" className="secondary" disabled={action.busy}>Dry run the saved draft</button>
    </Form>
    <Alert>{action.error}</Alert>
    {result && <ol aria-label="Dry run steps">{result.problems.map((p, i) => <li key={`p${String(i)}`} className="danger">{p.message}</li>)}
      {result.steps.map((s) => <li key={s.nodeId}><strong>{stepName(rule.draft, s.nodeId)}:</strong> {s.outcome === "would_fail" ? <span className="danger">{s.description}</span> : s.description}</li>)}
      {result.steps.length === 0 && result.problems.length === 0 && <li>Nothing would run.</li>}</ol>}
  </section>;
}

const stepResult = ({ status, outcome }: Run["steps"][number]) => outcome === "true" || outcome === "false" ? outcome : runStatus[status].toLowerCase();
const runStatus: Record<Run["status"], string> = { queued: "Queued", running: "Running", waiting: "Waiting", succeeded: "Succeeded", failed: "Failed", canceled: "Canceled" };

function Runs({ project, rule, editable }: { project: Project; rule: Rule; editable: boolean }) {
  const { workspace } = useScope();
  const route = useRoute();
  const key = useKey();
  const action = useAdminAction();
  const path = { workspace, project: project.id, automation: rule.id };
  // Names of the live version's steps; a run of an older one may have others, which keep their ID.
  const steps = rule.published ?? rule.draft;
  const runs = useQuery({
    queryKey: key("automations", project.id, rule.id, "runs"),
    refetchInterval: 5000,
    queryFn: async ({ signal }) => data(await api.GET("/workspaces/{workspace}/projects/{project}/automations/{automation}/runs", { params: { path }, signal })).items,
  });
  // Retry and Cancel remove the pressed button: focus goes to the run's status, which says what happened (A15-21). The
  // buttons are only aria-disabled while busy, so a refused request leaves focus on them.
  const changed = async (run: string) => {
    await runs.refetch();
    document.getElementById(`run-status-${run}`)?.focus();
  };
  return <section aria-labelledby="runs-title">
    <h5 id="runs-title">Runs</h5>
    <Alert>{action.error}</Alert>
    {runs.error && !runs.data && <LoadFailed inline what="The runs" error={runs.error} busy={runs.isFetching} onRetry={() => runs.refetch()} />}
    {runs.isPending && <Loading shape="table" rows={2}>Loading runs…</Loading>}
    {runs.data?.length === 0 && <EmptyState className="compact" icon="clock" title="No runs yet.">Each time the published rule’s trigger happens, a run is listed here with what every step did; a dry run above tries it on one issue first.</EmptyState>}
    {(runs.data?.length ?? 0) > 0 && <TableScroll label="Runs" cards><table className="issues">
      <thead><tr><th scope="col">Started</th><th scope="col">Trigger</th><th scope="col">Issue</th><th scope="col">Status</th><th scope="col">Steps</th><th scope="col"><span className="visually-hidden">Actions</span></th></tr></thead>
      <tbody>{runs.data?.map((r) => <tr key={r.id}>
        <td>{formatDateTime(r.createdAt)}</td>
        <td>{(triggerLabel as Partial<Record<string, string>>)[r.triggerType] ?? r.triggerType}{r.depth > 0 && " (caused by another run)"}</td>
        <td>{r.issueKey && <a href={href({ ...route, issue: r.issueKey })} onClick={(event) => { follow(event, { ...route, issue: r.issueKey }); }}>{r.issueKey}</a>}</td>
        <td id={`run-status-${r.id}`} tabIndex={-1} className={r.status === "failed" ? "danger" : undefined}>{runStatus[r.status]}{r.error && <><br /><span className="muted">{r.error}</span></>}</td>
        <td>{r.steps.map((s) => <div key={s.nodeId}>{stepName(steps, s.nodeId)}: {stepResult(s)}</div>)}</td>
        <td>
          {editable && r.status === "failed" && <button className="quiet" aria-disabled={action.busy} onClick={() => {
            action.run(async () => { data(await api.POST("/workspaces/{workspace}/projects/{project}/automations/{automation}/runs/{run}/retry", { params: { path: { ...path, run: r.id } } })); await changed(r.id); });
          }}>Try again</button>}
          {editable && (r.status === "queued" || r.status === "running" || r.status === "waiting") && <button className="quiet danger" aria-disabled={action.busy} onClick={() => {
            action.run(async () => { data(await api.POST("/workspaces/{workspace}/projects/{project}/automations/{automation}/runs/{run}/cancel", { params: { path: { ...path, run: r.id } } })); await changed(r.id); });
          }}>Cancel</button>}
        </td>
      </tr>)}</tbody>
    </table></TableScroll>}
  </section>;
}
