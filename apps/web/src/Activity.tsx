import type { components, RichTextDoc } from "@schoty/sdk";
import { useInfiniteQuery, useQuery, useQueryClient } from "@tanstack/react-query";
import { flushSync } from "react-dom";
import { Fragment, lazy, Suspense, useId, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { api, data, message, requestKey, versionTag } from "./api.ts";
import { Dialog } from "./Dialog.tsx";
import { Alert, useAction } from "./forms.tsx";
import { textDoc, useKey, usePeople, useScope, type Issue } from "./issues.ts";
import { href, navigate, useRoute } from "./route.ts";

const CommentEditor = lazy(() => import("./Editor.tsx"));
type Comment = components["schemas"]["IssueComment"];
type Entry = components["schemas"]["IssueActivity"];
type ActivityPage = components["schemas"]["IssueActivityPage"];
type Capabilities = { comment: boolean; administer: boolean };
type Filter = "all" | "comments" | "history";

/** What each audited issue event did, as a phrase after the actor's name. Unknown kinds show as they are. */
const phrases: Record<string, string> = {
  "issue.created": "created the issue", "issue.updated": "edited the issue", "issue.transitioned": "changed the status",
  "issue.moved": "moved the issue to another project", "issue.trashed": "moved the issue to the trash", "issue.restored": "restored the issue",
  "issue.approved": "approved the status", "issue.approval_withdrawn": "withdrew their approval", "issue.approvals_changed": "changed the approvals",
  "issue.git_linked": "linked a pull request or commit", "issue.git_unlinked": "removed a Git link", "issue.git_links_changed": "updated the Git links",
  "issue.git_branch_created": "created a Git branch", "comment.created": "commented", "comment.updated": "edited a comment", "comment.deleted": "deleted a comment",
  "attachment.initiated": "started an upload", "attachment.staged": "uploaded a file", "attachment.created": "added an attachment",
  "attachment.canceled": "canceled an upload", "attachment.deleted": "deleted an attachment",
};
const when = (at: string) => <time dateTime={at}>{new Date(at).toLocaleString()}</time>;

type Node = { type?: string; text?: string; attrs?: Record<string, unknown>; marks?: { type: string; attrs?: Record<string, unknown> }[]; content?: Node[] };
const text = (value: unknown) => typeof value === "string" ? value : undefined;
/** The editor's rule (isSafeHref), kept here so reading a comment does not load the editor. */
const safeHref = (value: unknown) => {
  if (typeof value !== "string" || value.length > 2048) return undefined;
  try { return ["https:", "http:", "mailto:"].includes(new URL(value).protocol) ? value : undefined; } catch { return undefined; }
};
const UNAVAILABLE = "Unavailable reference";

/**
 * Renders a stored comment without an editor: text with its marks, mentions as "@Name", and issue
 * references as chips with the title and status the server added for readers who may see them.
 */
/** ADR 0085 alignment; anything but center or right is the default. */
const align = (node: Node) => {
  const side = node.attrs?.textAlign;
  return side === "center" || side === "right" ? { textAlign: side } as const : undefined;
};

export function RichText({ doc }: { doc: RichTextDoc }) {
  const { workspace } = useScope();
  const route = useRoute();
  const render = (node: Node, at: number, code = false): ReactNode => {
    const children = node.content?.map((child, index) => render(child, index, code || node.type === "codeBlock"));
    switch (node.type) {
      case "text": if (!code && node.text === UNAVAILABLE && !node.marks?.length) return <span key={at} className="issue-ref unavailable">{UNAVAILABLE}</span>;
        return <Fragment key={at}>{(node.marks ?? []).reduce<ReactNode>((inner, mark) => {
        if (mark.type === "bold") return <strong>{inner}</strong>;
        if (mark.type === "italic") return <em>{inner}</em>;
        if (mark.type === "strike") return <s>{inner}</s>;
        if (mark.type === "code") return <code>{inner}</code>;
        if (mark.type === "underline") return <u>{inner}</u>;
        if (mark.type === "highlight") return <mark>{inner}</mark>;
        if (mark.type === "subscript") return <sub>{inner}</sub>;
        if (mark.type === "superscript") return <sup>{inner}</sup>;
        const color = mark.type === "textStyle" ? text(mark.attrs?.color) : undefined;
        if (color && /^#[0-9a-f]{6}$/iu.test(color)) return <span style={{ color }}>{inner}</span>;
        const link = mark.type === "link" ? safeHref(mark.attrs?.href) : undefined;
        return link ? <a href={link} target="_blank" rel="noopener noreferrer nofollow">{inner}</a> : inner;
      }, node.text ?? "")}</Fragment>;
      case "paragraph": return <p key={at} style={align(node)}>{children}</p>;
      case "heading": return <p key={at} style={align(node)}><strong>{children}</strong></p>;
      case "inlineMath": return <code key={at}>{text(node.attrs?.latex) ?? ""}</code>;
      case "blockMath": return <pre key={at}><code>{text(node.attrs?.latex) ?? ""}</code></pre>;
      case "bulletList": return <ul key={at}>{children}</ul>;
      case "orderedList": return <ol key={at}>{children}</ol>;
      case "taskList": return <ul key={at} className="task-list">{children}</ul>;
      case "listItem": return <li key={at}>{children}</li>;
      case "taskItem": return <li key={at}><input type="checkbox" disabled checked={node.attrs?.checked === true} aria-label="Task item" /> {children}</li>;
      case "blockquote": return <blockquote key={at}>{children}</blockquote>;
      case "codeBlock": return <pre key={at}><code>{children}</code></pre>;
      case "hardBreak": return <br key={at} />;
      case "mention": return <span key={at} className="mention">@{text(node.attrs?.label) ?? "someone"}</span>;
      case "issueRef": {
        const key = text(node.attrs?.key) ?? "";
        const title = text(node.attrs?.title);
        const status = text(node.attrs?.statusName);
        return <a key={at} className="issue-ref" href={href({ workspace, issue: key })} onClick={(event) => { event.preventDefault(); navigate({ ...route, issue: key }); }}>
          <span className="issue-ref-key">{key}</span>{title && <> <span className="issue-ref-title">{title}</span></>}{status && <> <span className="issue-ref-status">{status}</span></>}
        </a>;
      }
      case "image": return <span key={at} className="muted">[Image{text(node.attrs?.alt) ? `: ${text(node.attrs?.alt) ?? ""}` : ""}]</span>;
      default: return children ? <Fragment key={at}>{children}</Fragment> : <span key={at} className="muted">[Unsupported content]</span>;
    }
  };
  return <div className="rich-text">{(doc.content as Node[]).map((node, at) => render(node, at))}</div>;
}

/** The author's own comment can be edited; the author or a project manager can delete it (as the server rules). */
function rights(comment: Comment, user: string, can: Capabilities) {
  const mine = comment.authorId === user;
  const live = !comment.deletedAt;
  return { edit: live && mine && can.comment, remove: live && can.comment && (mine || can.administer) };
}

function EditComment({ issue, comment, onClose }: { issue: Issue; comment: Comment; onClose: () => void }) {
  const { workspace } = useScope();
  const key = useKey();
  const client = useQueryClient();
  const action = useAction();
  const [body, setBody] = useState<RichTextDoc>();
  return <Dialog title="Edit comment" onClose={onClose}>
    <form onSubmit={(event) => {
      event.preventDefault();
      void action.run(async () => {
        if (!body) { onClose(); return; }
        const result = await api.PATCH("/workspaces/{workspace}/issues/{issue}/comments/{comment}", {
          params: { path: { workspace, issue: issue.id, comment: comment.id }, header: { "If-Match": versionTag(comment.version) } }, body: { body },
        });
        if (result.response.status === 412) {
          await client.invalidateQueries({ queryKey: key("issue", issue.id, "comments") });
          throw new Error("This comment changed since you opened it. Your text is still here; copy it, close, and edit the latest version.");
        }
        data(result);
        await client.invalidateQueries({ queryKey: key("issue", issue.id) });
        onClose();
      });
    }}>
      <div className="field"><span>Comment</span>
        <Suspense fallback={<p role="status">Loading editor…</p>}>
          <CommentEditor doc={comment.body ?? textDoc("")} label="Comment" onChange={setBody} />
        </Suspense>
      </div>
      <Alert>{action.error}</Alert>
      <div className="actions">
        <button type="submit" disabled={action.busy}>Save comment</button>
        <button type="button" className="secondary" onClick={onClose}>Cancel</button>
      </div>
    </form>
  </Dialog>;
}

function DeleteComment({ issue, comment, onClose }: { issue: Issue; comment: Comment; onClose: () => void }) {
  const { workspace, user } = useScope();
  const key = useKey();
  const client = useQueryClient();
  const action = useAction();
  return <Dialog title="Delete comment" onClose={onClose}>
    <p>{comment.authorId === user ? "Delete your comment?" : `Delete this comment by ${comment.authorName ?? "another member"}?`} Its text is removed for everyone; replies stay.</p>
    <Alert>{action.error}</Alert>
    <div className="actions">
      <button type="button" className="danger-fill" data-autofocus disabled={action.busy} onClick={() => void action.run(async () => {
        const result = await api.DELETE("/workspaces/{workspace}/issues/{issue}/comments/{comment}", {
          params: { path: { workspace, issue: issue.id, comment: comment.id }, header: { "If-Match": versionTag(comment.version) } },
        });
        if (result.response.status === 412) {
          await client.invalidateQueries({ queryKey: key("issue", issue.id, "comments") });
          throw new Error("This comment changed since you opened it. Close this and try again.");
        }
        if (!result.response.ok) data(result);
        await client.invalidateQueries({ queryKey: key("issue", issue.id) });
        onClose();
      })}>Delete comment</button>
      <button type="button" className="secondary" onClick={onClose}>Cancel</button>
    </div>
  </Dialog>;
}

/** A plain-text comment box; `parent` makes it a reply. With `onDone`, Cancel and posting close it, and so does Escape while it is empty. */
function CommentForm({ issue, parent, label, onDone }: { issue: Issue; parent?: string; label: string; onDone?: () => void }) {
  const { workspace } = useScope();
  const key = useKey();
  const client = useQueryClient();
  const action = useAction();
  const [text, setText] = useState("");
  return <form className="comment-form" onKeyDown={(event) => {
    // Escape closes only an empty box; with text it does nothing (nor closes the issue view), so typed text is never lost.
    // An IME composition keeps its Escape.
    if (event.key !== "Escape" || !onDone || event.nativeEvent.isComposing) return;
    event.preventDefault();
    if (text.trim() === "") onDone();
  }} onSubmit={(event) => {
    event.preventDefault();
    void action.run(async () => {
      data(await api.POST("/workspaces/{workspace}/issues/{issue}/comments", {
        params: { path: { workspace, issue: issue.id }, header: { "If-Match": versionTag(issue.version), "Idempotency-Key": requestKey() } },
        body: { body: textDoc(text), ...(parent && { parentId: parent }) },
      }));
      setText("");
      await client.invalidateQueries({ queryKey: key("issue", issue.id) });
      onDone?.();
    });
  }}>
    <fieldset disabled={action.busy}>
      <label className="field"><span>{label}</span><textarea rows={parent ? 2 : 3} required value={text} autoFocus={onDone !== undefined}
        onChange={(event) => { setText(event.target.value); }} /></label>
      <Alert>{action.error}</Alert>
      <div className="actions">
        <button type="submit">{parent ? "Reply" : "Comment"}</button>
        {onDone && <button type="button" className="secondary" onClick={onDone}>Cancel</button>}
      </div>
    </fieldset>
  </form>;
}

type Open = { kind: "edit" | "delete"; comment: Comment } | undefined;

function CommentItem({ issue, comment, can, onOpen, replies = true }: {
  issue: Issue; comment: Comment; can: Capabilities; onOpen: (open: Open) => void; replies?: boolean;
}) {
  const { workspace, user } = useScope();
  const key = useKey();
  const [replying, setReplying] = useState(false);
  const toggle = useRef<HTMLButtonElement>(null);
  const allowed = rights(comment, user, can);
  const thread = useQuery({
    queryKey: key("issue", issue.id, "comments", comment.id), enabled: replies,
    queryFn: async ({ signal }) => data(await api.GET("/workspaces/{workspace}/issues/{issue}/comments", {
      params: { path: { workspace, issue: issue.id }, query: { parentId: comment.id, limit: 100 } }, signal,
    })).items,
  });
  const author = comment.authorId === user ? "You" : comment.authorName ?? "Someone";
  return <li className="comment" data-comment={comment.id}>
    <p className="comment-head"><strong>{author}</strong> <span className="muted">{when(comment.createdAt)}{comment.version > 1 && !comment.deletedAt && " · edited"}</span></p>
    {comment.deletedAt ? <p><em>Deleted comment</em></p> : comment.body && <RichText doc={comment.body} />}
    {(allowed.edit || allowed.remove || (replies && can.comment && !comment.deletedAt)) && <div className="actions comment-actions">
      {replies && can.comment && !comment.deletedAt && <button ref={toggle} type="button" className="quiet" aria-expanded={replying}
        onClick={() => { setReplying(!replying); }}>Reply<span className="visually-hidden"> to {author}</span></button>}
      {allowed.edit && <button type="button" className="quiet" data-edit onClick={() => { onOpen({ kind: "edit", comment }); }}>Edit<span className="visually-hidden"> comment by {author}</span></button>}
      {allowed.remove && <button type="button" className="quiet" data-delete onClick={() => { onOpen({ kind: "delete", comment }); }}>Delete<span className="visually-hidden"> comment by {author}</span></button>}
    </div>}
    {thread.error && <Alert>{message(thread.error)}</Alert>}
    {replies && (thread.data?.length ?? 0) > 0 && <ol className="replies" aria-label={`Replies to ${author}`}>
      {thread.data?.map((reply) => <CommentItem key={reply.id} issue={issue} comment={reply} can={can} onOpen={onOpen} replies={false} />)}
    </ol>}
    {replying && <CommentForm issue={issue} parent={comment.id} label={`Reply to ${author}`} onDone={() => { flushSync(() => { setReplying(false); }); toggle.current?.focus(); }} />}
  </li>;
}

/**
 * The issue's Activity (docs/26, V12-7): its comments, with replies, and its history from `/activity`, under
 * an "All / Comments / History" filter. History lists the audited issue events, so it matches the audit log.
 */
export function Activity({ issue, can }: { issue: Issue; can: Capabilities }) {
  const { workspace, user } = useScope();
  const key = useKey();
  const id = useId();
  const [filter, setFilter] = useState<Filter>("all");
  const [open, setOpen] = useState<Open>();
  const [writing, setWriting] = useState(false);
  const opener = useRef<HTMLButtonElement>(null);
  const people = usePeople([issue.projectId]);
  const comments = useQuery({
    queryKey: key("issue", issue.id, "comments"),
    queryFn: async ({ signal }) => data(await api.GET("/workspaces/{workspace}/issues/{issue}/comments", { params: { path: { workspace, issue: issue.id }, query: { limit: 100 } }, signal })).items,
  });
  const history = useInfiniteQuery({
    queryKey: key("issue", issue.id, "activity"),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (page: ActivityPage) => page.nextCursor,
    queryFn: async ({ pageParam, signal }): Promise<ActivityPage> => data(await api.GET("/workspaces/{workspace}/issues/{issue}/activity", {
      params: { path: { workspace, issue: issue.id }, query: { limit: 100, ...(pageParam && { cursor: pageParam }) } }, signal,
    })),
  });
  const entries = history.data?.pages.flatMap((page) => page.items) ?? [];
  const authors = new Map((comments.data ?? []).filter((c) => c.authorId && c.authorName).map((c) => [c.authorId ?? "", c.authorName ?? ""]));
  const actor = (entry: Entry) => entry.actorId === user ? "You" : people.get(entry.actorId) ?? authors.get(entry.actorId) ?? "Someone";
  const line = (entry: Entry) => <li key={entry.id} className="history" data-kind={entry.kind} data-version={entry.version} data-actor={entry.actorId}>
    <span><strong>{actor(entry)}</strong> {phrases[entry.kind] ?? entry.kind}</span> <span className="muted">{when(entry.occurredAt)}</span>
  </li>;
  const comment = (item: Comment) => <CommentItem key={item.id} issue={issue} comment={item} can={can} onOpen={setOpen} />;
  // All: comments and the history that is not about comments, oldest first.
  const merged = [
    ...(comments.data ?? []).map((item) => ({ at: item.createdAt, id: item.id, node: comment(item) })),
    ...entries.filter((entry) => !entry.kind.startsWith("comment.")).map((entry) => ({ at: entry.occurredAt, id: entry.id, node: line(entry) })),
  ].sort((a, b) => Date.parse(a.at) - Date.parse(b.at) || a.id.localeCompare(b.id));
  const filters: { id: Filter; label: string }[] = [{ id: "all", label: "All" }, { id: "comments", label: "Comments" }, { id: "history", label: "History" }];
  const keys = (event: KeyboardEvent<HTMLDivElement>) => {
    const at = filters.findIndex((item) => item.id === filter);
    const next = { ArrowRight: at + 1, ArrowLeft: at - 1, Home: 0, End: filters.length - 1 }[event.key];
    if (next === undefined) return;
    event.preventDefault();
    const target = filters[(next + filters.length) % filters.length];
    if (!target) return;
    setFilter(target.id);
    document.getElementById(`${id}-${target.id}`)?.focus();
  };
  const error = comments.error ?? history.error;
  // Focus goes back to the button that opened the dialog, or to the filter when that button is gone (a deleted comment).
  const close = () => {
    const trigger = open && document.querySelector<HTMLElement>(`[data-comment="${open.comment.id}"] > .comment-actions [data-${open.kind}]`);
    flushSync(() => { setOpen(undefined); });
    (trigger?.isConnected ? trigger : document.getElementById(`${id}-${filter}`))?.focus();
  };
  return <section className="activity" aria-labelledby={`${id}-title`}>
    <div className="activity-head">
      <h3 id={`${id}-title`}>Activity</h3>
      <div role="tablist" aria-label="Show in activity" className="segmented" onKeyDown={keys}>
        {filters.map((item) => <button key={item.id} id={`${id}-${item.id}`} type="button" role="tab" aria-selected={filter === item.id}
          aria-controls={`${id}-panel`} tabIndex={filter === item.id ? 0 : -1} onClick={() => { setFilter(item.id); }}>{item.label}</button>)}
      </div>
    </div>
    <div role="tabpanel" id={`${id}-panel`} aria-labelledby={`${id}-${filter}`}>
      {error && <Alert>{message(error)}</Alert>}
      {(comments.isPending || history.isPending) && <p role="status" className="muted">Loading activity…</p>}
      <ol className="records activity-list" aria-label={filters.find((item) => item.id === filter)?.label}>
        {filter === "all" ? merged.map((item) => item.node) : filter === "comments" ? (comments.data ?? []).map(comment) : entries.map(line)}
      </ol>
      {filter !== "comments" && history.hasNextPage && <button type="button" className="secondary" disabled={history.isFetchingNextPage}
        onClick={() => void history.fetchNextPage()}>Load more history</button>}
      {filter === "history" && entries.length === 0 && !history.isPending && <p className="muted">No history yet.</p>}
      {filter === "comments" && comments.data?.length === 0 && <p className="muted">No comments yet.</p>}
      {filter !== "history" && can.comment && (writing
        ? <CommentForm issue={issue} label="Add a comment" onDone={() => { flushSync(() => { setWriting(false); }); opener.current?.focus(); }} />
        : <button ref={opener} type="button" className="secondary comment-open" onClick={() => { setWriting(true); }}>Comment</button>)}
    </div>
    {open?.kind === "edit" && <EditComment issue={issue} comment={open.comment} onClose={close} />}
    {open?.kind === "delete" && <DeleteComment issue={issue} comment={open.comment} onClose={close} />}
  </section>;
}
