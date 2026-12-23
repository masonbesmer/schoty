import type { components, RichTextDoc } from "@schoty/sdk";
import { useInfiniteQuery, useQuery, useQueryClient } from "@tanstack/react-query";
import { flushSync } from "react-dom";
import { Fragment, Suspense, useEffect, useId, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import "./css/activity.css";
import "./css/code.css";
import { CodeBlock } from "./CodeBlock.tsx";
import { ActivityIcon, type ActivityIconName } from "./icons/activity.tsx";
import { api, data, message, requestKey, versionTag } from "./api.ts";
import { LazyEditor as CommentEditor } from "./chunk.tsx";
import { ask } from "./confirm.tsx";
import { Dialog, DialogActions } from "./Dialog.tsx";
import { Alert, Form, FormError, useAction } from "./forms.tsx";
import { copy, Menu, useMenuButton } from "./IssueMenu.tsx";
import { atLatest, imageSource, NotAttached, useAttach, useIssueKeys, useOwnImages } from "./IssueLinks.tsx";
import { priorityLabel, statusName, textDoc, useKey, useMentionable, useMilestones, usePeople, useProjectTypes, useScope, useUnnamed, type Issue } from "./issues.ts";
import type { Option } from "./Picker.tsx";
import { href, useRoute, follow } from "./route.ts";
import { tip } from "./tooltip.ts";
import { formatDateTime, formatDay } from "./time.ts";
import { holdUnsaved } from "./unsaved.ts";
import { blank, plainText, sameText } from "./richtext.ts";
import { Loading } from "./loading.tsx";
import { textColorName } from "@schoty/editor/colors";

type Comment = components["schemas"]["IssueComment"];
type Entry = components["schemas"]["IssueActivity"];
type ActivityPage = components["schemas"]["IssueActivityPage"];
type CommentPage = components["schemas"]["CommentPage"];
/** `attach`: the reader may change the issue, so the comment box offers Attach (A17-20). */
type Capabilities = { comment: boolean; administer: boolean; attach?: boolean };
type Filter = "all" | "comments" | "changes";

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

/** `issue`: whose attachments the document's images are (ADR 0108); without it they show as placeholders. */
export function RichText({ doc, issue }: { doc: RichTextDoc; issue?: string }) {
  const { workspace } = useScope();
  const source = issue ? imageSource(workspace, issue) : () => undefined;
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
        if (color && /^#[0-9a-f]{6}$/iu.test(color)) return <span style={{ color }} data-text-color={textColorName(color)}>{inner}</span>;
        const link = mark.type === "link" ? safeHref(mark.attrs?.href) : undefined;
        return link ? <a href={link} target="_blank" rel="noopener noreferrer nofollow">{inner}</a> : inner;
      }, node.text ?? "")}</Fragment>;
      case "paragraph": return <p key={at} style={align(node)}>{children}</p>;
      // A heading reads as one in the comment box and once posted, without entering the page's outline (A05-1).
      case "heading": return <p key={at} style={align(node)} className="rich-heading" data-level={typeof node.attrs?.level === "number" ? node.attrs.level : 1}>{children}</p>;
      case "inlineMath": return <code key={at}>{text(node.attrs?.latex) ?? ""}</code>;
      case "blockMath": return <pre key={at}><code>{text(node.attrs?.latex) ?? ""}</code></pre>;
      case "bulletList": return <ul key={at}>{children}</ul>;
      case "orderedList": return <ol key={at}>{children}</ol>;
      case "taskList": return <ul key={at} className="task-list">{children}</ul>;
      case "listItem": return <li key={at}>{children}</li>;
      case "taskItem": return <li key={at}><input type="checkbox" disabled checked={node.attrs?.checked === true} aria-label="Task item" /> {children}</li>;
      case "blockquote": return <blockquote key={at}>{children}</blockquote>;
      case "codeBlock": return <CodeBlock key={at} code={(node.content ?? []).map((child) => child.text ?? "").join("")} language={node.attrs?.language} />;
      case "hardBreak": return <br key={at} />;
      case "horizontalRule": return <hr key={at} />;
      case "mention": return <span key={at} className="mention">@{text(node.attrs?.label) ?? "someone"}</span>;
      case "issueRef": {
        const key = text(node.attrs?.key) ?? "";
        const title = text(node.attrs?.title);
        const status = text(node.attrs?.statusName);
        return <a key={at} className="issue-ref" href={href({ workspace, issue: key })} onClick={(event) => { follow(event, { ...route, issue: key }); }}>
          <span className="issue-ref-key">{key}</span>{title && <> <span className="issue-ref-title">{title}</span></>}{status && <> <span className="issue-ref-status">{status}</span></>}
        </a>;
      }
      case "image": {
        // As the editor draws it (ADR 0108): the issue's attachment image, an https image as a link that is not loaded (A05-11).
        const src = text(node.attrs?.src);
        const alt = text(node.attrs?.alt);
        const url = src === undefined ? undefined : source(src);
        if (url) return <img key={at} className="schoty-image" src={url} alt={alt ?? ""} />;
        if (src && /^https:/iu.test(src)) return <span key={at} className="image-placeholder">External image (not loaded) <a href={src} target="_blank" rel="noopener noreferrer nofollow">{src}</a></span>;
        return <span key={at} className="muted">[Image{alt ? `: ${alt}` : ""}]</span>;
      }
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

