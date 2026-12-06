import { IssueAgentRuns } from "./AgentRuns.tsx";
import { Assist } from "./Assist.tsx";
import { GitLinks } from "./GitLinks.tsx";
import type { components, IssuePatch, RichTextDoc } from "@schoty/sdk";
import { useInfiniteQuery, useQuery, useQueryClient } from "@tanstack/react-query";
import { lazy, Suspense, useState } from "react";
import { api, data, message, problemCode, requestKey, versionTag } from "./api.ts";
import { Alert, useAction } from "./forms.tsx";
import { IssueStatus, TypeLabel } from "./Badges.tsx";
import { docText, isUUID, priorities, priorityLabel, textDoc, useAssignable, useKey, useProjectLabels, useProjectTypes, useRefresh, useScope, type Issue } from "./issues.ts";
import { Picker } from "./Picker.tsx";
import { blockedMessage } from "./rules.ts";
import { navigate, useRoute } from "./route.ts";
import { FieldInputs, fieldChanges, type FieldValues } from "./CustomFields.tsx";
import { usePresence } from "./realtime.tsx";
import { useMilestones } from "./Milestones.tsx";

const DescriptionEditor = lazy(() => import("./Editor.tsx"));
type IssueBacklinkPage = components["schemas"]["IssueBacklinkPage"];

type Draft = { title: string; priority: Issue["priority"]; startDate: string; dueDate: string; milestone: string; assignees: string[]; labels: string[];
  description?: RichTextDoc | undefined; fields: FieldValues };
const draftOf = (issue: Issue): Draft => ({ title: issue.title, priority: issue.priority, startDate: issue.startDate ?? "", dueDate: issue.dueDate ?? "",
  milestone: issue.milestoneId ?? "", assignees: issue.assigneeIds, labels: issue.labelIds, fields: {} });
const sameIds = (a: string[], b: string[]) => a.length === b.length && a.every((id) => b.includes(id));

/**
 * Edits an issue. The draft is based on the version it was loaded from. A newer
 * version from another user replaces a clean draft, but never an edited one:
 * the user sees a notice, and saving reports the conflict for review.
 */
