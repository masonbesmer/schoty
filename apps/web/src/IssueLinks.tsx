import type { components } from "@schoty/sdk";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useCallback, useEffect, useId, useRef, useState } from "react";
import { flushSync } from "react-dom";
import type { AttachedLink } from "./Editor.tsx";
import { IssueSearch, type IssueRef } from "./NewIssuePopups.tsx";
import { announce } from "./announce.tsx";
import { api, data, message, pages, requestKey, versionTag } from "./api.ts";
import { Dialog } from "./Dialog.tsx";
import { Alert, useAction } from "./forms.tsx";
import { useKey, useRefresh, useScope, type Issue } from "./issues.ts";
import { href, useRoute, follow } from "./route.ts";
import { CloseIcon } from "./icons/issue-chrome.tsx";
import { IssueIcon } from "./icons/issue-view.tsx";
import { formatDate } from "./time.ts";

type Attachment = components["schemas"]["IssueAttachment"];
type Relation = components["schemas"]["IssueRelation"];
type RelationKind = components["schemas"]["IssueRelationKind"];

/** Sizes in binary units, as the server counts them: 26214400 bytes reads "25 MB". */
export function fileSize(bytes: number) {
  const [unit, size] = bytes >= 1 << 20 ? ["MB", bytes / (1 << 20)] : bytes >= 1 << 10 ? ["KB", bytes / (1 << 10)] : ["bytes", bytes];
  return `${Number.isInteger(size) || unit === "bytes" ? String(Math.round(size)) : size.toFixed(1)} ${unit}`;
}

/**
 * Why a file is over the size limit. Where both sizes round to the same text ("1.0 MB" and "1 MB"), the exact bytes are
 * given too, so the refusal does not read as allowed (A05-8).
 */
export function tooLarge(name: string, size: number, limit: number) {
  const [shown, most] = [fileSize(size), fileSize(limit)];
  const exact = parseFloat(shown) === parseFloat(most) && shown.endsWith(most.split(" ")[1] ?? "");
  return exact ? `${name} is ${size.toLocaleString("en")} bytes; files can be at most ${limit.toLocaleString("en")} bytes (${most}).`
    : `${name} is ${shown}; files can be at most ${most}.`;
}

/**
 * A file name as shown: without text-direction controls (U+202E and the rest of Bidi_Control), which would let
 * "\u202Egnp.exe" read as "exe.png" (A05-6). The server refuses them in new names; older names may still hold them.
 */
export const fileName = (name: string) => name.replace(/[\u061C\u200E\u200F\u202A-\u202E\u2066-\u2069]/gu, "");

/** An attachment's content, on this origin: the session's cookie authenticates it (ADR 0108). */
export const attachmentPath = (workspace: string, issue: string, attachment: string) => `/api/v2/workspaces/${workspace}/issues/${issue}/attachments/${attachment}/content`;
/** The types the server serves inline once it has verified them, so they may be shown as images. */
export const inlineImage = (media: string | undefined) => media === "image/png" || media === "image/jpeg" || media === "image/gif";
const ATTACHMENT_SRC = /^schoty-attachment:([0-9a-f-]{36})$/u;

/**
 * Where an image in the issue's text or comments loads from (ADR 0108): a `schoty-attachment:<id>` image is the issue's
 * attachment served inline; nothing else is fetched (undefined), so an https image shows as a link instead (A05-11).
 */
export const imageSource = (workspace: string, issue: string) => (src: string) => {
  const id = ATTACHMENT_SRC.exec(src)?.[1];
  return id ? `${attachmentPath(workspace, issue, id)}?inline=true` : undefined;
};

/** The issue's attachments, shared by the Attachments list and the editors' paste check. */
function useAttachmentList(issue: string) {
  const { workspace } = useScope();
  const key = useKey();
  return useQuery({
    queryKey: key("issue", issue, "attachments"),
    queryFn: async ({ signal }) => pages(async (cursor) => data(await api.GET("/workspaces/{workspace}/issues/{issue}/attachments", {
      params: { path: { workspace, issue }, query: { limit: 100, ...(cursor && { cursor }) } }, signal }))),
  });
}

/**
 * Which attachment images text pasted into this issue's description or comments may keep (A05-14): the issue's own
 * verified images, the only ones the server takes (ADR 0108). Another issue's image becomes its file name. Stable, so an
 * editor made once reads the latest list.
 */