const needsText = "A comment needs some text. To remove it, close this and choose Delete.";

/** Edits of comments not saved yet, by comment, with the version each started from: they outlive the dialog's page as drafts do. */
const commentEdits = new Map<string, { doc: RichTextDoc; version: number; label: string; issue: string }>();
holdUnsaved(() => commentEdits.size > 0, () => [...commentEdits.values()].map(({ doc, label, issue }) => ({ label, text: plainText(doc), issue })));

function EditComment({ issue, comment, onClose, returnFocus }: { issue: Issue; comment: Comment; onClose: () => void; returnFocus: () => Element | null }) {
  const { workspace } = useScope();
  const resolveIssueKey = useIssueKeys();
  const ownsAttachment = useOwnImages(issue.id);
  const key = useKey();
  const client = useQueryClient();
  const action = useAction();
  const [kept] = useState(() => commentEdits.get(comment.id));
  const [body, setBody] = useState(kept?.doc);
  // The version the edit began with: once someone changed the comment, pressing Save again must not write over theirs.
  const [version] = useState(kept?.version ?? comment.version);
  const change = (doc: RichTextDoc) => {
    setBody(doc);
    // The editor adds an empty line after a code block at the end; it is not sent and is no edit.
    if (sameText(trimmed(doc), trimmed(comment.body ?? textDoc("")))) commentEdits.delete(comment.id);
    else commentEdits.set(comment.id, { doc, version, label: `Edited comment on ${issue.key}`, issue: issue.id });
  };
  // Escape, × and Cancel ask before they drop what was typed, as in the template form; a save on its way keeps it if it fails.
  const close = () => {
    if (action.busy || !commentEdits.has(comment.id)) { onClose(); return; }
    ask({ title: "Discard your changes?", detail: "What you changed in this comment is not saved.", action: "Discard" }, () => { commentEdits.delete(comment.id); onClose(); });
  };
  return <Dialog title="Edit comment" returnFocus={returnFocus} onClose={close}>
    <Form onKeyDownCapture={enterSends} action={action} fieldset={false} submit={() => {
      void action.run(async () => {
        if (!body) { onClose(); return; }
        if (blank(body)) throw new Error(needsText);
        const result = await api.PATCH("/workspaces/{workspace}/issues/{issue}/comments/{comment}", {
          params: { path: { workspace, issue: issue.id, comment: comment.id }, header: { "If-Match": versionTag(version) } }, body: { body: trimmed(body) },
        });
        if (result.response.status === 412) {
          await client.invalidateQueries({ queryKey: key("issue", issue.id, "comments") });
          throw new Error("This comment changed since you opened it. Your text is still here; copy it, close, and edit the latest version.");
        }
        if (result.response.status === 404) {
          await client.invalidateQueries({ queryKey: key("issue", issue.id) });
          throw new Error("This comment was deleted, so your changes cannot be saved. Copy your text before you close this.");
        }
        data(result);
        commentEdits.delete(comment.id);
        await client.invalidateQueries({ queryKey: key("issue", issue.id) });
        onClose();
      });
    }}>
      <div className="field"><span>Comment</span>
        <Suspense fallback={<Loading>Loading editor…</Loading>}>
          <CommentEditor doc={kept?.doc ?? comment.body ?? textDoc("")} label="Comment" autoFocus busy={action.busy} onChange={change} imageSource={imageSource(workspace, issue.id)}
            ownsAttachment={ownsAttachment} resolveIssueKey={resolveIssueKey} />
        </Suspense>
      </div>
      {body && blank(body) && <p className="hint" role="status">{needsText}</p>}
      <FormError />
      <DialogActions><button type="submit" disabled={action.busy || (body && blank(body))}>Save comment</button></DialogActions>
    </Form>
  </Dialog>;
}