function Properties({ issue, onSaved }: { issue: Issue; onSaved: () => Promise<void> }) {
  const { org } = useScope();
  const [base, setBase] = useState(issue);
  const [draft, setDraft] = useState(() => draftOf(issue));
  const [conflict, setConflict] = useState<number>();
  const [editorKey, setEditorKey] = useState(0);
  const action = useAction();
  const changed = draft.title !== base.title || draft.priority !== base.priority || draft.startDate !== (base.startDate ?? "") ||
    draft.dueDate !== (base.dueDate ?? "") || draft.milestone !== (base.milestoneId ?? "") || draft.description !== undefined || Object.keys(draft.fields).length > 0 ||
    !sameIds(draft.assignees, base.assigneeIds) || !sameIds(draft.labels, base.labelIds);
  const people = (useAssignable(issue.projectId).data ?? []).map((person) => ({ id: person.id, label: person.displayName }));
  const labels = (useProjectLabels(issue.projectId).data ?? []).map((item) => ({ id: item.id, label: item.name }));
  const milestones = useMilestones(issue.projectId).data?.filter((m) => m.state === "open" || m.id === base.milestoneId) ?? [];
  const newer = issue.version > base.version;
  if (newer && !changed && !action.busy) {
    setBase(issue);
    setDraft(draftOf(issue));
    setEditorKey(editorKey + 1);
  }
  const config = useProjectTypes(issue.projectId).data?.find((item) => item.type.key === issue.type);
  const current = Object.fromEntries((base.customFields ?? []).map((item) => [item.fieldId, item.value ?? null]));
  const reset = () => { setConflict(undefined); setBase(issue); setDraft(draftOf(issue)); setEditorKey(editorKey + 1); };

  function save(version: number) {
    void action.run(async () => {
      const body: IssuePatch = {};
      if (draft.title !== base.title) body.title = draft.title.trim();
      if (draft.priority !== base.priority) body.priority = draft.priority;
      if (draft.startDate !== (base.startDate ?? "")) body.startDate = { value: draft.startDate || null };
      if (draft.dueDate !== (base.dueDate ?? "")) body.dueDate = { value: draft.dueDate || null };
      if (draft.milestone !== (base.milestoneId ?? "")) body.milestoneId = { value: draft.milestone || null };
      if (!sameIds(draft.assignees, base.assigneeIds)) body.assigneeIds = draft.assignees;
      if (!sameIds(draft.labels, base.labelIds)) body.labelIds = draft.labels;
      if (draft.description) body.description = draft.description;
      if (Object.keys(draft.fields).length > 0) body.customFields = fieldChanges(draft.fields);
      const result = await api.PATCH("/orgs/{org}/issues/{issue}", {
        params: { path: { org, issue: issue.id }, header: { "If-Match": versionTag(version) } }, body,
      });
      if (result.response.status === 412) {
        setConflict(result.error?.currentVersion);
        return;
      }
      const saved = data(result);
      setConflict(undefined);
      setBase(saved);
      setDraft(draftOf(saved));
      setEditorKey((key) => key + 1);
      await onSaved();
    });
  }

  return <form className="issue-form" onSubmit={(event) => { event.preventDefault(); save(base.version); }}>
    <fieldset disabled={action.busy}>
      {newer && changed && conflict === undefined && <div className="notice" role="status">
        <p>Someone else updated this issue while you were editing. Your edits are kept; saving will ask you to review the change.</p>
        <button type="button" className="secondary" onClick={reset}>Discard my edits and load the update</button>
      </div>}
      <label className="field"><span>Title</span>
        <input value={draft.title} required maxLength={500} onChange={(event) => { setDraft({ ...draft, title: event.target.value }); }} />
      </label>
      <div className="row">
        <label className="field"><span>Priority</span>
          <select value={draft.priority} onChange={(event) => { setDraft({ ...draft, priority: event.target.value as Issue["priority"] }); }}>
            {priorities.map((item) => <option key={item} value={item}>{priorityLabel[item]}</option>)}
          </select>
        </label>
        <label className="field"><span>Start date</span>
          <input type="date" value={draft.startDate} onChange={(event) => { setDraft({ ...draft, startDate: event.target.value }); }} />
        </label>
        <label className="field"><span>Due date</span>
          <input type="date" value={draft.dueDate} onChange={(event) => { setDraft({ ...draft, dueDate: event.target.value }); }} />
        </label>
        {(milestones.length > 0 || draft.milestone !== "") && <label className="field"><span>Milestone</span>
          <select value={draft.milestone} onChange={(event) => { setDraft({ ...draft, milestone: event.target.value }); }}>
            <option value="">None</option>
            {milestones.map((m) => <option key={m.id} value={m.id}>{m.name}{m.state === "closed" ? " (closed)" : ""}</option>)}
          </select>
        </label>}
      </div>
      <div className="row">
        <Picker label="Assignees" options={people} selected={draft.assignees} nameOf={() => "Person without access"}
          onChange={(assignees) => { setDraft({ ...draft, assignees }); }} />
        <Picker label="Labels" options={labels} selected={draft.labels} onChange={(next) => { setDraft({ ...draft, labels: next }); }} />
      </div>
      <FieldInputs project={issue.projectId} config={config} current={current} edits={draft.fields} onChange={(fields) => { setDraft({ ...draft, fields }); }} />
      <div className="field"><span id="description-label">Description</span>
        <Suspense fallback={<p role="status">Loading editor…</p>}>
          <DescriptionEditor key={editorKey} doc={base.description} onChange={(description) => { setDraft((latest) => ({ ...latest, description })); }} />
        </Suspense>
      </div>
      {conflict !== undefined && <div className="notice error" role="alert">
        <p>Someone else changed this issue. Your edits are still here. Review the latest version, then save again or discard your edits.</p>
        <div className="actions">
          <button type="button" onClick={() => { save(conflict); }}>Save my edits over theirs</button>
          <button type="button" className="secondary" onClick={() => { reset(); void onSaved(); }}>Discard my edits</button>
        </div>
      </div>}
      <Alert>{action.error}</Alert>
      <button type="submit" disabled={!changed}>Save changes</button>
    </fieldset>
  </form>;
}