export function useOwnImages(issue: string): (id: string) => boolean {
  const files = useAttachmentList(issue);
  const own = useRef(new Set<string>());
  useEffect(() => { own.current = new Set((files.data ?? []).filter((item) => item.state === "ready" && inlineImage(item.mediaType)).map((item) => item.id)); }, [files.data]);
  return useCallback((id: string) => own.current.has(id), []);
}

/**
 * Each issue's field saves in flight in this tab (useSave), so an upload or a comment started while the description
 * saves waits for it and sends the version it made (A05-15): the person's own edit is no change "since it was loaded".
 */
const saving = new Map<string, Promise<unknown>>();
export const trackSave = (issue: string, save: Promise<unknown>) => { saving.set(issue, save); };
/** The issue's version once this tab's saves of it are done: the newer of `issue.version` and what they saved. */
export async function settledVersion(issue: Pick<Issue, "id" | "version">): Promise<number> {
  const outcome = await saving.get(issue.id)?.catch(() => undefined) as { saved?: Pick<Issue, "version"> } | undefined;
  return Math.max(issue.version, outcome?.saved?.version ?? 0);
}

/** Finds a readable issue by key for the editor's typed keys (ADR 0109); undefined when there is none the reader may see. */
export function useIssueKeys() {
  const { workspace } = useScope();
  return useCallback(async (issueKey: string) => {
    const found = await api.GET("/workspaces/{workspace}/issues/by-key/{issueKey}", { params: { path: { workspace, issueKey } } });
    return found.data ? { id: found.data.id, key: issueKey } : undefined;
  }, [workspace]);
}

const hex = (buffer: ArrayBuffer) => [...new Uint8Array(buffer)].map((byte) => byte.toString(16).padStart(2, "0")).join("");

/** A 412 on the issue: reload it, so the next try sends the current version. */
async function stale(result: { response: Response }, refresh: () => Promise<void>) {
  if (result.response.status !== 412) return;
  await refresh();
  throw new Error("This issue changed since it was loaded. It has been reloaded; try again.");
}

/** The button of the issue view's action row that opens a form (ADR 0084), where focus goes when its list empties. */
/** Where focus goes when the thing it was on is gone: the description's Attach files button, or the issue's "…" button. */
const opener = (form: "files" | "relation") => document.querySelector<HTMLElement>(form === "files"
  ? '.issue-view .description-field button[aria-label="Attach files"]' : ".issue-view .issue-tools [data-issue-menu]");

/**
 * The issue's attachments (V12-8): download, and delete for the uploader or a project manager. Nothing is drawn
 * while there are none; uploading is the action row's "Attach files" (`AttachForm`).
 */
export function Attachments({ issue, can }: { issue: Issue; can: { mutate: boolean; administer: boolean } }) {
  const { workspace, user } = useScope();
  const id = useId();
  const [removing, setRemoving] = useState<Attachment>();
  const files = useAttachmentList(issue.id);
  const close = (deleted: boolean) => {
    const trigger = removing && document.querySelector<HTMLElement>(`[data-attachment="${removing.id}"] button`);
    flushSync(() => { setRemoving(undefined); });
    (deleted || !trigger?.isConnected ? opener("files") : trigger)?.focus();
  };
  const items = files.data ?? [];
  if (items.length === 0) return files.error ? <Alert>{message(files.error)}</Alert> : null;
  return <section aria-labelledby={`${id}-title`} className="attachments">
    <h3 aria-level={2} id={`${id}-title`}>Attachments</h3>
    {files.error && <Alert>{message(files.error)}</Alert>}
    <ul className="records">{items.map((item) => <li key={item.id} data-attachment={item.id}>
      {/* A verified PNG, JPEG or GIF shows a thumbnail (A17-20); the name beside it is the link. */}
      {item.state === "ready" && inlineImage(item.mediaType) && <img className="attachment-thumb" alt="" loading="lazy"
        src={`${attachmentPath(workspace, issue.id, item.id)}?inline=true`} />}
      <a href={attachmentPath(workspace, issue.id, item.id)} download={fileName(item.name)}>{fileName(item.name)}</a>
      <span className="muted"> · {fileSize(item.byteSize)} · <time dateTime={item.createdAt}>{formatDate(item.createdAt)}</time></span>
      {can.mutate && (item.uploaderId === user || can.administer) && <button type="button" className="quiet" onClick={() => { setRemoving(item); }}>
        Delete<span className="visually-hidden"> {fileName(item.name)}</span></button>}
    </li>)}</ul>
    {removing && <DeleteAttachment issue={issue} attachment={removing} onClose={close} />}
  </section>;
}