function DeleteComment({ issue, comment, onClose, returnFocus }: { issue: Issue; comment: Comment; onClose: () => void; returnFocus: () => Element | null }) {
  const { workspace, user } = useScope();
  const key = useKey();
  const client = useQueryClient();
  const action = useAction();
  return <Dialog title="Delete comment" returnFocus={returnFocus} onClose={onClose}>
    <p>{comment.authorId === user ? "Delete your comment?" : `Delete this comment by ${comment.authorName ?? "another member"}?`} Its text is removed for everyone; replies stay.</p>
    <Alert>{action.error}</Alert>
    {/* Deleting cannot be undone, so the safe action has focus (A15-10, docs/06). */}
    <DialogActions safe>
      <button type="button" className="danger-fill" disabled={action.busy} onClick={() => void action.run(async () => {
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
    </DialogActions>
  </Dialog>;
}

/** Only whitespace in plain paragraphs: nothing to send. */
/**
 * Unsent comments and replies by issue (and parent), kept for the session like the description's draft (ADR 0085), so
 * closing the view, switching issues or going Back loses no text; leaving the page while any is held asks first (A05-3).
 */
const commentDrafts = new Map<string, RichTextDoc>();
/** What each held draft is for ("Reply on ATL-9"), for the session-ended screen. */
const commentLabels = new Map<string, string>();
holdUnsaved(() => commentDrafts.size > 0,
  () => [...commentDrafts].map(([id, doc]) => ({ label: commentLabels.get(id) ?? "Comment", text: plainText(doc), issue: id.split(":")[0] })));

/** The text of the paragraph's last line: what follows its last line break (Shift+Enter). */
const lastLine = (paragraph: Element | null | undefined) => {
  let line = "";
  for (const child of paragraph?.childNodes ?? []) line = child.nodeName === "BR" ? "" : line + (child.textContent ?? "");
  return line;
};

/**
 * Enter sends the form and Shift+Enter breaks the line (docs/06), in the comment box, a reply and Edit comment alike
 * (A17-4). In a list, code block or table of the text, or after a ```lang fence (also on a line of its own after
 * Shift+Enter), Enter stays the editor's.
 */
function enterSends(event: KeyboardEvent<HTMLFormElement>) {
  if (event.key !== "Enter" || event.shiftKey || event.altKey || event.ctrlKey || event.metaKey || event.nativeEvent.isComposing) return;
  const text = event.target as HTMLElement;
  if (!text.classList.contains("ProseMirror")) return;
  // Enter picks a person while "@" suggestions are listed (ADR 0109).
  if (text.hasAttribute("data-suggesting")) return;
  const at = getSelection()?.anchorNode;
  const element = at instanceof Element ? at : at?.parentElement;
  // Only a list, code block or table inside the text: a reply box itself sits in an item of the activity list (A05-17).
  const block = element?.closest("li, pre, td, th");
  if (block && text.contains(block)) return;
  // ```lang + Enter starts a code block (ADR 0094): a line that is only a fence is not sent.
  if (/^(?:```|~~~)[a-z0-9+#._-]*$/iu.test(lastLine(element?.closest("p")))) return;
  event.preventDefault();
  event.stopPropagation();
  event.currentTarget.requestSubmit();
}

/** The document without the empty paragraphs at its end, which only Enter left there (A17-4). */
const trimmed = (doc: RichTextDoc): RichTextDoc => {
  const content = [...doc.content] as Node[];
  while (content.length > 0 && content.at(-1)?.type === "paragraph" && (content.at(-1)?.content ?? []).every((node) => node.type === "hardBreak")) content.pop();
  return { ...doc, content: content as RichTextDoc["content"] };
};

/**
 * The comment box (ADR 0086): the description editor with its insert row and a send button in one bordered box.
 * Enter sends and Shift+Enter breaks the line (`enterSends`). `parent` makes it a reply; with `onDone`, Cancel and posting close
 * it, and so does Escape while it is empty. A failed post keeps the text, and so does leaving it unsent (`commentDrafts`).
 */
function CommentForm({ issue, parent, label, people, attach = false, onDone }: {
  issue: Issue; parent?: string; label: string; people: Option[]; attach?: boolean | undefined; onDone?: () => void;
}) {
  const { workspace } = useScope();
  const files = useAttach(issue);
  const ownsAttachment = useOwnImages(issue.id);
  const resolveIssueKey = useIssueKeys();
  const route = useRoute();
  const key = useKey();
  const client = useQueryClient();
  const action = useAction();
  const draft = `${issue.id}:${parent ?? ""}`;
  const [body, setBody] = useState<RichTextDoc | undefined>(() => commentDrafts.get(draft));
  // A new round mounts an empty editor after a post.
  const [round, setRound] = useState(0);
  // The round whose text is on its way takes no typing; the next one does, while the list is still being read again.
  const [sending, setSending] = useState<number>();
  const empty = !body || blank(body);
  const change = (doc: RichTextDoc) => {
    setBody(doc);
    if (blank(doc)) commentDrafts.delete(draft);
    else { commentDrafts.set(draft, doc); commentLabels.set(draft, `${parent ? "Reply" : "Comment"} on ${issue.key}`); }
  };
  return <form className="composer" onKeyDownCapture={enterSends} onKeyDown={(event) => {
    // Escape closes an empty reply box; with text it does nothing, so typed text is never lost. An IME composition keeps its Escape.
    if (event.key !== "Escape" || !onDone || !empty || event.nativeEvent.isComposing || document.querySelector(":popover-open:not(.tooltip, .toast)")) return;
    event.preventDefault();
    onDone();
  }} onSubmit={(event) => {
    event.preventDefault();
    // A file on its way belongs in this comment: it is sent once the file is in it.
    if (empty || files.uploading || action.busy) return;
    setSending(round);
    void action.run(async () => {
      data(await atLatest(workspace, issue, (tag) => api.POST("/workspaces/{workspace}/issues/{issue}/comments", {
        params: { path: { workspace, issue: issue.id }, header: { "If-Match": tag, "Idempotency-Key": requestKey() } },
        body: { body: trimmed(body), ...(parent && { parentId: parent }) },
      })));
      commentDrafts.delete(draft);
      setBody(undefined);
      setRound(round + 1);
      await client.invalidateQueries({ queryKey: key("issue", issue.id) });
      onDone?.();
    });
  }}>
    <fieldset disabled={action.busy}>
      <div className="composer-box">
        <Suspense fallback={<Loading className="muted">Loading editor…</Loading>}>
          <CommentEditor key={round} doc={commentDrafts.get(draft) ?? textDoc("")} label={label} placeholder="Start typing… Enter sends, Shift+Enter starts a new line" insert people={people} busy={action.busy && sending === round}
            autoFocus={onDone !== undefined || round > 0} onChange={change} onAttach={attach ? files.attach : undefined}
            imageSource={imageSource(workspace, issue.id)} ownsAttachment={ownsAttachment} resolveIssueKey={resolveIssueKey}
            issueRoute={(issueKey) => ({ ...route, issue: issueKey })} />
        </Suspense>
        <button type="submit" className="quiet icon-button composer-send" aria-label={parent ? "Reply" : "Send comment"} aria-keyshortcuts="Enter" {...tip("Send (Enter)")}
          disabled={empty || files.uploading}><ActivityIcon name="send" /></button>
      </div>
      {files.uploading && <p className="muted" role="status">Uploading. You can send the comment once the file is in it.</p>}
      <NotAttached files={files.failed} />
      <Alert>{action.error}</Alert>
      {onDone && <div className="actions"><button type="button" className="secondary" onClick={() => { commentDrafts.delete(draft); onDone(); }}>Cancel</button></div>}
    </fieldset>
  </form>;
}

const initials = (name: string) => name.split(/\s+/u).filter(Boolean).slice(0, 2).map((word) => word[0]?.toUpperCase()).join("") || "?";
/** The author's initials in the shared round avatar (BRD-12), at the entry's 28px size; the name is beside it. */
function Avatar({ name }: { name: string }) {
  return <span className="avatar entry-avatar" aria-hidden="true">{initials(name)}</span>;
}
const stamp = (at: string) => <time dateTime={at} {...tip(formatDateTime(at))}>
  {formatDateTime(at, { month: "numeric", day: "numeric", hour: "numeric", minute: "2-digit" })}</time>;

/** Long text stops at about eight lines under a fade, with "Show more" to read the rest. */
function Clamp({ children }: { children: ReactNode }) {
  const body = useRef<HTMLDivElement>(null);
  const [long, setLong] = useState(false);
  const [open, setOpen] = useState(false);
  useEffect(() => {
    const element = body.current;
    if (!element) return;
    const observer = new ResizeObserver(() => { if (!element.hasAttribute("data-open")) setLong(element.scrollHeight > element.clientHeight + 1); });
    observer.observe(element);
    return () => { observer.disconnect(); };
  }, []);
  return <div className="clamp" data-faded={long && !open ? "" : undefined}>
    <div ref={body} className="clamp-body" data-open={open ? "" : undefined}>{children}</div>
    {long && <button type="button" className="clamp-toggle" aria-expanded={open} onClick={() => { setOpen(!open); }}>{open ? "Show less" : "Show more"}</button>}
  </div>;
}

type Open = { kind: "edit" | "delete"; comment: Comment } | undefined;

/**
 * An issue's root comments, or the replies to `parent`, a page at a time from the newest back (P13-001): what was said last,
 * the comment just posted included, is always there, and older pages are added on request. `items` are oldest first.
 */
function useComments(issue: string, parent?: string, enabled = true) {
  const { workspace } = useScope();
  const key = useKey();
  const query = useInfiniteQuery({
    queryKey: parent ? key("issue", issue, "comments", parent) : key("issue", issue, "comments"), enabled,
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (page: CommentPage) => page.nextCursor,
    queryFn: async ({ pageParam, signal }): Promise<CommentPage> => data(await api.GET("/workspaces/{workspace}/issues/{issue}/comments", {
      params: { path: { workspace, issue }, query: { order: "newest", limit: 50, ...(parent && { parentId: parent }), ...(pageParam && { cursor: pageParam }) } }, signal,
    })),
  });
  return { ...query, items: (query.data?.pages.flatMap((page) => page.items) ?? []).reverse() };
}

/** Loads the page before what a list shows. Only aria-disabled while it loads, so the keyboard keeps its place. */
function Older({ children, busy, onClick }: { children: ReactNode; busy: boolean; onClick: () => void }) {
  return <button type="button" className="secondary" aria-disabled={busy} onClick={() => { if (!busy) onClick(); }}>{busy ? "Loading…" : children}</button>;
}

function CommentItem({ issue, comment, can, people, onOpen, replies = true }: {
  issue: Issue; comment: Comment; can: Capabilities; people: Option[]; onOpen: (open: Open) => void; replies?: boolean;
}) {
  const { workspace, user } = useScope();
  const [replying, setReplying] = useState(false);
  const toggle = useRef<HTMLButtonElement>(null);
  const allowed = rights(comment, user, can);
  const reply = replies && can.comment && !comment.deletedAt;
  const thread = useComments(issue.id, comment.id, replies);
  // A deleted comment keeps its place but not its author (ADR 0018): it is not "Someone left a comment".
  const name = comment.deletedAt ? "" : comment.authorName ?? "Someone";
  const author = comment.deletedAt ? "the deleted comment" : comment.authorId === user ? "You" : name;
  const more = useMenuButton();
  const anchor = `comment-${comment.id}`;
  // A copied comment link (#comment-…) scrolls its comment into view once it is drawn, replies included.
  const self = useRef<HTMLLIElement>(null);
  useEffect(() => { if (location.hash === `#${anchor}`) self.current?.scrollIntoView({ block: "center" }); }, [anchor]);
  const link = new URL(`${href({ workspace, issue: issue.key })}#${anchor}`, location.origin).href;
  return <li ref={self} id={anchor} className="entry comment" data-comment={comment.id} data-linked={location.hash === `#${anchor}` ? "" : undefined}>
    <Avatar name={name} />
    <div className="entry-main">
      {comment.deletedAt
        ? <p className="entry-head"><strong>Deleted comment</strong> <span className="muted">first left at {stamp(comment.createdAt)}; its text and author are no longer kept</span></p>
        : <p className="entry-head"><strong>{author}</strong> <span className="muted"><span className="entry-said">left a comment at </span>{stamp(comment.createdAt)}{comment.version > 1 && " · edited"}</span></p>}
      {!comment.deletedAt && comment.body && <Clamp><RichText doc={comment.body} issue={issue.id} /></Clamp>}
      {thread.error && <Alert>{message(thread.error)}</Alert>}
      {replies && thread.hasNextPage && <Older busy={thread.isFetchingNextPage} onClick={() => void thread.fetchNextPage()}>Show older replies<span className="visually-hidden"> to {author}</span></Older>}
      {replies && thread.items.length > 0 && <ol className="replies" aria-label={`Replies to ${author}`}>
        {thread.items.map((item) => <CommentItem key={item.id} issue={issue} comment={item} can={can} people={people} onOpen={onOpen} replies={false} />)}
      </ol>}
      {replying && <CommentForm issue={issue} parent={comment.id} label={`Reply to ${author}`} people={people} attach={can.attach}
        onDone={() => { flushSync(() => { setReplying(false); }); toggle.current?.focus(); }} />}
    </div>
    {/* The comment's hover toolbar (ADR 0092): Reply to thread, then More actions with Edit, Copy link and Delete. Reactions, Save for
        later and Pin need server data Schoty does not have, so they are left out. */}
    {!comment.deletedAt && <div className="entry-tools comment-actions">
      {reply && <button ref={toggle} type="button" className="entry-tool" aria-expanded={replying} aria-label={`Reply to ${author}`} {...tip("Reply to thread")}
        onClick={() => { setReplying(!replying); }}><ActivityIcon name="reply" /></button>}
      <button {...more.props} className="entry-tool" data-more aria-label={`More actions for the comment by ${author}`} {...tip("More actions")}><ActivityIcon name="more" /></button>
      {more.at && <Menu label={`Comment by ${author}`} at={more.at} trigger={more.button} onClose={more.close}>
        {allowed.edit && <button type="button" role="menuitem" tabIndex={-1} onClick={() => { more.close(false); onOpen({ kind: "edit", comment }); }}>
          <ActivityIcon name="edit" />Edit</button>}
        <button type="button" role="menuitem" tabIndex={-1} onClick={() => { more.close(true); copy(link, "Copied the link to the comment."); }}>
          <ActivityIcon name="link" />Copy link</button>
        {allowed.remove && <button type="button" role="menuitem" tabIndex={-1} onClick={() => { more.close(false); onOpen({ kind: "delete", comment }); }}>
          <ActivityIcon name="trash" />Delete</button>}
      </Menu>}
    </div>}
  </li>;
}

const changeIcon = (kind: string): ActivityIconName => kind === "issue.created" ? "plus" : kind.startsWith("comment.") ? "comment"
  : kind.startsWith("attachment.") ? "attachment" : kind.startsWith("issue.git_") ? "git" : kind === "issue.trashed" ? "trash"
  : /transitioned|approv/u.test(kind) ? "status" : "edit";
const sentence = (kind: string) => { const phrase = phrases[kind] ?? kind; return phrase.charAt(0).toUpperCase() + phrase.slice(1); };
type Change = NonNullable<Entry["changes"]>[number];
type Names = { status: (id: string) => string; milestone: (id: string) => string | undefined };
const fieldLabel: Record<string, string> = {
  title: "Title", description: "Description", priority: "Priority", startDate: "Start date", dueDate: "Due date",
  assignees: "Assignees", labels: "Labels", customFields: "Custom fields", parent: "Parent", milestone: "Milestone",
};

/** The key of the issue an edit made the parent, from the cache the issue view shares; one the reader can't open stays unnamed. */
function ParentKey({ id }: { id: string }) {
  const { workspace } = useScope();
  const key = useKey();
  const parent = useQuery({
    queryKey: key("issue", id), retry: false,
    queryFn: async ({ signal }) => data(await api.GET("/workspaces/{workspace}/issues/{issue}", { params: { path: { workspace, issue: id } }, signal })),
  });
  return parent.data ? <strong>{parent.data.key}</strong> : <>another issue</>;
}

/** One changed field of an edit (ADR 0111): "Parent set to KEY", "Milestone set to v2", "Due date removed", "Title changed". */
function fieldChange(change: Change, names: Names): ReactNode {
  const label = fieldLabel[change.field];
  if (!label) return undefined;
  const to = change.to;
  switch (change.field) {
    case "priority": return <>Priority set to <strong>{priorityLabel[to ?? "none"] ?? to}</strong></>;
    case "startDate": case "dueDate": return to ? <>{label} set to <strong>{formatDay(to)}</strong></> : `${label} removed`;
    case "parent": return to ? <>Parent set to <ParentKey id={to} /></> : "Parent removed";
    case "milestone": return to ? <>Milestone set to {names.milestone(to) ? <strong>{names.milestone(to)}</strong> : "a milestone"}</> : "Milestone removed";
    case "description": return "Description edited";
    default: return `${label} changed`;
  }
}

/**
 * A status change whose values the server recorded (ADR 0093) reads "Status set to <name>", an edit that recorded its fields
 * (ADR 0111) names them; anything else is the bare phrase.
 */
const change = (entry: Entry, names: Names): ReactNode => {
  if (entry.toStatus && entry.kind === "issue.transitioned") return <>Status set to <strong>{names.status(entry.toStatus)}</strong></>;
  // The file's name, on entries written since ADR 0177.
  const file = entry.changes?.find((item) => item.field === "attachment")?.to;
  if (file) return <>{entry.kind === "attachment.deleted" ? "Deleted" : "Added"} the attachment <strong>{file}</strong></>;
  const parts = (entry.changes ?? []).map((item) => fieldChange(item, names)).filter((part) => part !== undefined);
  if (parts.length === 0) return sentence(entry.kind);
  return parts.map((part, at) => <Fragment key={at}>{at > 0 && ", "}{part}</Fragment>);
};
type Group = { id: string; at: string; actorId: string; entries: Entry[] };
type Row = { comment: Comment; at: string; id: string } | { group: Group; at: string; id: string };
const FIVE_MINUTES = 5 * 60_000;

/**
 * The issue's Activity (ADR 0086 after docs/26, V12-7): the comment box on top, then its comments, with replies, and
 * its changes from `/activity`, newest first, under an All / Comments / Changes filter. Changes list the audited
 * issue events, so they match the audit log; one person's changes within five minutes share one header.
 */
export function Activity({ issue, can }: { issue: Issue; can: Capabilities }) {
  const { workspace, user } = useScope();
  const key = useKey();
  const id = useId();
  const [filter, setFilter] = useState<Filter>("all");
  const [open, setOpen] = useState<Open>();
  const menu = useMenuButton();
  const people = usePeople([issue.projectId]);
  const unnamed = useUnnamed(issue.projectId);
  const types = useProjectTypes(issue.projectId).data;
  const options = useMentionable(issue.projectId);
  const comments = useComments(issue.id);
  const history = useInfiniteQuery({
    queryKey: key("issue", issue.id, "activity"),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (page: ActivityPage) => page.nextCursor,
    queryFn: async ({ pageParam, signal }): Promise<ActivityPage> => data(await api.GET("/workspaces/{workspace}/issues/{issue}/activity", {
      params: { path: { workspace, issue: issue.id }, query: { order: "newest", limit: 100, ...(pageParam && { cursor: pageParam }) } }, signal,
    })),
  });
  const entries = (history.data?.pages.flatMap((page) => page.items) ?? []).reverse();
  const authors = new Map(comments.items.filter((c) => c.authorId && c.authorName).map((c) => [c.authorId ?? "", c.authorName ?? ""]));
  const fullName = (actor: string) => people.get(actor) ?? authors.get(actor) ?? unnamed("Someone");
  const milestones = useMilestones(issue.projectId).data;
  const names: Names = { status: (status) => statusName(types, { type: issue.type, status }), milestone: (id) => milestones?.find((item) => item.id === id)?.name };
  // A link to a comment older than the loaded ones loads back to it; ids follow time, so one that is not older is a reply
  // or gone.
  const linked = location.hash.startsWith("#comment-") ? location.hash.slice("#comment-".length) : undefined;
  const { hasNextPage: olderComments, isFetchingNextPage: loadingComments, fetchNextPage: loadComments } = comments;
  const oldest = comments.items[0]?.id;
  useEffect(() => {
    if (linked && oldest && linked < oldest && olderComments && !loadingComments) void loadComments();
  }, [linked, oldest, olderComments, loadingComments, loadComments]);
  // Oldest first (All also orders comments and changes by time), then turned newest first. While one of the two has older
  // pages, All stops where that one does: below it the list would have holes.
  const changes = filter === "all" ? entries.filter((entry) => !entry.kind.startsWith("comment.")) : filter === "changes" ? entries : [];
  const rows = [
    ...(filter === "changes" ? [] : comments.items.map((comment) => ({ comment, at: comment.createdAt, id: comment.id }))),
    ...changes.map((entry) => ({ entry, at: entry.occurredAt, id: entry.id })),
  ];
  if (filter === "all") rows.sort((a, b) => Date.parse(a.at) - Date.parse(b.at) || a.id.localeCompare(b.id));
  const from = Math.max(comments.hasNextPage ? Date.parse(comments.items[0]?.createdAt ?? "") || 0 : 0,
    history.hasNextPage ? Date.parse(entries[0]?.occurredAt ?? "") || 0 : 0);
  const shown = (filter === "all" ? rows.filter((row) => Date.parse(row.at) >= from) : rows).reverse().reduce<Row[]>((list, row) => {
    if ("comment" in row) return [...list, row];
    const last = list.at(-1);
    if (last && "group" in last && last.group.actorId === row.entry.actorId && Date.parse(last.at) - Date.parse(row.at) <= FIVE_MINUTES) {
      last.group.entries.push(row.entry);
      return list;
    }
    return [...list, { group: { id: row.id, at: row.at, actorId: row.entry.actorId, entries: [row.entry] }, at: row.at, id: row.id }];
  }, []);
  const filters: { id: Filter; label: string }[] = [{ id: "all", label: "All" }, { id: "comments", label: "Comments" }, { id: "changes", label: "Changes" }];
  const label = filters.find((item) => item.id === filter)?.label ?? "All";
  const error = comments.error ?? history.error;
  // After Show older, focus moves to the first entry it loaded: the button may be gone, and what it loaded is above it.
  const list = useRef<HTMLOListElement>(null);
  const focusFrom = useRef<number>(undefined);
  useEffect(() => {
    const entry = focusFrom.current === undefined ? undefined : list.current?.children[focusFrom.current];
    if (!(entry instanceof HTMLElement)) return;
    focusFrom.current = undefined;
    entry.tabIndex = -1;
    entry.focus();
  }, [shown.length]);
  const more = [
    ...(filter !== "changes" && comments.hasNextPage ? [() => comments.fetchNextPage()] : []),
    ...(filter !== "comments" && history.hasNextPage ? [() => history.fetchNextPage()] : []),
  ];
  // The dialogs open from a comment's menu, which is gone by then: focus goes back to the menu's button, or to the filter
  // when that button is gone too (a deleted comment).
  const close = () => { setOpen(undefined); };
  const returnFocus = () => (open && document.querySelector(`[data-comment="${open.comment.id}"] > .comment-actions [data-more]`)) ?? menu.button.current;
  return <section className="activity" aria-labelledby={`${id}-title`}>
    <div className="activity-head">
      <h3 aria-level={2} id={`${id}-title`}><ActivityIcon name="activity" />Activity</h3>
      <button {...menu.props} className="quiet activity-filter"><span className="visually-hidden">Show in activity: </span>{label}</button>
      {menu.at && <Menu label="Show in activity" at={menu.at} trigger={menu.button} onClose={menu.close}>
        {filters.map((item) => <button key={item.id} type="button" role="menuitemradio" tabIndex={-1} aria-checked={filter === item.id}
          onClick={() => { setFilter(item.id); menu.close(true); }}>{item.label}</button>)}
      </Menu>}
    </div>
    {can.comment && <CommentForm key={issue.id} issue={issue} label="Add a comment" people={options} attach={can.attach} />}
    {error && <Alert>{message(error)}</Alert>}
    {(comments.isPending || history.isPending) && <Loading className="muted">Loading activity…</Loading>}
    <ol ref={list} className="activity-list" aria-label={label}>
      {shown.map((row) => "comment" in row
        ? <CommentItem key={row.id} issue={issue} comment={row.comment} can={can} people={options} onOpen={setOpen} />
        : <li key={row.id} className="entry change-group">
          <Avatar name={fullName(row.group.actorId)} />
          <div className="entry-main">
            <p className="entry-head"><strong>{row.group.actorId === user ? "You" : fullName(row.group.actorId)}</strong> <span className="muted"><span className="entry-said">at </span>{stamp(row.at)}</span></p>
            <ul className="changes">
              {row.group.entries.map((entry) => <li key={entry.id} className="history" data-kind={entry.kind} data-version={entry.version} data-actor={entry.actorId}
                data-at={entry.occurredAt}><ActivityIcon name={changeIcon(entry.kind)} /><span className="change-text">{change(entry, names)}</span></li>)}
            </ul>
          </div>
        </li>)}
    </ol>
    {more.length > 0 && <Older busy={comments.isFetchingNextPage || history.isFetchingNextPage} onClick={() => {
      focusFrom.current = shown.length;
      for (const load of more) void load();
    }}>Show older {filter === "comments" ? "comments" : filter === "changes" ? "changes" : "activity"}</Older>}
    {filter === "changes" && entries.length === 0 && !history.isPending && <p className="muted">No changes yet.</p>}
    {filter === "comments" && comments.data && comments.items.length === 0 && <p className="muted">No comments yet.</p>}
    {open?.kind === "edit" && <EditComment issue={issue} comment={open.comment} onClose={close} returnFocus={returnFocus} />}
    {open?.kind === "delete" && <DeleteComment issue={issue} comment={open.comment} onClose={close} returnFocus={returnFocus} />}
  </section>;
}