function Transitions({ issue, onChanged }: { issue: Issue; onChanged: () => Promise<void> }) {
  const { org } = useScope();
  const key = useKey();
  const action = useAction();
  const [acknowledge, setAcknowledge] = useState(false);
  const transitions = useQuery({
    queryKey: key("issue", issue.id, "transitions", issue.version),
    queryFn: async ({ signal }) => data(await api.GET("/orgs/{org}/issues/{issue}/transitions", { params: { path: { org, issue: issue.id } }, signal })),
  });
  if (!transitions.data) return transitions.error ? <Alert>{message(transitions.error)}</Alert> : null;
  const warned = transitions.data.warnings.includes("blocked");
  return <div className="transitions">
    {transitions.data.items.length === 0 ? <p className="muted">No transitions are available to you.</p> :
      <div className="actions">{transitions.data.items.map((item) => <button key={item.id} className="secondary" disabled={action.busy || (warned && !acknowledge)}
        onClick={() => void action.run(async () => {
          try {
            data(await api.POST("/orgs/{org}/issues/{issue}/transition", {
              params: { path: { org, issue: issue.id }, header: { "If-Match": versionTag(issue.version), "Idempotency-Key": requestKey() } },
              body: { transitionId: item.id, ...(warned && { acknowledgedWarnings: ["blocked"] }) },
            }));
          } catch (error) {
            const blocked = blockedMessage(error);
            throw blocked ? new Error(blocked) : error;
          }
          setAcknowledge(false);
          await onChanged();
        })}>{item.name}</button>)}</div>}
    {warned && <label className="check"><input type="checkbox" checked={acknowledge} onChange={(event) => { setAcknowledge(event.target.checked); }} />
      This issue has open blockers. Change its status anyway.</label>}
    <Alert>{action.error}</Alert>
  </div>;
}

/** Approvals of the issue's current status (ADR 0055): who approved, approve, withdraw. */
function Approvals({ issue, canApprove, onStale }: { issue: Issue; canApprove: boolean; onStale: () => Promise<void> }) {
  const { org, user } = useScope();
  const key = useKey();
  const client = useQueryClient();
  const action = useAction();
  const list = useQuery({
    queryKey: key("issue", issue.id, "approvals"),
    queryFn: async ({ signal }) => data(await api.GET("/orgs/{org}/issues/{issue}/approvals", { params: { path: { org, issue: issue.id } }, signal })).items,
  });
  const mine = list.data?.some((item) => item.userId === user) ?? false;
  const change = (approve: boolean) => void action.run(async () => {
    const params = { path: { org, issue: issue.id }, header: { "If-Match": versionTag(issue.version) } };
    const result = approve ? await api.POST("/orgs/{org}/issues/{issue}/approvals", { params }) : await api.DELETE("/orgs/{org}/issues/{issue}/approvals/mine", { params });
    if (result.response.status === 412) {
      await onStale();
      throw new Error("The issue changed since you opened it. Review it, then try again.");
    }
    client.setQueryData(key("issue", issue.id, "approvals"), data(result).items);
  });
  return <section aria-labelledby="approvals-title">
    <h3 id="approvals-title">Approvals</h3>
    {list.error && <Alert>{message(list.error)}</Alert>}
    {list.data && (list.data.length === 0 ? <p className="muted">No one has approved this status yet.</p> :
      <ul className="records" aria-label="Approved by">{list.data.map((item) => <li key={item.userId}>
        <strong>{item.userId === user ? "You" : item.displayName}</strong> <time className="muted" dateTime={item.approvedAt}>{new Date(item.approvedAt).toLocaleString()}</time>
      </li>)}</ul>)}
    {list.data && <div className="actions">
      {mine ? <button className="secondary" disabled={action.busy} onClick={() => { change(false); }}>Withdraw my approval</button>
        : canApprove && <button className="secondary" disabled={action.busy} onClick={() => { change(true); }}>Approve</button>}
    </div>}
    <Alert>{action.error}</Alert>
  </section>;
}

/** Watching sends comment, status and approval notifications about the issue (ADR 0056). */
function WatchToggle({ issue }: { issue: Issue }) {
  const { org } = useScope();
  const key = useKey();
  const client = useQueryClient();
  const action = useAction();
  const watch = useQuery({
    queryKey: key("issue", issue.id, "watch"),
    queryFn: async ({ signal }) => data(await api.GET("/orgs/{org}/issues/{issue}/watch", { params: { path: { org, issue: issue.id } }, signal })).watching,
  });
  if (watch.data === undefined) return watch.error ? <Alert>{message(watch.error)}</Alert> : null;
  const watching = watch.data;
  return <>
    <button className="secondary" aria-pressed={watching} disabled={action.busy} onClick={() => void action.run(async () => {
      const params = { params: { path: { org, issue: issue.id } } };
      const next = data(watching ? await api.DELETE("/orgs/{org}/issues/{issue}/watch", params) : await api.PUT("/orgs/{org}/issues/{issue}/watch", params));
      client.setQueryData(key("issue", issue.id, "watch"), next.watching);
    })}>Watch issue</button>
    <Alert>{action.error}</Alert>
  </>;
}

