import type { IssuePatch } from "@schoty/sdk";
import { labelOptions } from "./labels.tsx";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Fragment, useLayoutEffect, useRef, useState, type KeyboardEvent, type MouseEvent, type ReactNode, type RefObject } from "react";
import { createPortal } from "react-dom";
import { announce } from "./announce.tsx";
import { focusAfter, focusOn, pageHeading } from "./focus.ts";
import { clearOf, fit, isShown, onResize, typeAhead, visibleArea } from "./overlay.ts";
import { isDay, notADay } from "./dates.ts";
import { Dialog, DialogActions } from "./Dialog.tsx";
import { api, data, message, requestKey, versionTag } from "./api.ts";
import { untouched } from "./conflict.ts";
import { formatDay } from "./time.ts";
import { Alert, Form, FormError, useAction } from "./forms.tsx";
import { priorities, priorityLabel, useAssignable, useKey, useProjectLabels, useProjectTypes, useRefresh, useScope, type Issue } from "./issues.ts";
import { useMilestones } from "./Milestones.tsx";
import { IssueSearch, type IssueRef } from "./NewIssuePopups.tsx";
import { AttachForm, RelationForm } from "./IssueLinks.tsx";
import { Picker } from "./Picker.tsx";
import { href, navigate, useRoute } from "./route.ts";
import { ruleReasons } from "./rules.ts";
import { Transitions, useTransitions } from "./Transitions.tsx";

type Kind = "status" | "priority" | "assignees" | "labels" | "milestone" | "start" | "due" | "parent" | "relation" | "files" | "move" | "trash";
/** `checked` makes the item a menuitemcheckbox (Watch issue); `danger` draws it in the danger colour (Move to trash…). */
export type Item = { label: string; kind?: Kind; run?: () => void; href?: string; checked?: boolean; danger?: boolean };
/** `anchored`: opened from the "…" button (not at the pointer), so the menu must not cover that button. */
type Opened = { x: number; y: number; origin: HTMLElement | null; anchored?: boolean };
/** A dialog keeps the issue as it was when opened, so If-Match names the version the user saw. */
type Open = { kind: Kind; origin: HTMLElement | null; issue: Issue };

/**
 * Where focus goes back to: what had it when the menu opened, else this issue's "…" button (a card or row may have
 * been re-rendered or moved), else the main heading.
 */
const back = (origin: HTMLElement | null, id: string) => origin?.isConnected && origin !== document.body ? origin
  : document.querySelector(`[data-issue-menu="${id}"]`) ?? pageHeading();

/**
 * The issue a dialog acts on. It is the one shown when the dialog opened until an action meets a newer version (412): `renew`
 * loads that one, so pressing the button again acts on it instead of failing for ever (P12-006).
 */
function useCurrent(opened: Issue) {
  const { workspace } = useScope();
  const refresh = useRefresh();
  const [issue, setIssue] = useState(opened);
  const renew = async () => {
    const latest = data(await api.GET("/workspaces/{workspace}/issues/{issue}", { params: { path: { workspace, issue: opened.id } } }));
    setIssue(latest);
    void refresh();
    return latest;
  };
  return { issue, renew };
}
const changed = (key: string) => new Error(`${key} changed since you opened this. The latest version is loaded: check it, then press the button again.`);

/**
 * The actions menu of an issue (docs/26, V12-5; ADR 0073): the "…" button, plus `contextProps` that open the
 * same menu on right-click, the context-menu key or Shift+F10 over a card, row or header. Arrow keys move through
 * the menu; Escape closes it and focus goes back where it was. `choose` opens one action's dialog directly. `extra`
 * actions follow the field actions (Move to board in the backlog, ADR 0084).
 */
