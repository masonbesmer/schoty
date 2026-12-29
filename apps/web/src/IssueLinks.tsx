import type { components } from "@schoty/sdk";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useCallback, useEffect, useId, useRef, useState } from "react";
import type { AttachedLink } from "./Editor.tsx";
import { IssueSearch, type IssueRef } from "./NewIssuePopups.tsx";
import { announce } from "./announce.tsx";
import { api, data, message, requestKey, versionTag } from "./api.ts";
import { Dialog, DialogActions } from "./Dialog.tsx";
import { Alert, Form, FormError, useAction } from "./forms.tsx";
import { attachmentsRead, relationsRead } from "./issueReads.ts";
import { useKey, useRefresh, useScope, type Issue } from "./issues.ts";
import { useLate } from "./late.tsx";
import { LoadFailed } from "./LoadFailed.tsx";
import { counted } from "./naming.ts";
import { href, useRoute, follow } from "./route.ts";
import { ActivityIcon } from "./icons/activity.tsx";
import { CloseIcon } from "./icons/issue-chrome.tsx";
import { IssueIcon } from "./icons/issue-view.tsx";
import { formatDate } from "./time.ts";
import { Section } from "./ux/Layout.tsx";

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

/** A long file name in a message keeps its start and its end, with the extension (P13-009). */
export const shortName = (name: string) => { const shown = Array.from(fileName(name)); return shown.length > 60 ? `${shown.slice(0, 40).join("")}…${shown.slice(-16).join("")}` : shown.join(""); };

/** Files that were not attached, one to a line with its reason. */
export function NotAttached({ files }: { files: string[] }) {
  if (files.length === 0) return null;
  return <div className="notice error" role="alert">
    {files.length === 1 ? <p>{files[0]}</p> : <><p>{files.length} files were not attached:</p><ul>{files.map((item, at) => <li key={at}>{item}</li>)}</ul></>}
  </div>;
}

/** An attachment's content, on this origin: the session's cookie authenticates it (ADR 0108). */
export const attachmentPath = (workspace: string, issue: string, attachment: string) => `/api/v4/workspaces/${workspace}/issues/${issue}/attachments/${attachment}/content`;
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
  return useQuery(attachmentsRead(useScope(), issue));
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

/**
 * Sends something that joins the issue without replacing anything on it (a comment, a file, a relation) with the issue's
 * current version: one made meanwhile by someone else is no reason to refuse it, so it is read and the request sent again.
 */
export async function atLatest<R extends { response: Response }>(workspace: string, issue: Pick<Issue, "id" | "version">, send: (tag: string) => Promise<R>): Promise<R> {
  let version = await settledVersion(issue);
  for (let round = 0; ; round += 1) {
    const result = await send(versionTag(version));
    if (result.response.status !== 412 || round === 2) return result;
    const latest = (await api.GET("/workspaces/{workspace}/issues/{issue}", { params: { path: { workspace, issue: issue.id } } })).data;
    if (!latest) return result;
    version = latest.version;
  }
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
  const items = files.data ?? [];
  const late = useLate("attachments", files, items.length === 0);
  if (late) return late;
  const failure = files.error && <LoadFailed inline what="The attachments" error={files.error} onRetry={() => files.refetch()} busy={files.isFetching} />;
  if (items.length === 0) return failure || null;
  return <Section level={2} title={<>Attachments <span className="section-count">{items.length}</span></>} className="attachments" id={`${id}-attachments`}>
    {failure}
    <ul className="records">{items.map((item) => <li key={item.id} data-attachment={item.id}>
      {/* A verified PNG, JPEG or GIF shows a thumbnail (A17-20) that opens it whole in a new tab; the name beside it downloads. */}
      {item.state === "ready" && inlineImage(item.mediaType) ? <a className="attachment-open" href={`${attachmentPath(workspace, issue.id, item.id)}?inline=true`} target="_blank" rel="noopener"
        aria-label={`Open ${fileName(item.name)} (new tab)`}><img className="attachment-thumb" alt="" loading="lazy" src={`${attachmentPath(workspace, issue.id, item.id)}?inline=true`} /></a>
        : <span className="attachment-glyph" aria-hidden="true"><ActivityIcon name="attachment" /></span>}
      <div><a href={attachmentPath(workspace, issue.id, item.id)} download={fileName(item.name)}>{fileName(item.name)}</a>
        <span className="muted attachment-about">{fileSize(item.byteSize)} · <time dateTime={item.createdAt}>{formatDate(item.createdAt)}</time></span></div>
      {can.mutate && (item.uploaderId === user || can.administer) && <button type="button" className="quiet danger attachment-delete" aria-label={`Delete ${fileName(item.name)}`} data-tooltip="Delete" onClick={() => { setRemoving(item); }}>
        <ActivityIcon name="trash" /></button>}
    </li>)}</ul>
    {removing && <DeleteAttachment issue={issue} attachment={removing} onClose={() => { setRemoving(undefined); }} />}
  </Section>;
}