/**
 * Uploads one file in three steps (reserve with the file's size and SHA-256, send the bytes, complete) and resolves to
 * the attachment. A file over the instance's limit (ADR 0075) is refused before it is read; the server refuses it again
 * on reserve. Used by `AttachForm` and the description's Attach button.
 */
export function useUpload(issue?: Pick<Issue, "id" | "version">) {
  const { workspace } = useScope();
  const key = useKey();
  const refresh = useRefresh();
  const limit = useQuery({ queryKey: key("instance"), staleTime: Infinity, queryFn: async ({ signal }) => data(await api.GET("/instance", { signal })).attachmentMaxBytes });
  // An issue created just now (the New issue dialog's staged files) is passed per call.
  const upload = async (file: File, target: Pick<Issue, "id" | "version"> | undefined = issue) => {
    if (!target) throw new Error("There is no issue to attach the file to.");
    const path = (attachment: string) => ({ workspace, issue: target.id, attachment });
    const name = fileName(file.name);
    if (limit.data !== undefined && file.size > limit.data) throw new Error(tooLarge(name, file.size, limit.data));
    if (file.size === 0) throw new Error(`${name} is empty.`);
    const sha256 = hex(await crypto.subtle.digest("SHA-256", await file.arrayBuffer()));
    const initiated = await api.POST("/workspaces/{workspace}/issues/{issue}/attachments/initiate", {
      params: { path: { workspace, issue: target.id }, header: { "If-Match": versionTag(await settledVersion(target)), "Idempotency-Key": requestKey() } },
      body: { name: file.name, byteSize: file.size, sha256 },
    });
    await stale(initiated, refresh);
    // The server's name rule (A05-9), said like the size messages above instead of "Check the issue fields."
    if (initiated.error?.fieldErrors?.some((item) => item.field === "name")) {
      throw new Error(`${name} cannot be attached under this name: a file name may not contain / or \\, control or text-direction characters, or more than 255 characters.`);
    }
    const reserved = data(initiated);
    let version = reserved.version;
    let completed: Attachment;
    try {
      version = data(await api.PUT("/workspaces/{workspace}/issues/{issue}/attachments/{attachment}/content", {
        params: { path: path(reserved.id), header: { "If-Match": versionTag(version) } },
        body: file as unknown as string, bodySerializer: (body: unknown) => body as Blob, headers: { "Content-Type": "application/octet-stream" },
      })).version;
      completed = data(await api.POST("/workspaces/{workspace}/issues/{issue}/attachments/{attachment}/complete", {
        params: { path: path(reserved.id), header: { "If-Match": versionTag(version), "Idempotency-Key": requestKey() } },
      }));
    } catch (error) {
      // Release the reservation so it does not hold quota until it expires; the first error is the one to show.
      await api.DELETE("/workspaces/{workspace}/issues/{issue}/attachments/{attachment}", { params: { path: path(reserved.id), header: { "If-Match": versionTag(version) } } }).catch(() => undefined);
      throw error;
    }
    return completed;
  };
  return { upload, limit };
}

/**
 * The insert row's Attach (ADR 0086, ADR 0108), for the description and the comment box: the files join the issue's
 * attachments, and each that uploaded is inserted at the cursor, a verified image as an image and anything else as a
 * link. Failures are reported in `error`.
 */
export function useAttach(issue: Pick<Issue, "id" | "version">) {
  const { workspace } = useScope();
  const key = useKey();
  const client = useQueryClient();
  const { upload } = useUpload(issue);
  const [error, setError] = useState("");
  const attach = async (files: File[]) => {
    setError("");
    const links: AttachedLink[] = [];
    const failed: string[] = [];
    for (const file of files) {
      try {
        const done = await upload(file);
        links.push({ name: fileName(file.name), href: new URL(attachmentPath(workspace, issue.id, done.id), location.origin).href,
          image: inlineImage(done.mediaType) ? done.id : undefined });
      } catch (problem) { failed.push(message(problem)); }
    }
    await client.invalidateQueries({ queryKey: key("issue", issue.id) });
    if (links.length) announce(links.length === 1 ? "Attached 1 file." : `Attached ${String(links.length)} files.`);
    setError(failed.join(" "));
    return links;
  };
  return { attach, error };
}