export function useIssueMenu(issue: Issue | undefined, extra: Item[] = []) {
  const [opened, setOpened] = useState<Opened>();
  const [dialog, setDialog] = useState<Open>();
  const button = useRef<HTMLButtonElement>(null);
  const open = (x: number, y: number, origin: Element | null, anchored = false) => {
    setOpened({ x, y, origin: origin instanceof HTMLElement ? origin : null, anchored });
  };
  const close = (focus: boolean) => {
    if (focus && issue) focusOn(back(opened?.origin ?? null, issue.id));
    setOpened(undefined);
  };
  const choose = (kind: Kind, origin: HTMLElement | null) => {
    if (issue) setDialog({ kind, origin, issue });
    setOpened(undefined);
  };
  // Events from the portalled menu and dialogs bubble through React to the card or row; only its own DOM counts.
  const own = (event: { currentTarget: Element; target: EventTarget }) => event.currentTarget.contains(event.target as Node) &&
    !(event.target as HTMLElement).closest("input:not([type=checkbox]):not([type=radio]), textarea, select, [contenteditable]");
  const contextProps = {
    onContextMenu: (event: MouseEvent) => {
      // Right-click over selected text keeps the browser's menu (Copy).
      if (!issue || !own(event) || getSelection()?.isCollapsed === false) return;
      event.preventDefault();
      open(event.clientX, event.clientY, document.activeElement);
    },
    onKeyDown: (event: KeyboardEvent) => {
      if (!issue || event.key !== "ContextMenu" && !(event.shiftKey && event.key === "F10") || !own(event)) return;
      event.preventDefault();
      const rect = (event.target as HTMLElement).getBoundingClientRect();
      open(rect.left, rect.bottom, event.target as Element);
    },
  };
  // While the issue is not known yet the button is drawn disabled, so it holds its place from the first paint (R03-1).
  const trigger = issue ? <button ref={button} type="button" className="quiet menu-button" aria-label={`Actions for ${issue.key}`} data-tooltip="More actions" aria-haspopup="menu"
    aria-expanded={Boolean(opened)} data-issue-menu={issue.id} onClick={(event) => {
      const rect = event.currentTarget.getBoundingClientRect();
      if (opened) close(false); else open(rect.left, rect.bottom, event.currentTarget, true);
    }}>…</button>
    : <button type="button" className="quiet menu-button" aria-label="More actions" aria-haspopup="menu" disabled>…</button>;
  const element = issue && <>
    {opened && <IssueActions issue={issue} extra={extra} at={opened} trigger={button} onClose={close} onChoose={(kind) => { choose(kind, opened.origin); }} />}
    {dialog && createPortal(<ActionDialog issue={dialog.issue} kind={dialog.kind} returnFocus={() => back(dialog.origin, dialog.issue.id)}
      onClose={() => { setDialog(undefined); }} />, document.body)}
  </>;
  return { trigger, element, contextProps, choose };
}

/** Copies text and announces `done`; the clipboard API exists only on secure origins (https or localhost). */
export function copy(text: string, done: string) {
  if (typeof navigator.clipboard === "undefined") { announce(`Copying needs a secure (https) connection. ${text}`, { failure: true }); return; }
  navigator.clipboard.writeText(text).then(() => { announce(done); }, () => { announce(`Could not copy. ${text}`, { failure: true }); });
}

/** Who approved the issue's current status (ADR 0055). */
export function useApprovals(issue: Issue | undefined) {
  const { workspace } = useScope();
  const key = useKey();
  const id = issue?.id ?? "";
  return useQuery({
    queryKey: key("issue", id, "approvals"), enabled: Boolean(issue),
    queryFn: async ({ signal }) => data(await api.GET("/workspaces/{workspace}/issues/{issue}/approvals", { params: { path: { workspace, issue: id } }, signal })).items,
  });
}

/**
 * The issue view's own "…" items (ADR 0086): Approve or Withdraw approval of the current status (ADR 0055), and
 * Watch issue as a checkbox (ADR 0056). The outcome is announced.
 */
export function useFollowItems(issue: Issue | undefined, canApprove: boolean): Item[] {
  const { workspace, user } = useScope();
  const key = useKey();
  const client = useQueryClient();
  const refresh = useRefresh();
  const approvals = useApprovals(issue);
  // Approve only where a transition from the current status needs approvals (ADR 0122, A07b-6).
  const needed = useTransitions(issue).data?.approvalsNeeded ?? false;
  const id = issue?.id ?? "";
  const watch = useQuery({
    queryKey: key("issue", id, "watch"), enabled: Boolean(issue),
    queryFn: async ({ signal }) => data(await api.GET("/workspaces/{workspace}/issues/{issue}/watch", { params: { path: { workspace, issue: id } }, signal })).watching,
  });
  if (!issue) return [];
  const fail = (error: unknown) => { announce(message(error), { failure: true }); };
  const approve = async (yes: boolean) => {
    const params = { path: { workspace, issue: issue.id }, header: { "If-Match": versionTag(issue.version) } };
    const result = yes ? await api.POST("/workspaces/{workspace}/issues/{issue}/approvals", { params }) : await api.DELETE("/workspaces/{workspace}/issues/{issue}/approvals/mine", { params });
    if (result.response.status === 412) {
      await refresh();
      throw new Error("The issue changed since you opened it. Review it, then try again.");
    }
    client.setQueryData(key("issue", issue.id, "approvals"), data(result).items);
    announce(yes ? `Approved ${issue.key}.` : `Withdrew your approval of ${issue.key}.`);
  };
  const toggleWatch = async (watching: boolean) => {
    const params = { params: { path: { workspace, issue: issue.id } } };
    const next = data(watching ? await api.DELETE("/workspaces/{workspace}/issues/{issue}/watch", params) : await api.PUT("/workspaces/{workspace}/issues/{issue}/watch", params));
    client.setQueryData(key("issue", issue.id, "watch"), next.watching);
    announce(next.watching ? `Watching ${issue.key}.` : `Stopped watching ${issue.key}.`);
  };
  const mine = approvals.data?.some((item) => item.userId === user) ?? false;
  const watching = watch.data;
  return [
    ...(approvals.data && (mine || canApprove && needed) ? [{ label: mine ? "Withdraw approval" : "Approve", run: () => { void approve(!mine).catch(fail); } }] : []),
    ...(watching === undefined ? [] : [{ label: "Watch issue", checked: watching, run: () => { void toggleWatch(watching).catch(fail); } }]),
  ];
}