/**
 * Uploads one file in three steps (reserve with the file's size and SHA-256, send the bytes, complete) and resolves to
 * the attachment. A file over the instance's limit (ADR 0075) is refused before it is read; the server refuses it again
 * on reserve. Used by `AttachForm` and the description's Attach button.
 */
export function useUpload(issue?: Pick<Issue, "id" | "version">) {
  const { workspace } = useScope();
  const key = useKey();
  const limit = useQuery({ queryKey: key("instance"), staleTime: Infinity, queryFn: async ({ signal }) => data(await api.GET("/instance", { signal })).attachmentMaxBytes });
  // An issue created just now (the New issue dialog's staged files) is passed per call.
  const upload = async (file: File, target: Pick<Issue, "id" | "version"> | undefined = issue) => {
    if (!target) throw new Error("There is no issue to attach the file to.");
    const path = (attachment: string) => ({ workspace, issue: target.id, attachment });
    const name = shortName(file.name);
    if (limit.data !== undefined && file.size > limit.data) throw new Error(tooLarge(name, file.size, limit.data));
    if (file.size === 0) throw new Error(`${name} is empty.`);
    const sha256 = hex(await crypto.subtle.digest("SHA-256", await file.arrayBuffer()));
    const initiated = await atLatest(workspace, target, (tag) => api.POST("/workspaces/{workspace}/issues/{issue}/attachments/initiate", {
      params: { path: { workspace, issue: target.id }, header: { "If-Match": tag, "Idempotency-Key": requestKey() } },
      body: { name: file.name, byteSize: file.size, sha256 },
    }));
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
 * link. `uploading` while any is on its way; `failed` says which files did not, and why.
 */
export function useAttach(issue: Pick<Issue, "id" | "version">) {
  const { workspace } = useScope();
  const key = useKey();
  const client = useQueryClient();
  const { upload } = useUpload(issue);
  const [failures, setFailures] = useState<string[]>([]);
  const [uploading, setUploading] = useState(0);
  const attach = async (files: File[]) => {
    setFailures([]);
    setUploading((count) => count + 1);
    try { return await send(files); } finally { setUploading((count) => count - 1); }
  };
  const send = async (files: File[]) => {
    const links: AttachedLink[] = [];
    const failed: string[] = [];
    for (const file of files) {
      try {
        const done = await upload(file);
        links.push({ name: fileName(file.name), href: new URL(attachmentPath(workspace, issue.id, done.id), location.origin).href,
          image: inlineImage(done.mediaType) ? done.id : undefined });
      } catch (problem) {
        // Every failure names its file (R03b-11): the size, empty and name refusals already do, a server or network one did not.
        const text = message(problem), name = shortName(file.name);
        failed.push(text.startsWith(name) ? text : `${name} was not attached: ${text}`);
      }
    }
    await client.invalidateQueries({ queryKey: key("issue", issue.id) });
    if (links.length) announce(`Attached ${counted(links.length, "file")}.`);
    setFailures(failed);
    return links;
  };
  return { attach, uploading: uploading > 0, failed: failures };
}

/** The action row's "Attach files" form; closes once every chosen file is attached. */
export function AttachForm({ issue, onDone }: { issue: Issue; onDone: () => void }) {
  const key = useKey();
  const client = useQueryClient();
  const id = useId();
  const action = useAction();
  const [progress, setProgress] = useState("");
  const [failures, setFailures] = useState<string[]>([]);
  const { upload: send, limit } = useUpload(issue);
  const upload = (file: File) => { setProgress(`Uploading ${fileName(file.name)}…`); return send(file); };
  return <div className="attach-form">
    <label className="field"><span>Choose files</span>
      <input type="file" multiple disabled={action.busy} autoFocus data-autofocus aria-describedby={`${id}-limit`} onChange={(event) => {
        const chosen = [...(event.currentTarget.files ?? [])];
        event.currentTarget.value = "";
        void action.run(async () => {
          const failed: string[] = [];
          setFailures([]);
          let done = 0;
          for (const file of chosen) {
            try { await upload(file); done++; } catch (error) { failed.push(message(error)); }
          }
          setProgress("");
          await client.invalidateQueries({ queryKey: key("issue", issue.id) });
          if (done) announce(`Attached ${counted(done, "file")}.`);
          setFailures(failed);
          if (!failed.length) onDone();
        });
      }} /></label>
    <span id={`${id}-limit`} className="hint">{limit.data === undefined ? "The server checks the file size." : `Up to ${fileSize(limit.data)} per file.`}</span>
    {progress && <p role="status" className="muted">{progress}</p>}
    <NotAttached files={failures} />
    <Alert>{action.error}</Alert>
    <DialogActions />
  </div>;
}

function DeleteAttachment({ issue, attachment, onClose }: { issue: Issue; attachment: Attachment; onClose: () => void }) {
  const { workspace } = useScope();
  const key = useKey();
  const client = useQueryClient();
  const action = useAction();
  return <Dialog title="Delete attachment" context={`${issue.key} ${issue.title}`} onClose={onClose}
    returnFocus={() => document.querySelector(`[data-attachment="${attachment.id}"] button`) ?? opener("files")}>
    <p>Delete <strong>{fileName(attachment.name)}</strong> ({fileSize(attachment.byteSize)})? It is removed for everyone and cannot be restored.</p>
    <Alert>{action.error}</Alert>
    {/* Deleting cannot be undone, so the safe action has focus (A15-10, docs/06). */}
    <DialogActions safe>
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
        onClose();
      })}>Delete attachment</button>
    </DialogActions>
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
 * per kind that has any, the label on the left and each related issue's key and title (one link on one line, the title cut
 * at its end and whole in the hover text, ADR 0196) with a × Remove on the right. Removing needs both issues writable, so × shows only when the other issue's project lets the
 * caller change issues. Adding is "Add relation…" in the issue's "…" menu (`RelationForm`).
 * Changing a `blocks` relation can change `Issue.blocked` (ADR 0074), so the issue is refetched.
 */