function Comments({ issue }: { issue: Issue }) {
  const { org } = useScope();
  const key = useKey();
  const action = useAction();
  const [text, setText] = useState("");
  const comments = useQuery({
    queryKey: key("issue", issue.id, "comments"),
    queryFn: async ({ signal }) => data(await api.GET("/orgs/{org}/issues/{issue}/comments", { params: { path: { org, issue: issue.id }, query: { limit: 100 } }, signal })).items,
  });
  return <section aria-labelledby="comments-title">
    <h3 id="comments-title">Comments</h3>
    {comments.error && <Alert>{message(comments.error)}</Alert>}
    <ol className="records">{(comments.data ?? []).map((item) => <li key={item.id}>
      {item.authorName && <p><strong>{item.authorName}</strong></p>}
      <p>{item.deletedAt ? <em>Deleted comment</em> : item.body ? docText(item.body) : ""}</p>
      <time className="muted" dateTime={item.createdAt}>{new Date(item.createdAt).toLocaleString()}</time>
    </li>)}</ol>
    <form onSubmit={(event) => {
      event.preventDefault();
      void action.run(async () => {
        data(await api.POST("/orgs/{org}/issues/{issue}/comments", {
          params: { path: { org, issue: issue.id }, header: { "If-Match": versionTag(issue.version), "Idempotency-Key": requestKey() } }, body: { body: textDoc(text) },
        }));
        setText("");
        await comments.refetch();
      });
    }}>
      <fieldset disabled={action.busy}>
        <label className="field"><span>Add a comment</span><textarea rows={3} required value={text} onChange={(event) => { setText(event.target.value); }} /></label>
        <Alert>{action.error}</Alert>
        <button type="submit">Comment</button>
      </fieldset>
    </form>
  </section>;
}

/** Links of installed plugins (ADR 0053), built by the server from ids only; opened in a new tab without referrer. */
function PluginLinks({ issue }: { issue: Issue }) {
  const { org } = useScope();
  const key = useKey();
  const links = useQuery({
    queryKey: key("issue", issue.id, "plugin-links"),
    queryFn: async ({ signal }) => data(await api.GET("/orgs/{org}/issues/{issue}/plugin-links", { params: { path: { org, issue: issue.id } }, signal })).items,
  });
  // Only https links are rendered, whatever the server sends.
  const safe = (links.data ?? []).filter((link) => { try { return new URL(link.url).protocol === "https:"; } catch { return false; } });
  if (safe.length === 0) return links.error ? <Alert>{message(links.error)}</Alert> : null;
  return <section aria-labelledby="plugin-links-title">
    <h3 id="plugin-links-title">Plugin links</h3>
    <ul className="records">{safe.map((link) => <li key={`${link.installId}:${link.url}`}>
      <a href={link.url} target="_blank" rel="noopener noreferrer">{link.label}<span className="visually-hidden"> (opens in a new tab)</span></a>
      <span className="muted"> · {link.pluginName}</span>
    </li>)}</ul>
  </section>;
}

function Children({ issue }: { issue: Issue }) {
  const { org } = useScope();
  const key = useKey();
  const route = useRoute();
  const children = useQuery({
    queryKey: key("issue", issue.id, "children"),
    queryFn: async ({ signal }) => data(await api.GET("/orgs/{org}/issues/{issue}/children", { params: { path: { org, issue: issue.id } }, signal })).items,
  });
  if (!children.data?.length) return null;
  return <section aria-labelledby="children-title">
    <h3 id="children-title">Child issues</h3>
    <ul className="records">{children.data.map((child) => <li key={child.id}>
      <button className="quiet link" onClick={() => { navigate({ ...route, issue: child.key }); }}><code>{child.key}</code> {child.title}</button>
    </li>)}</ul>
  </section>;
}

/** Readable issues whose description or comments reference this one (ADR 0060), newest first. */
function ReferencedBy({ issue }: { issue: Issue }) {
  const { org } = useScope();
  const key = useKey();
  const route = useRoute();
  const sources = useInfiniteQuery({
    queryKey: key("issue", issue.id, "referenced-by"),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (page: IssueBacklinkPage) => page.nextCursor,
    queryFn: async ({ pageParam, signal }): Promise<IssueBacklinkPage> => data(await api.GET("/orgs/{org}/issues/{issue}/referenced-by", {
      params: { path: { org, issue: issue.id }, query: { limit: 50, ...(pageParam && { cursor: pageParam }) } }, signal,
    })),
  });
  const items = sources.data?.pages.flatMap((page) => page.items) ?? [];
  if (sources.isPending) return <p role="status" className="muted">Loading references…</p>;
  if (items.length === 0) return sources.error ? <Alert>{message(sources.error)}</Alert> : null;
  return <section aria-labelledby="referenced-by-title">
    <h3 id="referenced-by-title">Referenced by</h3>
    <ul className="records">{items.map((item) => <li key={`${item.issueId}:${item.commentId ?? ""}`}>
      <button className="quiet link" onClick={() => { navigate({ ...route, issue: item.key }); }}><code>{item.key}</code> {item.title}</button>
      <span className="muted"> · {item.statusName ?? item.status} · {item.source === "comment" ? "in a comment" : "in the description"}</span>
    </li>)}</ul>
    {sources.error && <Alert>{message(sources.error)}</Alert>}
    {sources.hasNextPage && <button className="secondary" disabled={sources.isFetchingNextPage} onClick={() => void sources.fetchNextPage()}>Load more</button>}
  </section>;
}