/**
 * Where a Menu opens: its top left corner, or with `end` its top right corner (the menu then extends towards the start).
 * `anchored` says the point is the lower edge of the menu's own button: a menu that does not fit below it then opens above
 * the button, or beside it, instead of sliding up over it (R02b-22). A menu opened at the pointer leaves it out.
 */
export type MenuPoint = { x: number; y: number; end?: boolean; anchored?: boolean };

/** A button that opens a Menu under itself; closing with focus returns it to the button (account, workspace, project and board menus). */
/**
 * `beside` (or `true`) opens the menu to the right of the button, bottom-aligned (the rail's account menu, ADR 0086), instead
 * of below it. `end` opens it below the button ending at the button's end edge, for a button at the right end of a column,
 * whose menu would otherwise hang over what is beside the column. The default starts at the button's start edge.
 */
export function useMenuButton(how: boolean | { beside?: boolean; end?: boolean } = false) {
  const { beside = false, end = false } = typeof how === "boolean" ? { beside: how } : how;
  const button = useRef<HTMLButtonElement>(null);
  const [at, setAt] = useState<MenuPoint>();
  const close = (focus: boolean) => { setAt(undefined); if (focus) button.current?.focus(); };
  const toggle = () => {
    const rect = button.current?.getBoundingClientRect();
    setAt(at || !rect ? undefined : beside ? { x: rect.right + 8, y: rect.bottom } : end ? { x: rect.right, y: rect.bottom + 4, end: true, anchored: true }
      : { x: rect.left, y: rect.bottom + 4, anchored: true });
  };
  return { button, at, close, toggle, props: { ref: button, type: "button", "aria-haspopup": "menu", "aria-expanded": Boolean(at), onClick: toggle } as const };
}

/** Saves the issue as Markdown (the server renders it); a failure is announced. */
async function download(workspace: string, issue: Issue) {
  try {
    const blob = data(await api.GET("/workspaces/{workspace}/issues/{issue}/markdown", { params: { path: { workspace, issue: issue.id } }, parseAs: "blob" }));
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement("a");
    anchor.href = url;
    anchor.download = `${issue.key}.md`;
    anchor.click();
    URL.revokeObjectURL(url);
  } catch (error) { announce(`Could not download ${issue.key}: ${message(error)}`, { failure: true }); }
}

function IssueActions({ issue, extra, at, trigger, onClose, onChoose }: {
  issue: Issue; extra: Item[]; at: Opened; trigger: RefObject<HTMLButtonElement | null>; onClose: (focus: boolean) => void; onChoose: (kind: Kind) => void;
}) {
  const { workspace, projects } = useScope();
  const route = useRoute();
  const project = projects.find((item) => item.id === issue.projectId);
  const editable = project?.capabilities.mutateIssues ?? false;
  const link = new URL(href({ workspace, issue: issue.key }), location.origin).href;
  // Five groups with a rule between them (R02-16): open, the properties, this place's own actions with copy and export,
  // structure and files, then moving away and the trash. A group with nothing in it draws no rule.
  const groups: Item[][] = [
    [
      // Not from the issue's own view: it would only add a step to go Back over (P12-019).
      ...(route.issue === issue.key || route.issue === issue.id ? [] : [{ label: "Open", run: () => { navigate({ ...route, issue: issue.key }); } }]),
      { label: "Open in new tab", href: link },
    ],
    editable ? [
      { label: "Change status…", kind: "status" }, { label: "Priority…", kind: "priority" }, { label: "Assignees…", kind: "assignees" },
      { label: "Labels…", kind: "labels" }, { label: "Milestone…", kind: "milestone" },
      { label: "Start date…", kind: "start" }, { label: "Due date…", kind: "due" },
    ] : [],
    [
      ...extra,
      { label: "Copy key", run: () => { copy(issue.key, `Copied ${issue.key}.`); } },
      { label: "Copy link", run: () => { copy(link, `Copied the link to ${issue.key}.`); } },
      // Export sits in the issue's menu (ADR 0089).
      { label: "Download as Markdown", run: () => { void download(workspace, issue); } },
    ],
    editable ? [
      { label: issue.parentId ? "Change or clear parent…" : "Set parent…", kind: "parent" },
      { label: "Add relation…", kind: "relation" }, { label: "Attach files…", kind: "files" },
    ] : [],
    editable ? [{ label: "Move to project…", kind: "move" }, { label: "Move to trash…", kind: "trash", danger: true }] : [],
  ];

  return <Menu label={`Actions for ${issue.key}`} at={at} trigger={trigger} onClose={onClose}>
    {groups.filter((group) => group.length > 0).map((group, index) => <Fragment key={group[0]?.label}>
      {index > 0 && <div role="separator" />}
      {group.map((item) => item.href
        ? <a key={item.label} role="menuitem" tabIndex={-1} href={item.href} target="_blank" rel="noopener noreferrer" draggable={false}
          onClick={() => { onClose(true); }}>{item.label}</a>
        : <button key={item.label} type="button" role={item.checked === undefined ? "menuitem" : "menuitemcheckbox"} aria-checked={item.checked} tabIndex={-1}
          className={item.danger ? "danger" : undefined} onClick={() => {
            if (item.kind) { onChoose(item.kind); return; }
            onClose(true);
            item.run?.();
          }}>{item.label}</button>)}
    </Fragment>)}
  </Menu>;
}

