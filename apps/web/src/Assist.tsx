import type { components } from "@schoty/sdk";
import { useQuery } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import { Dialog, DialogActions } from "./Dialog.tsx";
import { api, data, requestKey } from "./api.ts";
import { assistFields, money } from "./admin/AI.tsx";
import { Alert, Form, FormError, useAction } from "./forms.tsx";
import { useRefresh, useScope, type Issue } from "./issues.ts";
import { assistProvidersRead } from "./issueReads.ts";
import { useLate } from "./late.tsx";
import { useMay } from "./may.ts";
import { Button } from "./ux/Button.tsx";
import { Section } from "./ux/Layout.tsx";
import { SearchSelect } from "./ux/SearchSelect.tsx";
import { recentIds } from "./ux/remember.ts";

type Field = components["schemas"]["AssistField"];
type Usage = components["schemas"]["AssistUsage"];
type Mode = "summary" | "subtasks";

/**
 * Issue AI assist: summary and subtask suggestions from the fields the user chooses (ADR 0045). Suggesting subtasks spends the
 * workspace's budget on something only people who can create issues there can use, so only they are offered it (P17-003, P23-025).
 */
export function Assist({ issue }: { issue: Issue }) {
  const [mode, setMode] = useState<Mode>();
  const { edit } = useMay(issue.projectId);
  const providers = useQuery(assistProvidersRead(useScope()));
  const usable = (providers.data ?? []).filter((p) => p.allowedFields.length > 0);
  const late = useLate("AI assist", providers, usable.length === 0);
  if (late) return late;
  if (usable.length === 0) return null;
  // A titled section like the others in the column, its two actions at the end of its head (Laws of UX: similarity, proximity).
  return <Section level={2} title="AI assist" className="assist" description="A summary or sub-issues suggested from the fields you choose to send."
    actions={<>
      <button type="button" className="secondary" onClick={() => { setMode("summary"); }}>Summarize</button>
      {edit && <button type="button" className="secondary" onClick={() => { setMode("subtasks"); }}>Suggest sub-issues</button>}
    </>}>
    {mode && <AssistDialog issue={issue} mode={mode} providers={usable} onClose={() => { setMode(undefined); }} />}
  </Section>;
}

/** The fields ticked at first: the title, else all that the provider may receive. */
const startWith = (provider: components["schemas"]["AssistProvider"] | undefined): Field[] =>
  !provider || provider.allowedFields.includes("title") ? ["title"] : provider.allowedFields;

