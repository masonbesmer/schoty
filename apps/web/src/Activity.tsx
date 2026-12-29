import type { components, RichTextDoc } from "@schoty/sdk";
import { useInfiniteQuery, useQuery, useQueryClient } from "@tanstack/react-query";
import { flushSync } from "react-dom";
import { Fragment, Suspense, useEffect, useId, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import "./css/activity.css";
import "./css/code.css";
import { ActivityIcon, type ActivityIconName } from "./icons/activity.tsx";
import { api, data, requestKey, versionTag } from "./api.ts";
import { LazyEditor as CommentEditor } from "./chunk.tsx";
import { UnknownAvatar } from "./Badges.tsx";
import { ask } from "./confirm.tsx";
import { Dialog, DialogActions } from "./Dialog.tsx";
import { Alert, Form, FormError, useAction } from "./forms.tsx";
import { copy, Menu, useMenuButton } from "./IssueMenu.tsx";
import { atLatest, imageSource, NotAttached, useAttach, useIssueKeys, useOwnImages } from "./IssueLinks.tsx";
import { activityRead, commentsRead, issueRead } from "./issueReads.ts";
import { useLate } from "./late.tsx";
import { priorityLabel, statusName, textDoc, useKey, useMentionable, useMilestones, usePeople, useProjectTypes, useScope, useUnnamed, type Issue } from "./issues.ts";
import type { Option } from "./Picker.tsx";
import { href, useRoute, follow } from "./route.ts";
import { tip } from "./tooltip.ts";
import { dayIn, formatDateTime, formatDay, today } from "./time.ts";
import { holdUnsaved } from "./unsaved.ts";
import { dayLabel, foldEdits, olderCount } from "./historyLines.ts";
import { counted } from "./naming.ts";
import { blank, plainText, sameText, trimmed } from "./richtext.ts";
import { RichView } from "./RichView.tsx";
import { Loading } from "./loading.tsx";
import { LoadFailed } from "./LoadFailed.tsx";
import { initials } from "./initials.ts";
import { Marker } from "./ux/Marker.tsx";
import { Button } from "./ux/Button.tsx";

type Comment = components["schemas"]["IssueComment"];
type Entry = components["schemas"]["IssueActivity"];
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

/** Stored rich text as read (RichView.tsx), with the workspace's addresses: `issue` is whose attachments its images are (ADR 0108). */
export function RichText({ doc, issue }: { doc: RichTextDoc; issue?: string }) {
  const { workspace } = useScope();
  const route = useRoute();
  return <RichView doc={doc} image={issue ? imageSource(workspace, issue) : undefined}
    issueLink={(key) => ({ href: href({ workspace, issue: key }), onClick: (event) => { follow(event, { ...route, issue: key }); } })} />;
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

/**
 * The comment in the comment box's editor, with "@" suggestions of `people` and the insert row (without Attach: a file
 * joins the issue, not an edit), in a dialog as wide as a comment is read (R03b-16).
 */
function EditComment({ issue, comment, people, onClose, returnFocus }: { issue: Issue; comment: Comment; people: Option[]; onClose: () => void; returnFocus: () => Element | null }) {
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
  return <Dialog title="Edit comment" context={`${issue.key} ${issue.title}`} className="edit-comment" returnFocus={returnFocus} onClose={close}>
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
          <CommentEditor doc={kept?.doc ?? comment.body ?? textDoc("")} label="Comment" autoFocus insert people={people} busy={action.busy} onChange={change} imageSource={imageSource(workspace, issue.id)}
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
  return <Dialog title="Delete comment" context={`${issue.key} ${issue.title}`} returnFocus={returnFocus} onClose={onClose}>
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
 * Shift+Enter), Enter stays the editor's. Ctrl/⌘ Enter sends from anywhere in the text, a list or code block included, as it
 * submits every other multi-line field of the app (Laws of UX: Jakob's law, similarity).
 */
function enterSends(event: KeyboardEvent<HTMLFormElement>) {
  if (event.key !== "Enter" || event.shiftKey || event.altKey || event.nativeEvent.isComposing) return;
  const text = event.target as HTMLElement;
  if (!text.classList.contains("ProseMirror")) return;
  if (event.ctrlKey || event.metaKey) {
    event.preventDefault();
    event.stopPropagation();
    event.currentTarget.requestSubmit();
    return;
  }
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

/**
 * The comment box (ADR 0086): the description editor with its insert row and a send button in one bordered box.
 * Enter sends and Shift+Enter breaks the line (`enterSends`). `parent` makes it a reply; with `onDone`, Cancel and posting close
 * it, and so does Escape while it is empty. A failed post keeps the text, and so does leaving it unsent (`commentDrafts`).
 */
function CommentForm({ issue, parent, label, people, attach = false, onDone, onDraft }: {
  issue: Issue; parent?: string; label: string; people: Option[]; attach?: boolean | undefined; onDone?: () => void;
  /** Hears whether the box holds text not sent yet, kept from before or typed now. */
  onDraft?: (unsent: boolean) => void;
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
    onDraft?.(!blank(doc));
  };
  const cancel = onDone && (() => { commentDrafts.delete(draft); onDone(); });
  return <form className="composer" data-reply={cancel && ""} onKeyDownCapture={enterSends} onKeyDown={(event) => {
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
      onDraft?.(false);
      setBody(undefined);
      setRound(round + 1);
      await client.invalidateQueries({ queryKey: key("issue", issue.id) });
      onDone?.();
    });
  }}>
    <fieldset disabled={action.busy}>
      <div className="composer-box">
        <Suspense fallback={<Loading className="muted">Loading editor…</Loading>}>
          <CommentEditor key={round} doc={commentDrafts.get(draft) ?? textDoc("")} label={label} placeholder="Write a comment… Enter sends, Shift+Enter starts a new line, / inserts a block" insert people={people} busy={action.busy && sending === round}
            autoFocus={onDone !== undefined || round > 0} onChange={change} onAttach={attach ? files.attach : undefined}
            imageSource={imageSource(workspace, issue.id)} ownsAttachment={ownsAttachment} resolveIssueKey={resolveIssueKey}
            issueRoute={(issueKey) => ({ ...route, issue: issueKey })} />
        </Suspense>
        {/* Cancel stands beside Send, the two ways to end a reply in one place (R03b-17). */}
        <div className="composer-end">
          {cancel && <button type="button" className="quiet" onClick={cancel}>Cancel</button>}
          <button type="submit" className="quiet icon-button composer-send" aria-label={parent ? "Reply" : "Send comment"} aria-keyshortcuts="Enter Control+Enter Meta+Enter"
            {...tip(files.uploading ? "Send once the file is uploaded" : "Send", files.uploading ? undefined : "Enter")} disabled={empty || files.uploading}><ActivityIcon name="send" /></button>
        </div>
      </div>
      {/* The Attach button shows the upload (a spinner in place of its icon); the words are for a screen reader, so that
          nothing under the box moves while a file is on its way (R03b-12). */}
      <p className="visually-hidden" role="status">{files.uploading ? "Uploading. You can send the comment once the file is in it." : ""}</p>
      <NotAttached files={files.failed} />
      {/* What was kept, so a failure is not read as lost work (peak-end). */}
      <Alert kept={`Your ${parent ? "reply" : "comment"} is still here; send it again when you are ready.`}>{action.error}</Alert>
    </fieldset>
  </form>;
}

/** Names that stand for nobody the reader may be told of: a deleted comment's, the client's and the server's placeholders. */
const UNNAMED = new Set(["", "Someone", "Name not shown"]);
/**
 * The author's initials in the shared round avatar (BRD-12), at the entry's 28px size; the name is beside it. A hidden
 * author and a deleted comment get the person glyph, not initials made from a placeholder ("NN", "?": R03b-25).
 */
function Avatar({ name }: { name: string }) {
  if (UNNAMED.has(name)) return <UnknownAvatar size="lg" className="entry-avatar" />;
  return <span className="avatar lg entry-avatar" aria-hidden="true">{initials(name) || "?"}</span>;
}
/** "Dec 24, 6:05 AM", with the year when it is not this one, as the issue view writes its other dates (R03-16); the tooltip has the full date. */
const stamp = (at: string) => <time dateTime={at} {...tip(formatDateTime(at))}>
  {formatDateTime(at, { month: "short", day: "numeric", hour: "numeric", minute: "2-digit", ...(dayIn(at).slice(0, 4) !== today().slice(0, 4) && { year: "numeric" }) })}</time>;

/** When a folded run of edits was made: its first and last minute, or the one minute they share. */
const between = (first: string, last: string) => { const from = formatDateTime(first), to = formatDateTime(last); return from === to ? from : `${from} to ${to}`; };

/** Long text stops at about eight lines under a fade, with "Show more" to read the rest. */
function Clamp({ children }: { children: ReactNode }) {
  const body = useRef<HTMLDivElement>(null);
  const [long, setLong] = useState(false);
  const [open, setOpen] = useState(false);
  useEffect(() => {
    const element = body.current;
    if (!element) return;
    // Before the paint of the frame it was measured in: the button would else appear a frame after the text.
    const observer = new ResizeObserver(() => { if (!element.hasAttribute("data-open")) flushSync(() => { setLong(element.scrollHeight > element.clientHeight + 1); }); });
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
  const query = useInfiniteQuery({ ...commentsRead(useScope(), issue, parent), enabled });
  return { ...query, items: (query.data?.pages.flatMap((page) => page.items) ?? []).reverse() };
}

/**
 * Loads the page before what a list shows. Busy at once, in its own width, and only aria-disabled while it loads, so the keyboard
 * keeps its place (Doherty).
 */
function Older({ children, busy, onClick }: { children: ReactNode; busy: boolean; onClick: () => void }) {
  return <Button variant="secondary" busy={busy} busyLabel="Loading…" onClick={onClick}>{children}</Button>;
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
  const late = useLate("replies", thread, thread.items.length === 0);
  // How many replies are not shown yet, when the server says (ADR 0210).
  const olderReplies = Math.max(0, (thread.data?.pages[0]?.total ?? 0) - thread.items.length);
  // A deleted comment keeps its place but not its author (ADR 0018): it is not "Someone left a comment".
  const name = comment.deletedAt ? "" : comment.authorName ?? "Someone";
  const author = comment.deletedAt ? "the deleted comment" : comment.authorId === user ? "You" : name;
  // The button ends the entry: its menu opens from that end, inside the column (R03b-27).
  const more = useMenuButton({ end: true });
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
      {late}
      {!late && thread.error && <LoadFailed inline what="The replies" error={thread.error} onRetry={() => thread.refetch()} busy={thread.isFetching} />}
      {replies && !late && thread.hasNextPage && <Older busy={thread.isFetchingNextPage} onClick={() => void thread.fetchNextPage()}>
        {olderReplies > 0 ? `Show ${counted(olderReplies, "older reply", "older replies")}` : "Show older replies"}<span className="visually-hidden"> to {author}</span></Older>}
      {replies && !late && thread.items.length > 0 && <ol className="replies" aria-label={`Replies to ${author}`}>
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
        {allowed.remove && <div role="separator" />}
        {allowed.remove && <button type="button" role="menuitem" tabIndex={-1} className="danger" onClick={() => { more.close(false); onOpen({ kind: "delete", comment }); }}>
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
  const parent = useQuery({ ...issueRead(useScope(), id), retry: false });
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
  const scope = useScope();
  const { user } = scope;
  const id = useId();
  const [filter, setFilter] = useState<Filter>("all");
  // A comment typed here and not sent, kept from an earlier visit or typed now: the head says so (Zeigarnik), the box under it resumes it.
  const [unsent, setUnsent] = useState(() => commentDrafts.has(`${issue.id}:`));
  const [open, setOpen] = useState<Open>();
  const menu = useMenuButton({ end: true });
  const people = usePeople([issue.projectId]);
  const unnamed = useUnnamed(issue.projectId);
  const types = useProjectTypes(issue.projectId).data;
  const options = useMentionable(issue.projectId);
  const comments = useComments(issue.id);
  const history = useInfiniteQuery(activityRead(scope, issue.id));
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
  const visible = filter === "all" ? rows.filter((row) => Date.parse(row.at) >= from) : rows;
  // How many the filter lists in all, from the server's totals (ADR 0210), and how many of them are not shown yet.
  const firstHistory = history.data?.pages[0];
  const older = olderCount(filter, { comments: comments.data?.pages[0]?.total, activity: firstHistory?.total, commentEntries: firstHistory?.commentEntries }, visible.length);
  const shown = [...visible].reverse().reduce<Row[]>((list, row) => {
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
    // Entries only: the day separators between them are not counted.
    const entry = focusFrom.current === undefined ? undefined : list.current?.querySelectorAll(":scope > .entry")[focusFrom.current];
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
      <h2 id={`${id}-title`}><ActivityIcon name="activity" />Activity{unsent && can.comment && <> <Marker>Unsent comment</Marker></>}</h2>
      <button {...menu.props} className="quiet activity-filter"><span className="visually-hidden">Show in activity: </span>{label}</button>
      {menu.at && <Menu label="Show in activity" at={menu.at} trigger={menu.button} onClose={menu.close}>
        {filters.map((item) => <button key={item.id} type="button" role="menuitemradio" tabIndex={-1} aria-checked={filter === item.id}
          onClick={() => { setFilter(item.id); menu.close(true); }}>{item.label}</button>)}
      </Menu>}
    </div>
    {can.comment && <CommentForm key={issue.id} issue={issue} label="Add a comment" people={options} attach={can.attach} onDraft={setUnsent} />}
    {error && <LoadFailed inline what="Activity" error={error} busy={comments.isFetching || history.isFetching}
      onRetry={() => { if (comments.error) void comments.refetch(); if (history.error) void history.refetch(); }} />}
    {(comments.isPending || history.isPending) && <Loading className="muted" shape="list" rows={3}>Loading activity…</Loading>}
    {/* One connected line through the entries (uniform connectedness), in days (chunking): a separator where the day changes. */}
    <ol ref={list} className="activity-list" aria-label={label}>
      {shown.map((row, at) => {
        const day = dayIn(row.at);
        const before = shown[at - 1];
        // Seen only: each entry's own time names its day, and a list that counted the separators as entries misled ("25 items").
        const separator = (!before || dayIn(before.at) !== day) && <li key={`day-${day}`} className="activity-day" aria-hidden="true"><span>{dayLabel(day, today())}</span></li>;
        return <Fragment key={row.id}>{separator}{"comment" in row
        ? <CommentItem issue={issue} comment={row.comment} can={can} people={options} onOpen={setOpen} />
        : <li className="entry change-group">
          <Avatar name={fullName(row.group.actorId)} />
          <div className="entry-main">
            <p className="entry-head"><strong>{row.group.actorId === user ? "You" : fullName(row.group.actorId)}</strong> <span className="muted"><span className="entry-said">made changes at </span>{stamp(row.at)}</span></p>
            <ul className="changes">
              {/* A run of description saves is one line (R03b-15): the newest save, with how many it stands for in data-count. */}
              {foldEdits(row.group.entries).map(({ entry, count, first }) => <li key={entry.id} className="history" data-kind={entry.kind} data-version={entry.version}
                data-actor={entry.actorId} data-at={entry.occurredAt} data-count={count > 1 ? count : undefined}>
                <ActivityIcon name={changeIcon(entry.kind)} />
                <span className="change-text">{change(entry, names)}{count > 1 && <span className="muted" {...tip(between(first, entry.occurredAt))}> · {count} times</span>}</span>
              </li>)}
            </ul>
          </div>
        </li>}</Fragment>;
      })}
    </ol>
    {/* The list goes on: it says how much is shown and offers the rest (Zeigarnik). */}
    {more.length > 0 && <div className="activity-more">
      {/* With the server's totals (ADR 0210) it says how many; an older server sends none, and then no number is guessed. */}
      <span className="muted">{older && older.left > 0 ? `The latest ${String(visible.length)} of ${String(older.total)} shown.` : `The latest ${String(shown.length)} shown; there is more before them.`}</span>
      <Older busy={comments.isFetchingNextPage || history.isFetchingNextPage} onClick={() => {
        focusFrom.current = shown.length;
        for (const load of more) void load();
      }}>{older && older.left > 0
        ? `Show ${filter === "comments" ? counted(older.left, "older comment") : filter === "changes" ? counted(older.left, "older change") : counted(older.left, "older entry", "older entries")}`
        : `Show older ${filter === "comments" ? "comments" : filter === "changes" ? "changes" : "activity"}`}</Older>
    </div>}
    {filter === "changes" && entries.length === 0 && !history.isPending && !history.error && <p className="muted">No changes yet.</p>}
    {filter === "comments" && comments.data && comments.items.length === 0 && <p className="muted">No comments yet.</p>}
    {open?.kind === "edit" && <EditComment issue={issue} comment={open.comment} people={options} onClose={close} returnFocus={returnFocus} />}
    {open?.kind === "delete" && <DeleteComment issue={issue} comment={open.comment} onClose={close} returnFocus={returnFocus} />}
  </section>;
}