/** The action row's "Attach files" form; closes once every chosen file is attached. */
export function AttachForm({ issue, onDone }: { issue: Issue; onDone: () => void }) {
  const key = useKey();
  const client = useQueryClient();
  const id = useId();
  const action = useAction();
  const [progress, setProgress] = useState("");
  const { upload: send, limit } = useUpload(issue);
  const upload = (file: File) => { setProgress(`Uploading ${fileName(file.name)}…`); return send(file); };
  return <div className="attach-form">
    <label className="field"><span>Choose files</span>
      <input type="file" multiple disabled={action.busy} autoFocus data-autofocus aria-describedby={`${id}-limit`} onChange={(event) => {
        const chosen = [...(event.currentTarget.files ?? [])];
        event.currentTarget.value = "";
        void action.run(async () => {
          const failed: string[] = [];
          let done = 0;
          for (const file of chosen) {
            try { await upload(file); done++; } catch (error) { failed.push(message(error)); }
          }
          setProgress("");
          await client.invalidateQueries({ queryKey: key("issue", issue.id) });
          if (done) announce(done === 1 ? "Attached 1 file." : `Attached ${String(done)} files.`);
          if (failed.length) throw new Error(failed.join(" "));
          onDone();
        });
      }} /></label>
    <span id={`${id}-limit`} className="hint">{limit.data === undefined ? "The server checks the file size." : `Up to ${fileSize(limit.data)} per file.`}</span>
    {progress && <p role="status" className="muted">{progress}</p>}
    <Alert>{action.error}</Alert>
    <div className="actions"><button type="button" className="secondary" onClick={onDone}>Cancel</button></div>
  </div>;
}

function DeleteAttachment({ issue, attachment, onClose }: { issue: Issue; attachment: Attachment; onClose: (deleted: boolean) => void }) {
  const { workspace } = useScope();
  const key = useKey();
  const client = useQueryClient();
  const action = useAction();
  return <Dialog title="Delete attachment" onClose={() => { onClose(false); }}>
    <p>Delete <strong>{fileName(attachment.name)}</strong> ({fileSize(attachment.byteSize)})? It is removed for everyone and cannot be restored.</p>
    <Alert>{action.error}</Alert>
    <div className="actions">
      <button type="button" className="danger-fill" disabled={action.busy} onClick={() => void action.run(async () => {
        const result = await api.DELETE("/workspaces/{workspace}/issues/{issue}/attachments/{attachment}", {
          params: { path: { workspace, issue: issue.id, attachment: attachment.id }, header: { "If-Match": versionTag(attachment.version) } },
        });
        if (!result.response.ok) {
          await client.invalidateQueries({ queryKey: key("issue", issue.id, "attachments") });
          data(result);
        }
        await client.invalidateQueries({ queryKey: key("issue", issue.id) });
        announce(`Deleted ${fileName(attachment.name)}.`);
        onClose(true);
      })}>Delete attachment</button>
      {/* Deleting cannot be undone, so the safe action has focus (A15-10, docs/06). */}
      <button type="button" className="secondary" data-autofocus onClick={() => { onClose(false); }}>Cancel</button>
    </div>
  </Dialog>;
}

const kinds: { id: RelationKind; label: string }[] = [
  { id: "blocks", label: "Blocks" }, { id: "blocked-by", label: "Blocked by" }, { id: "relates", label: "Relates to" },
  { id: "duplicates", label: "Duplicates" }, { id: "duplicated-by", label: "Duplicated by" },
];
const kindLabel = (kind: RelationKind) => kinds.find((item) => item.id === kind)?.label ?? kind;

/** The rows' names (ADR 0089): "Related" rather than "Relates to". */
const rowLabel = (kind: RelationKind) => kind === "relates" ? "Related" : kindLabel(kind);

/**
 * Relations from this issue's side (V12-8), as properties rows such as "Blocked by" and "Related" (ADR 0089): one row
 * per kind that has any, the label on the left and each related issue's key (a link, titled with its title) with a ×
 * Remove on the right. Removing needs both issues writable, so × shows only when the other issue's project lets the
 * caller change issues. Adding is "Add relation…" in the issue's "…" menu (`RelationForm`).
 * Changing a `blocks` relation can change `Issue.blocked` (ADR 0074), so the issue is refetched.
 */