function AssistDialog({ issue, mode, providers, onClose }: {
  issue: Issue; mode: Mode; providers: components["schemas"]["AssistProvider"][]; onClose: () => void;
}) {
  const { workspace } = useScope();
  const refresh = useRefresh();
  const action = useAction();
  const create = useAction();
  // The provider used last on this device, else the first (Parkinson's law: prefilled).
  const [providerId, setProviderId] = useState(() => recentIds(`recent:assist-provider:${workspace}`).find((id) => providers.some((p) => p.id === id)) ?? providers[0]?.id ?? "");
  const [fields, setFields] = useState<Field[]>(() => startWith(providers.find((p) => p.id === providerId) ?? providers[0]));
  const [result, setResult] = useState<{ summary?: string; subtasks?: string[]; usage: Usage }>();
  const [created, setCreated] = useState<Record<string, string>>({});
  // A small window shows only part of the dialog: the answer comes into view above the buttons, which stay at its foot.
  const answer = useRef<HTMLDivElement>(null);
  useEffect(() => { if (result) answer.current?.scrollIntoView({ block: "nearest" }); }, [result]);
  const provider = providers.find((p) => p.id === providerId);
  const allowed = assistFields.filter((f) => provider?.allowedFields.includes(f.id));
  const chosen = fields.filter((f) => provider?.allowedFields.includes(f));
  const path = { workspace, issue: issue.id };

  return <Dialog title={mode === "summary" ? "Summarize issue" : "Suggest sub-issues"} context={`${issue.key} ${issue.title}`} onClose={onClose}>
    <Form action={action} submit={() => {
      // An earlier answer stays until the new one replaces it, so the dialog does not shrink and grow under the pointer.
      void action.run(async () => {
        const body = { providerId, fields: chosen };
        setResult(mode === "summary"
          ? data(await api.POST("/workspaces/{workspace}/issues/{issue}/ai/summary", { params: { path }, body }))
          : data(await api.POST("/workspaces/{workspace}/issues/{issue}/ai/subtasks", { params: { path }, body })));
      });
    }}>
      {/* The providers are the workspace's, as many as it set up: searchable, the last one used first (choice overload). */}
      <label className="field"><span>Provider</span>
        <SearchSelect value={providerId} recentKey={`recent:assist-provider:${workspace}`} options={providers.map((p) => ({ value: p.id, label: p.name, hint: p.model }))}
          onChange={(value) => {
            const next = providers.find((p) => p.id === value);
            setProviderId(value);
            // What was ticked stays, unless this provider may receive none of it (P23-012).
            if (!fields.some((field) => next?.allowedFields.includes(field))) setFields(startWith(next));
          }} />
      </label>
      <fieldset className="checks" aria-describedby="assist-fields-note">
        <legend>Fields to send</legend>
        <p id="assist-fields-note" className="muted">Only the fields you check leave this server, and only to the chosen provider.</p>
        <div className="check-row">{allowed.map((f) => <label key={f.id} className="check">
          <input type="checkbox" checked={fields.includes(f.id)}
            onChange={(event) => { setFields(event.target.checked ? [...fields, f.id] : fields.filter((x) => x !== f.id)); }} /> {f.label}
        </label>)}</div>
      </fieldset>
      <FormError />
      {chosen.length === 0 && <p id="assist-none" className="hint">Tick at least one field to send.</p>}
      {result && <div ref={answer} role="status" aria-label="Result" className="assist-result">
        {result.summary !== undefined && <p className="assist-summary">{result.summary}</p>}
        {result.subtasks && <ul className="records" aria-label="Suggested sub-issues">{result.subtasks.map((title) => <li key={title} className="trash-row assist-row">
          <span>{title}</span>
          {created[title]
            ? <span className="muted">Created {created[title]}</span>
            : <button type="button" className="secondary" disabled={create.busy} onClick={() => void create.run(async () => {
              const child = data(await api.POST("/workspaces/{workspace}/issues", {
                params: { path: { workspace }, header: { "Idempotency-Key": requestKey() } }, body: { projectId: issue.projectId, parentId: issue.id, title },
              }));
              setCreated((c) => ({ ...c, [title]: child.key }));
              await refresh();
            })}>Create<span className="visually-hidden"> sub-issue {title}</span></button>}
        </li>)}</ul>}
        <Alert>{create.error}</Alert>
        <p className="muted">Generated by a model; check it before relying on it. {usageText(result.usage)}</p>
      </div>}
      {/* Busy, it says "Asking…" at once in the width of its own words, so Cancel stays where it is (Doherty). */}
      <DialogActions cancel={result ? "Done" : "Cancel"}><Button type="submit" busy={action.busy} busyLabel="Asking…" disabled={chosen.length === 0} aria-describedby={chosen.length === 0 ? "assist-none" : undefined}>
        {mode === "summary" ? "Summarize" : "Suggest sub-issues"}</Button></DialogActions>
    </Form>
  </Dialog>;
}

function usageText(u: Usage) {
  const tokens = u.inputTokens !== undefined && u.outputTokens !== undefined ? `${(u.inputTokens + u.outputTokens).toLocaleString()} tokens` : "Tokens not reported";
  return `${tokens}; cost ${u.costMinor !== undefined ? money(u.costMinor, u.currency) : "unknown"}.`;
}