export function Relations({ issue, editable }: { issue: Issue; editable: boolean }) {
  const scope = useScope();
  const { workspace, projects } = scope;
  const route = useRoute();
  const refresh = useRefresh();
  const id = useId();
  const writable = (project: string) => projects.find((item) => item.id === project)?.capabilities.mutateIssues ?? false;
  const action = useAction();
  const relations = useQuery(relationsRead(scope, issue.id));
  const items = relations.data ?? [];
  const late = useLate("relations", relations, items.length === 0);
  const remove = (relation: Relation) => void action.run(async () => {
    // Focus then moves to the next relation's Remove, else the previous one's, else the "…" button. The neighbour is
    // found first: a live update may redraw the list before the request returns. Remove is only aria-disabled while
    // busy, so it can take that focus; `run` ignores clicks meanwhile.
    const at = items.indexOf(relation);
    const neighbour = (items[at + 1] ?? items[at - 1])?.id;
    const result = await atLatest(workspace, issue, (tag) => api.DELETE("/workspaces/{workspace}/issues/{issue}/relations/{relation}", {
      params: { path: { workspace, issue: issue.id, relation: relation.id }, header: { "If-Match": tag, "Idempotency-Key": requestKey() } },
    }));
    if (!result.response.ok) data(result);
    await refresh();
    // Reversible, so no confirmation before it: the toast's Undo adds the same relation again (Laws of UX: Tesler, flow).
    announce(`Removed “${kindLabel(relation.kind)} ${relation.issue.key}”.`, { undo: () => {
      void atLatest(workspace, issue, (tag) => api.POST("/workspaces/{workspace}/issues/{issue}/relations", {
        params: { path: { workspace, issue: issue.id }, header: { "If-Match": tag, "Idempotency-Key": requestKey() } }, body: { kind: relation.kind, issueId: relation.issue.id },
      })).then(async (again) => {
        data(again);
        await refresh();
        announce(`Added “${kindLabel(relation.kind)} ${relation.issue.key}” again.`);
      }).catch((error: unknown) => { announce(`“${kindLabel(relation.kind)} ${relation.issue.key}” could not be added again. ${message(error)}`, { failure: true }); });
    } });
    (document.querySelector<HTMLElement>(`[data-relation="${neighbour ?? ""}"] button`) ?? opener("relation"))?.focus();
  });
  if (late) return late;
  const failure = relations.error && <LoadFailed inline what="The relations" error={relations.error} onRetry={() => relations.refetch()} busy={relations.isFetching} />;
  if (items.length === 0) return failure || null;
  return <Section level={3} role="group" title="Relations" className="prop-group relations">
    {failure}
    {kinds.filter((kind) => items.some((item) => item.kind === kind.id)).map((kind) => <div key={kind.id} className="prop relation-prop" data-kind={kind.id}>
      <span className="prop-label" id={`${id}-${kind.id}`}>{rowLabel(kind.id)}</span>
      <ul className="relation-list" aria-labelledby={`${id}-${kind.id}`}>{items.filter((item) => item.kind === kind.id).map((relation) => <li key={relation.id} data-relation={relation.id}>
        <a href={href({ ...route, issue: relation.issue.key })} data-tooltip={relation.issue.title}
          onClick={(event) => { follow(event, { ...route, issue: relation.issue.key }); }}>
          <IssueIcon /><span className="relation-key">{relation.issue.key}</span>{" "}<span className="relation-title">{relation.issue.title}</span></a>
        {editable && writable(relation.issue.projectId) && <button type="button" className="quiet relation-remove" aria-disabled={action.busy} data-tooltip="Remove"
          onClick={() => { remove(relation); }}><CloseIcon /><span className="visually-hidden">Remove {kindLabel(relation.kind).toLowerCase()} {relation.issue.key}</span></button>}
      </li>)}</ul>
    </div>)}
    <Alert>{action.error}</Alert>
  </Section>;
}

/** Adds a relation by the other issue's key; closes once it is added. */
export function RelationForm({ issue, onDone }: { issue: Issue; onDone: () => void }) {
  const { workspace } = useScope();
  const refresh = useRefresh();
  const action = useAction();
  const [kind, setKind] = useState<RelationKind>("relates");
  // The New issue dialog's issue search (A17-6): any readable issue, by title, key or number.
  const [target, setTarget] = useState<IssueRef>();
  return <Form className="relation-form" action={action} fieldset={false} submit={() => {
    if (!target) return;
    void action.run(async () => {
      data(await atLatest(workspace, issue, (tag) => api.POST("/workspaces/{workspace}/issues/{issue}/relations", {
        params: { path: { workspace, issue: issue.id }, header: { "If-Match": tag, "Idempotency-Key": requestKey() } }, body: { kind, issueId: target.id },
      })));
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
    <FormError />
    <DialogActions><button type="submit" disabled={action.busy || !target}>Add relation</button></DialogActions>
  </Form>;
}