export function IssueDetail({ reference }: { reference: string }) {
  const { org, projects, user } = useScope();
  const key = useKey();
  const refresh = useRefresh();
  const route = useRoute();
  const action = useAction();
  const issue = useQuery({
    queryKey: key("issue", reference),
    queryFn: async ({ signal }) => isUUID(reference)
      ? data(await api.GET("/orgs/{org}/issues/{issue}", { params: { path: { org, issue: reference } }, signal }))
      : data(await api.GET("/orgs/{org}/issues/by-key/{issueKey}", { params: { path: { org, issueKey: reference } }, signal })),
  });
  const types = useProjectTypes(issue.data?.projectId).data;
  const viewers = usePresence(issue.data?.id, user);
  const close = () => { navigate({ ...route, issue: undefined }); };
  const current = issue.data;
  const project = projects.find((item) => item.id === current?.projectId);

  function trash(detachChildren: boolean) {
    if (!current) return;
    void action.run(async () => {
      const result = await api.DELETE("/orgs/{org}/issues/{issue}", {
        params: { path: { org, issue: current.id }, query: { detachChildren },
          header: { "If-Match": versionTag(current.version), "Idempotency-Key": requestKey() } },
      });
      if (result.error?.code === "issue_hierarchy_conflict" && !detachChildren) {
        if (confirm(`${current.key} has child issues. Move them to the top level and trash ${current.key}?`)) trash(true);
        return;
      }
      if (!result.response.ok) data(result);
      await refresh();
      close();
    });
  }

  return <aside className="detail" aria-labelledby="detail-title">
    <header className="detail-head">
      <h2 id="detail-title">{current ? <><code>{current.key}</code> {current.title}</> : "Issue"}</h2>
      <button className="quiet" onClick={close} aria-label="Close issue">×</button>
    </header>
    {viewers.length > 0 && <p className="presence" role="status">Also viewing: {viewers.map((viewer) => viewer.displayName).join(", ")}</p>}
    {issue.error && <Alert>{problemCode(issue.error) === "not_found" ? "This issue is not available." : message(issue.error)}</Alert>}
    {issue.isPending && <p role="status">Loading issue…</p>}
    {current && <>
      <dl className="facts">
        <div><dt>Project</dt><dd>{project?.name ?? "—"}</dd></div>
        <div><dt>Type</dt><dd><TypeLabel types={types} type={current.type} /></dd></div>
        <div><dt>Status</dt><dd><IssueStatus types={types} issue={current} /></dd></div>
        <div><dt>Updated</dt><dd><time dateTime={current.updatedAt}>{new Date(current.updatedAt).toLocaleString()}</time></dd></div>
      </dl>
      <div className="actions"><WatchToggle issue={current} /></div>
      <Transitions issue={current} onChanged={refresh} />
      <Approvals issue={current} canApprove={project?.capabilities.mutateIssues ?? false} onStale={refresh} />
      <Properties key={current.id} issue={current} onSaved={refresh} />
      <Children issue={current} />
      <ReferencedBy issue={current} />
      <Assist issue={current} />
      <IssueAgentRuns issue={current} />
      <GitLinks issue={current} />
      <PluginLinks issue={current} />
      <Comments issue={current} />
      <Alert>{action.error}</Alert>
      <div className="actions">
        <button className="secondary" disabled={action.busy} onClick={() => void action.run(async () => {
          const blob = data(await api.GET("/orgs/{org}/issues/{issue}/markdown", { params: { path: { org, issue: current.id } }, parseAs: "blob" }));
          const url = URL.createObjectURL(blob);
          const link = document.createElement("a");
          link.href = url;
          link.download = `${current.key}.md`;
          link.click();
          URL.revokeObjectURL(url);
        })}>Download as Markdown</button>
        <button className="secondary danger" disabled={action.busy} onClick={() => { trash(false); }}>Move to trash</button>
      </div>
    </>}
  </aside>;
}