/**
 * A menu at a point (V12-5): kept on screen with its first item focused. Arrow keys, Home and End move through its
 * menuitem, menuitemradio and menuitemcheckbox children, a letter goes to the next item that starts with it, Space picks
 * one; Escape and Tab close it with `onClose(true)` (the caller gives focus back) and a press outside it with
 * `onClose(false)`. A press on `trigger` is left to the trigger. `className` is added to the menu's own `menu` class.
 */
export function Menu({ label, at, trigger, onClose, className, children }: {
  label: string; at: MenuPoint; trigger: RefObject<HTMLElement | null>; onClose: (focus: boolean) => void; className?: string; children: ReactNode;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const [place, setPlace] = useState({ left: at.x, top: at.y });
  // A menu opened from inside a modal dialog belongs to it: the page behind is inert and painted under the top layer, so a
  // menu in the body could be neither seen nor used there (request F4-2). Fixed positioning still measures from the window.
  const [host] = useState<Element>(() => trigger.current?.closest("dialog[open]") ?? document.body);

  useLayoutEffect(() => {
    const menu = ref.current;
    if (!menu) return;
    // Keep the menu on screen (it scrolls when taller than the window), then focus its first item. When the window changes
    // size (a rotated or folded phone) it moves with its button, by the distance it opened at.
    const button = trigger.current;
    const from = button?.getBoundingClientRect();
    const keep = () => {
      const now = button?.getBoundingClientRect();
      const area = visibleArea();
      const width = menu.offsetWidth;
      const height = menu.offsetHeight;
      let left = at.x - (at.end ? width : 0) + (now && from ? now.left - from.left : 0);
      let top = at.y + (now && from ? now.top - from.top : 0);
      // A menu under its own button that would run past the bottom opens above the button, else beside it, so the button
      // and the pointer on it stay uncovered (R02b-22).
      const clear = at.anchored && now && top + height > area.bottom - 4 ? clearOf(now, width, height, area) : undefined;
      if (clear) { left = clear.left ?? left; top = clear.top; }
      setPlace({ left: fit(left, width, area.left + 4, area.right - 4), top: fit(top, height, area.top + 4, area.bottom - 4) });
    };
    keep();
    menu.querySelector<HTMLElement>("[role^=menuitem]")?.focus();
    // A press on the "…" button is left to its own toggle.
    const outside = (event: PointerEvent) => {
      const target = event.target as Node;
      if (!menu.contains(target) && !trigger.current?.contains(target)) onClose(false);
    };
    document.addEventListener("pointerdown", outside, true);
    const resized = onResize(() => {
      // The layout for the new size may not draw the button at all (the phone's top bar): then there is nothing to belong to.
      if (button?.isConnected && !isShown(button)) { onClose(true); focusAfter(); } else keep();
    });
    return () => {
      document.removeEventListener("pointerdown", outside, true);
      resized();
    };
    // Placed once when it opens; onClose changes every render.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [at]);

  function keys(event: KeyboardEvent<HTMLDivElement>) {
    const all = [...event.currentTarget.querySelectorAll<HTMLElement>("[role^=menuitem]")];
    const current = all.indexOf(document.activeElement as HTMLElement);
    const go = (index: number) => { all[(index + all.length) % all.length]?.focus(); };
    switch (event.key) {
      case "ArrowDown": go(current + 1); break;
      case "ArrowUp": go(current - 1); break;
      case "Home": go(0); break;
      case "End": go(all.length - 1); break;
      case "Escape": onClose(true); break;
      case " ": all[current]?.click(); break;
      // Tab leaves the menu from where it was opened, so the next stop follows the card or row.
      case "Tab": onClose(true); return;
      default: {
        // Type-ahead: one printable key, no modifier, not typed into a field inside the menu.
        if (event.key.length !== 1 || event.ctrlKey || event.metaKey || event.altKey || (event.target as HTMLElement).closest("input, textarea, select, [contenteditable]")) return;
        const found = typeAhead(all.map((item) => item.textContent), current, event.key);
        if (found < 0) return;
        go(found);
      }
    }
    event.preventDefault();
    event.stopPropagation();
  }

  return createPortal(<div ref={ref} role="menu" aria-label={label} className={className ? `menu ${className}` : "menu"} style={place} onKeyDown={keys}
    onContextMenu={(event) => { event.preventDefault(); }}>{children}</div>, host);
}

const titles: Record<Kind, string> = {
  status: "Change status", priority: "Priority", assignees: "Assignees", labels: "Labels", milestone: "Milestone",
  start: "Start date", due: "Due date", parent: "Parent", relation: "Add relation", files: "Attach files", move: "Move to project", trash: "Move to trash",
};

type Done = (text: string) => Promise<void>;

/** One action's dialog. Saving sends only that change, with If-Match on the version shown when it opened. */
function ActionDialog({ issue, kind, returnFocus, onClose }: { issue: Issue; kind: Kind; returnFocus: () => Element | null; onClose: () => void }) {
  const refresh = useRefresh();
  const done: Done = async (text) => {
    await refresh();
    if (text) announce(text);
    onClose();
  };
  return <Dialog title={`${titles[kind]}: ${issue.key}`} returnFocus={returnFocus} onClose={onClose}>
    {kind === "status" && <Transitions issue={issue} onChanged={() => done(`Changed the status of ${issue.key}.`)} />}
    {kind === "trash" && <Trash issue={issue} onDone={done} />}
    {kind === "move" && <Move issue={issue} onDone={done} />}
    {kind === "priority" && <PriorityForm issue={issue} onDone={done} />}
    {kind === "assignees" && <AssigneesForm issue={issue} onDone={done} />}
    {kind === "labels" && <LabelsForm issue={issue} onDone={done} />}
    {kind === "milestone" && <MilestoneForm issue={issue} onDone={done} />}
    {kind === "start" && <DateForm issue={issue} field="startDate" onDone={done} />}
    {kind === "due" && <DateForm issue={issue} field="dueDate" onDone={done} />}
    {kind === "parent" && <ParentForm issue={issue} onDone={done} />}
    {kind === "relation" && <RelationForm issue={issue} onDone={() => void done("")} />}
    {kind === "files" && <AttachForm issue={issue} onDone={() => void done("")} />}
  </Dialog>;
}

/**
 * A one-field form. `change` returns the patch and what to announce, or nothing when nothing differs from the issue it is
 * given; it may look things up first. When someone changed another field meanwhile the edit is saved over that version; when
 * they changed this one, the form says what it is now and a second Save replaces it.
 */
function FieldForm({ issue: opened, onDone, change, now, children, submit = "Save" }: {
  issue: Issue; onDone: Done; change: (issue: Issue) => Promise<[IssuePatch, string] | undefined>;
  /** The field's value on an issue, for the message about someone else's change. */
  now: (issue: Issue) => string; children: ReactNode; submit?: string;
}) {
  const { workspace } = useScope();
  const action = useAction();
  const { issue, renew } = useCurrent(opened);
  return <Form action={action} submit={() => {
    void action.run(async () => {
      const next = await change(issue);
      if (!next) { await onDone(""); return; }
      const [patch, done] = next;
      const send = (version: number) => api.PATCH("/workspaces/{workspace}/issues/{issue}", { params: { path: { workspace, issue: issue.id }, header: { "If-Match": versionTag(version) } }, body: patch });
      let result = await send(issue.version);
      if (result.response.status === 412) {
        const latest = await renew();
        if (untouched(patch, issue, latest)) result = await send(latest.version);
        if (result.response.status === 412) throw new Error(`Someone changed this while you had it open. It is now: ${now(latest)}. Your choice is still here; press ${submit} again to replace theirs.`);
      }
      data(result);
      await onDone(done);
    });
  }}>
    {children}
    <FormError />
    <DialogActions><button type="submit">{submit}</button></DialogActions>
  </Form>;
}

const listed = (ids: string[], options: { id: string; label: string }[], unknown: string) => ids.map((id) => options.find((item) => item.id === id)?.label ?? unknown).join(", ") || "none";
const same = (a: string[], b: string[]) => a.length === b.length && a.every((id) => b.includes(id));

function PriorityForm({ issue, onDone }: { issue: Issue; onDone: Done }) {
  const [priority, setPriority] = useState(issue.priority);
  return <FieldForm issue={issue} onDone={onDone} now={(on) => priorityLabel[on.priority] ?? on.priority} change={(on) => Promise.resolve(priority === on.priority ? undefined
    : [{ priority }, `Set the priority of ${issue.key} to ${priorityLabel[priority] ?? priority}.`])}>
    <label className="field"><span>Priority</span><select value={priority} data-autofocus onChange={(event) => { setPriority(event.target.value as Issue["priority"]); }}>
      {priorities.map((item) => <option key={item} value={item}>{priorityLabel[item]}</option>)}
    </select></label>
  </FieldForm>;
}

function AssigneesForm({ issue, onDone }: { issue: Issue; onDone: Done }) {
  const [assignees, setAssignees] = useState(issue.assigneeIds);
  const people = (useAssignable(issue.projectId).data ?? []).map((person) => ({ id: person.id, label: person.displayName }));
  return <FieldForm issue={issue} onDone={onDone} now={(on) => listed(on.assigneeIds, people, "someone without access")} change={(on) => Promise.resolve(same(assignees, on.assigneeIds) ? undefined
    : [{ assigneeIds: assignees }, `Updated the assignees of ${issue.key}.`])}>
    <Picker inline label="Assignees" options={people} selected={assignees} nameOf={() => "Person without access"} onChange={setAssignees} />
  </FieldForm>;
}

function LabelsForm({ issue, onDone }: { issue: Issue; onDone: Done }) {
  const [labels, setLabels] = useState(issue.labelIds);
  const options = labelOptions(useProjectLabels(issue.projectId).data);
  return <FieldForm issue={issue} onDone={onDone} now={(on) => listed(on.labelIds, options, "another label")} change={(on) => Promise.resolve(same(labels, on.labelIds) ? undefined
    : [{ labelIds: labels }, `Updated the labels of ${issue.key}.`])}>
    <Picker inline label="Labels" options={options} selected={labels} onChange={setLabels} />
  </FieldForm>;
}

function MilestoneForm({ issue, onDone }: { issue: Issue; onDone: Done }) {
  const [milestone, setMilestone] = useState(issue.milestoneId ?? "");
  const milestones = useMilestones(issue.projectId).data?.filter((m) => m.state === "open" || m.id === issue.milestoneId) ?? [];
  return <FieldForm issue={issue} onDone={onDone} now={(on) => on.milestoneId ? milestones.find((m) => m.id === on.milestoneId)?.name ?? "another milestone" : "no milestone"}
    change={(on) => Promise.resolve(milestone === (on.milestoneId ?? "") ? undefined
    : [{ milestoneId: { value: milestone || null } }, `Updated the milestone of ${issue.key}.`])}>
    <label className="field"><span>Milestone</span><select value={milestone} data-autofocus onChange={(event) => { setMilestone(event.target.value); }}>
      <option value="">No milestone</option>
      {milestones.map((m) => <option key={m.id} value={m.id}>{m.name}{m.state === "closed" ? " (closed)" : ""}</option>)}
    </select></label>
  </FieldForm>;
}

/** Start date… and Due date… (a plain date field, the route that works on any screen size, A15-1). */
function DateForm({ issue, field, onDone }: { issue: Issue; field: "startDate" | "dueDate"; onDone: Done }) {
  const [day, setDay] = useState(issue[field] ?? "");
  const name = field === "startDate" ? "start date" : "due date";
  return <FieldForm issue={issue} onDone={onDone} now={(on) => { const value = on[field]; return value ? formatDay(value) : "no date"; }}
    change={(on) => day && !isDay(day) ? Promise.reject(new Error(notADay)) : Promise.resolve(day === (on[field] ?? "") ? undefined
    : [{ [field]: { value: day || null } }, day ? `Set the ${name} of ${issue.key}.` : `Cleared the ${name} of ${issue.key}.`])}>
    <label className="field"><span>{field === "startDate" ? "Start date" : "Due date"}</span><input type="date" value={day} max="9999-12-31" data-autofocus onChange={(event) => { setDay(event.target.value); }} /></label>
  </FieldForm>;
}

/**
 * Set or change the parent with the New issue dialog's issue search (A17-6): the project's issues, searchable by
 * title, key or number. "No parent" makes the issue top-level.
 */
function ParentForm({ issue, onDone }: { issue: Issue; onDone: Done }) {
  const { workspace } = useScope();
  const key = useKey();
  const current = useQuery({
    queryKey: key("issue", issue.parentId ?? "", "parent-key"), enabled: Boolean(issue.parentId),
    queryFn: async ({ signal }) => data(await api.GET("/workspaces/{workspace}/issues/{issue}", { params: { path: { workspace, issue: issue.parentId ?? "" } }, signal })).key,
  });
  // undefined: unchanged; null: no parent.
  const [picked, setPicked] = useState<IssueRef | null>();
  const shown = picked === undefined ? issue.parentId && current.data ? { id: issue.parentId, key: current.data } : undefined : picked ?? undefined;
  return <FieldForm issue={issue} onDone={onDone} submit={picked === null ? "Clear parent" : "Save"} now={(on) => on.parentId ? "another parent" : "no parent"} change={(on) => {
    if (picked === undefined || (picked?.id ?? null) === (on.parentId ?? null)) return Promise.resolve(undefined);
    return Promise.resolve(picked === null ? [{ parentId: { value: null } }, `Cleared the parent of ${issue.key}.`]
      : [{ parentId: { value: picked.id } }, `Set the parent of ${issue.key} to ${picked.key}.`]);
  }}>
    <p role="status">{shown ? <>Parent: <strong>{shown.key}</strong></> : picked === null || !issue.parentId ? `${issue.key} is a top-level issue.` : "Loading the parent…"}</p>
    <IssueSearch project={issue.projectId} sameProject exclude={[issue.id]} label="Parent issue" search="Search this project’s issues…" value={shown}
      clear={issue.parentId || picked ? "No parent" : undefined} onPick={(value) => { setPicked(value ?? null); }} />
  </FieldForm>;
}

/** Closes or retargets the issue view when the action took its issue away (trash, or a move to a new key). */
function useLeave(issue: Issue) {
  const route = useRoute();
  return (next?: string) => {
    if (route.issue === issue.key || route.issue === issue.id) navigate({ ...route, issue: next }, true);
  };
}

function Trash({ issue: opened, onDone }: { issue: Issue; onDone: Done }) {
  const { workspace } = useScope();
  const { issue, renew } = useCurrent(opened);
  const leave = useLeave(issue);
  const action = useAction();
  const [children, setChildren] = useState(false);
  const run = (detachChildren: boolean) => action.run(async () => {
    const result = await api.DELETE("/workspaces/{workspace}/issues/{issue}", {
      params: { path: { workspace, issue: issue.id }, query: { detachChildren }, header: { "If-Match": versionTag(issue.version), "Idempotency-Key": requestKey() } },
    });
    if (result.error?.code === "issue_hierarchy_conflict" && !detachChildren) { setChildren(true); return; }
    if (result.response.status === 412) { await renew(); throw changed(issue.key); }
    if (!result.response.ok) data(result);
    leave();
    await onDone(`Moved ${issue.key} to the trash.`);
  });
  return <>
    <p>{children ? `${issue.key} has sub-issues. Move them to the top level and trash ${issue.key}?`
      : `Move ${issue.key} “${issue.title}” to the trash? You can restore it from the project’s trash.`}</p>
    <Alert>{action.error}</Alert>
    {/* The shared destructive look (white on the danger fill) and a Cancel, as every other confirmation (A15-1). */}
    <DialogActions safe>
      <button type="button" className="danger-fill" disabled={action.busy} onClick={() => void run(children)}>
        {children ? "Detach children and trash" : "Move to trash"}</button>
    </DialogActions>
  </>;
}

/**
 * Moves the issue to another project after a confirmation that names its new key prefix (the number is allocated
 * by the move), the workflow it will follow, the status it keeps and what it loses (labels, milestone).
 */
function Move({ issue: opened, onDone }: { issue: Issue; onDone: Done }) {
  const { workspace, projects } = useScope();
  const key = useKey();
  const { issue, renew } = useCurrent(opened);
  const leave = useLeave(issue);
  const action = useAction();
  const targets = projects.filter((item) => item.id !== issue.projectId && item.capabilities.mutateIssues && !item.archivedAt);
  const [target, setTarget] = useState(targets[0]?.id ?? "");
  // A parent or children cannot come along: said before the move is confirmed, not after a refusal (P12-005).
  const children = useQuery({
    queryKey: key("issue", issue.id, "children"),
    queryFn: async ({ signal }) => data(await api.GET("/workspaces/{workspace}/issues/{issue}/children", { params: { path: { workspace, issue: issue.id } }, signal })).items,
  });
  const [refused, setRefused] = useState(false);
  const detach = refused || Boolean(issue.parentId) || (children.data?.length ?? 0) > 0;
  const project = projects.find((item) => item.id === target);
  const sourceType = useProjectTypes(issue.projectId).data?.find((item) => item.type.key === issue.type);
  const targetTypes = useProjectTypes(target || undefined);
  const targetType = targetTypes.data?.find((item) => item.type.key === issue.type && item.active);
  const status = sourceType?.statuses?.find((item) => item.id === issue.status);
  // The server keeps the status only if the target workflow has it in the same category.
  const kept = targetType?.statuses?.find((item) => item.id === issue.status && item.category === status?.category);
  // The same workflow and version, another version of it, or another workflow (A04-1); no binding is the built-in one.
  const sameWorkflow = targetType?.workflow?.workflowId === sourceType?.workflow?.workflowId
    ? targetType?.workflow?.version === sourceType?.workflow?.version ? "the same workflow as now" : `version ${String(targetType?.workflow?.version)} of the same workflow`
    : "a different workflow";
  const typeName = sourceType?.type.settings.name ?? issue.type;
  const statusName = status?.name ?? issue.status;
  if (targets.length === 0) return <><p>There is no other project you can move issues into.</p><DialogActions cancel="Close" /></>;
  return <Form action={action} submit={() => {
    if (!project) return;
    void action.run(async () => {
      const result = await api.POST("/workspaces/{workspace}/issues/{issue}/move", {
        params: { path: { workspace, issue: issue.id }, header: { "If-Match": versionTag(issue.version), "Idempotency-Key": requestKey() } },
        // Labels belong to a project, so they stay behind; assignees move with the issue.
        body: { projectId: project.id, ...(issue.labelIds.length > 0 && { labelIds: [] }), ...(detach && { detachHierarchy: true }) },
      });
      if (result.error?.code === "issue_hierarchy_conflict" && !detach) {
        setRefused(true);
        throw new Error(`${issue.key} has a parent or sub-issues. Confirm again to detach them and move it.`);
      }
      if (result.response.status === 412) { await renew(); throw changed(issue.key); }
      // A closed destination workflow takes the issue only in a status its rules would let the mover reach (ADR 0114).
      if (result.error?.code === "move_status_unreachable") {
        // A move brings no approvals into another workflow version (ADR 0114 §1, ADR 0121).
        const reasons = ruleReasons(result.error, { approvals: "a transition on the way there needs approvals, which do not move with an issue" });
        throw new Error(`${project.key}’s ${typeName} workflow doesn’t let ${issue.key} arrive in ${statusName}${reasons ? `: ${reasons}` : ""}. `
          + `Change its status here first, then move it and continue with ${project.key}’s transitions.`);
      }
      const moved = data(result);
      leave(moved.key);
      await onDone(`Moved ${issue.key} to ${project.name} as ${moved.key}.`);
    });
  }}>
    <label className="field"><span>Project</span><select value={target} data-autofocus onChange={(event) => { setTarget(event.target.value); }}>
      {targets.map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}
    </select></label>
    {project && targetTypes.data && <div className="notice" role="status">
      {!targetType ? <p>{project.name} has no active {typeName} type, so {issue.key} can’t move there.</p> : <>
        <p>{issue.key} gets a new key in {project.name}: <strong>{project.key}-</strong> and the project’s next number. Links to {issue.key} keep working.</p>
        <p>{kept
          ? `It follows ${project.key}’s ${typeName} workflow (${sameWorkflow}) and keeps the status ${statusName}${kept.name === statusName ? "" : `, called ${kept.name} there`}`
            // A bound workflow may be closed: then its rules decide whether the mover could put the issue there (ADR 0121).
            + (targetType.workflow ? ` if that workflow’s rules let you put it there.` : ".")
          : `${project.key}’s ${typeName} workflow has no ${statusName} status of the same kind, so ${issue.key} can’t move there. Change its status first.`}</p>
        {issue.labelIds.length > 0 && <p>Its labels belong to this project and are removed.</p>}
        {issue.milestoneId && <p>Its milestone belongs to this project and is removed.</p>}
        {detach && <p>{issue.parentId && (refused || children.data?.length) ? "Its links to its parent and to its sub-issues are" : issue.parentId ? "Its link to its parent is" : "Its links to its sub-issues are"} removed: an issue and its parent are always in the same project.</p>}
      </>}
    </div>}
    <FormError />
    <DialogActions><button type="submit" disabled={!project || !targetType || !kept || children.isPending}>{detach ? `Detach and move to ${project?.key ?? ""}` : `Move to ${project?.key ?? "project"}`}</button></DialogActions>
  </Form>;
}