export function Relations({ issue, editable }: { issue: Issue; editable: boolean }) {
  const { workspace, projects } = useScope();
  const key = useKey();
  const route = useRoute();
  const refresh = useRefresh();
  const id = useId();
  const writable = (project: string) => projects.find((item) => item.id === project)?.capabilities.mutateIssues ?? false;
  const action = useAction();
  const relations = useQuery({
    queryKey: key("issue", issue.id, "relations"),
    queryFn: async ({ signal }) => pages(async (cursor) => data(await api.GET("/workspaces/{workspace}/issues/{issue}/relations", {
      params: { path: { workspace, issue: issue.id }, query: { limit: 100, ...(cursor && { cursor }) } }, signal }))),
  });
  const items = relations.data ?? [];
  const remove = (relation: Relation) => void action.run(async () => {
    // Focus then moves to the next relation's Remove, else the previous one's, else the "…" button. The neighbour is
    // found first: a live update may redraw the list before the request returns. Remove is only aria-disabled while
    // busy, so it can take that focus; `run` ignores clicks meanwhile.
    const at = items.indexOf(relation);
    const neighbour = (items[at + 1] ?? items[at - 1])?.id;
    const result = await api.DELETE("/workspaces/{workspace}/issues/{issue}/relations/{relation}", {
      params: { path: { workspace, issue: issue.id, relation: relation.id }, header: { "If-Match": versionTag(issue.version), "Idempotency-Key": requestKey() } },
    });
    await stale(result, refresh);
    if (!result.response.ok) data(result);
    await refresh();
    announce(`Removed “${kindLabel(relation.kind)} ${relation.issue.key}”.`);
    (document.querySelector<HTMLElement>(`[data-relation="${neighbour ?? ""}"] button`) ?? opener("relation"))?.focus();
  });
  if (items.length === 0) return relations.error ? <Alert>{message(relations.error)}</Alert> : null;
  return <div className="prop-row relations" role="group" aria-label="Relations">
    {relations.error && <Alert>{message(relations.error)}</Alert>}
    {kinds.filter((kind) => items.some((item) => item.kind === kind.id)).map((kind) => <div key={kind.id} className="prop relation-prop" data-kind={kind.id}>
      <span className="prop-label" id={`${id}-${kind.id}`}>{rowLabel(kind.id)}</span>
      <ul className="relation-list" aria-labelledby={`${id}-${kind.id}`}>{items.filter((item) => item.kind === kind.id).map((relation) => <li key={relation.id} data-relation={relation.id}>
        <a href={href({ ...route, issue: relation.issue.key })} data-tooltip={relation.issue.title}
          onClick={(event) => { follow(event, { ...route, issue: relation.issue.key }); }}>
          <IssueIcon /><span>{relation.issue.key}</span><span className="visually-hidden"> {relation.issue.title}</span></a>
        {editable && writable(relation.issue.projectId) && <button type="button" className="quiet relation-remove" aria-disabled={action.busy} data-tooltip="Remove"
          onClick={() => { remove(relation); }}><CloseIcon /><span className="visually-hidden">Remove {kindLabel(relation.kind).toLowerCase()} {relation.issue.key}</span></button>}
      </li>)}</ul>
    </div>)}
    <Alert>{action.error}</Alert>
  </div>;
}

/** Adds a relation by the other issue's key; closes once it is added. */
export function RelationForm({ issue, onDone }: { issue: Issue; onDone: () => void }) {
  const { workspace } = useScope();
  const refresh = useRefresh();
  const action = useAction();
  const [kind, setKind] = useState<RelationKind>("relates");
  // The New issue dialog's issue search (A17-6): any readable issue, by title, key or number.
  const [target, setTarget] = useState<IssueRef>();
  return <form className="relation-form" onSubmit={(event) => {
    event.preventDefault();
    if (!target) return;
    void action.run(async () => {
      const created = await api.POST("/workspaces/{workspace}/issues/{issue}/relations", {
        params: { path: { workspace, issue: issue.id }, header: { "If-Match": versionTag(issue.version), "Idempotency-Key": requestKey() } }, body: { kind, issueId: target.id },
      });
      await stale(created, refresh);
      data(created);
      await refresh();
      announce(`Added “${kindLabel(kind)} ${target.key}”.`);
      onDone();
    });
  }}>
    <label className="field"><span>Relation</span><select value={kind} autoFocus data-autofocus onChange={(event) => { setKind(event.target.value as RelationKind); }}>
      {kinds.map((item) => <option key={item.id} value={item.id}>{item.label}</option>)}
    </select></label>
    <p role="status">{target ? <>Issue: <strong>{target.key}</strong></> : "Choose the issue."}</p>
    <IssueSearch project={issue.projectId} exclude={[issue.id]} label="Issue" search="Search issues by title, key or number…" value={target} onPick={setTarget} />
    <div className="row">
      <button type="submit" disabled={action.busy || !target}>Add relation</button>
      <button type="button" className="secondary" onClick={onDone}>Cancel</button>
    </div>
    <Alert>{action.error}</Alert>
  </form>;
}
