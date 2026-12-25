import { NavIcon, PriorityIcon } from "@schoty/design-tokens";
import type { IssuePatch } from "@schoty/sdk";
import { useId, useRef, useState, type ReactNode } from "react";
import { announce } from "./announce.tsx";
import { message } from "./api.ts";
import { DateText } from "./Badges.tsx";
import { focusAfter } from "./focus.ts";
import { DateIcon, NoAssigneeIcon } from "./icons/board.tsx";
import { NoPriorityIcon } from "./icons/issue-chrome.tsx";
import { useSave } from "./IssueProperties.tsx";
import { priorityLabel, useAssignable, useMilestones, useRefresh, useScope, type Issue } from "./issues.ts";
import { DuePopup } from "./NewIssuePopups.tsx";
import { Popover } from "./Popover.tsx";
import { Avatar, priorityOrder } from "./PropertyChip.tsx";
import { SelectPopup } from "./SelectPopup.tsx";
import { tip } from "./tooltip.ts";

/**
 * A card's property button (ADR 0091): a 28px bordered link button that opens `popup` 16px under it. `name` is its
 * accessible name. Read-only viewers get the same content as text.
 */
function PopButton({ name, issue, className, editable, children, popup, textNamed = false, tooltip }: {
  /** The hover text for the button (ADR 0092); read-only marks show `name`. */
  tooltip?: string | undefined;
  name: string; /** The issue's key, at the end of the button's name: a board has dozens of the same button (P16-008). */ issue: string; className: string; editable: boolean; children: ReactNode; popup: (close: () => void) => ReactNode;
  /** The visible text names the button (dates), so `name` only titles the popup: a spoken name must contain the visible text. */
  textNamed?: boolean;
}) {
  const id = useId();
  const anchor = useRef<HTMLButtonElement>(null);
  // The popup is drawn only while open: every card has several, and drawing them all (two-month date cards, people
  // lists) on each board render cost most of the board's rendering time (A14-3). Closing unmounts it, so it opens fresh.
  const [open, setOpen] = useState(false);
  if (!editable) return <span className={`${className} read-only`} {...tip(textNamed ? undefined : name)}>
    {textNamed ? children : <><span className="pop-marks" aria-hidden="true">{children}</span><span className="visually-hidden">{name}</span></>}</span>;
  // By id, not the ref: `popup` runs during render, where refs are not read.
  const close = () => { document.getElementById(`${id}-button`)?.focus(); document.getElementById(`${id}-pop`)?.hidePopover(); };
  return <>
    {/* Named by hidden text, not aria-label: the visible marks (initials, icons, a short value) are decoration beside it. */}
    <button ref={anchor} id={`${id}-button`} type="button" className={className} {...tip(tooltip ?? (textNamed ? undefined : name))} popoverTarget={`${id}-pop`} draggable={false}
      onClick={() => { setOpen(true); }}>{textNamed ? <>{children}<span className="visually-hidden">, {issue}</span></> : <><span className="pop-marks" aria-hidden="true">{children}</span><span className="visually-hidden">{name}, {issue}</span></>}</button>
    <Popover id={`${id}-pop`} anchor={anchor} label={name} className="select-pop" placement={{ gap: 16 }} onClosed={() => { setOpen(false); }}>{open && popup(close)}</Popover>
  </>;
}

/** Saves one field of a card's issue with If-Match; a conflict or failure is announced and the board refreshed. */
function useCardSave(issue: Issue) {
  const save = useSave(issue, issue.key);
  const refresh = useRefresh();
  return (patch: IssuePatch | ((latest: Issue) => IssuePatch), what: string) => {
    const card = document.querySelector(`.board [data-issue="${issue.id}"]`);
    const heading = card?.closest(".column")?.querySelector("h2, h3");
    save(patch).then((outcome) => {
      if (!("conflict" in outcome)) {
        // The board's filter may leave the card out now: its column's heading takes the focus the card had (P06-008), as after a move.
        focusAfter(() => document.querySelector(`.board [data-issue="${issue.id}"] .card-link`), () => {
          if (heading?.isConnected) announce(`Saved the ${what} of ${issue.key}. It is no longer shown on this board.`);
          return heading;
        });
      }
      if ("conflict" in outcome) { announce(`Someone else changed ${issue.key}, so its ${what} was not saved. The board has been refreshed.`, { failure: true }); void refresh(); }
      else announce(`Saved the ${what} of ${issue.key}.`);
    }, (error: unknown) => { announce(`Could not save the ${what} of ${issue.key}: ${message(error)}`, { failure: true }); });
  };
}

/** Adds or removes one assignee on the issue as it is by then: the card shows an earlier pick only once the board has refetched. */
const assigned = (id: string, add: boolean) => ({ assigneeIds }: Issue): IssuePatch => ({ assigneeIds: [...assigneeIds.filter((item) => item !== id), ...(add ? [id] : [])] });

/** The assignee avatar in the card's head: the first assignee (with "+n"), or an outline person; opens the Assignee popup. */
export function CardAssignee({ issue, editable, names }: { issue: Issue; editable: boolean; names: string[] }) {
  const { user } = useScope();
  const send = useCardSave(issue);
  const assignable = useAssignable(issue.projectId).data;
  const items = () => {
    const people = (assignable ?? []).map((person) => ({ id: person.id, label: person.displayName }));
    return [...people.filter((person) => person.id === user), ...people.filter((person) => person.id !== user)]
      .map((person) => ({ ...person, icon: <Avatar name={person.label} />, group: person.id === user ? "Current user" : "Members" }));
  };
  const [first] = names;
  const name = first ? `Assignees: ${names.join(", ")}` : "Add assignee";
  return <PopButton issue={issue.key} name={name} className="card-assignee" editable={editable} tooltip={first ? `Assigned to ${names.join(", ")}` : "Unassigned"}
    popup={() => <SelectPopup label="Assignees" search="Assignee" multi items={items()} selected={issue.assigneeIds} empty="No people"
      onPick={(value) => { send(assigned(value, !issue.assigneeIds.includes(value)), "assignees"); }} />}>
    {first ? <Avatar name={first} /> : <NoAssigneeIcon />}
    {names.length > 1 && <span className="more" aria-hidden="true">+{names.length - 1}</span>}
  </PopButton>;
}

/** The card's property row: priority (icon only), milestone and dates as buttons, each opening its popup. */
export function CardButtons({ issue, editable, priority, milestone: showMilestone, dates, late, children }: { issue: Issue; editable: boolean; priority: boolean; milestone: boolean; dates: boolean; /** Past its due date and not done. */ late: boolean; children?: ReactNode }) {
  const send = useCardSave(issue);
  const milestones = useMilestones(issue.projectId).data?.filter((item) => item.state === "open" || item.id === issue.milestoneId) ?? [];
  const priorityItems = priorityOrder.map((item) => ({ id: item, label: priorityLabel[item] ?? item, icon: item === "none" ? <NoPriorityIcon /> : <PriorityIcon priority={item} /> }));
  const milestoneItems = [{ id: "", label: "No milestone", icon: <NavIcon name="milestones" /> },
    ...milestones.map((item) => ({ id: item.id, label: item.state === "closed" ? `${item.name} (closed)` : item.name, icon: <NavIcon name="milestones" /> }))];
  const milestone = milestoneItems.find((item) => item.id && item.id === issue.milestoneId)?.label;
  const level = priorityLabel[issue.priority] ?? issue.priority;
  return <div className="card-buttons">
    {priority && <PopButton issue={issue.key} name={issue.priority === "none" ? "Set priority" : `Priority: ${level}`} className={`card-button icon-only card-priority priority-${issue.priority}`} editable={editable} tooltip="Set priority…"
      popup={(close) => <SelectPopup label="Priority" search="Set priority…" items={priorityItems} selected={[issue.priority]}
        onPick={(value) => { close(); if (value !== issue.priority) send({ priority: value as Issue["priority"] }, "priority"); }} />}>
      {issue.priority === "none" ? <NoPriorityIcon /> : <PriorityIcon priority={issue.priority} />}
    </PopButton>}
    {children}
    {showMilestone && milestones.length > 0 && <PopButton issue={issue.key} name={milestone ? `Milestone: ${milestone}` : "Milestone"} className={`card-button${milestone ? "" : " empty"}`} editable={editable} tooltip="Add to milestone"
      popup={(close) => <SelectPopup label="Milestone" search="Select milestone" items={milestoneItems} selected={[issue.milestoneId ?? ""]}
        onPick={(value) => { close(); if (value !== (issue.milestoneId ?? "")) send({ milestoneId: { value: value || null } }, "milestone"); }} />}>
      <NavIcon name="milestones" /><span className="card-button-text">{milestone ?? "Milestone"}</span>
    </PopButton>}
    {dates && issue.startDate && <PopButton issue={issue.key} name="Start date" textNamed className="card-button card-date" editable={editable}
      popup={(close) => <DuePopup title="Start date" caption="Work starts on this date" value={issue.startDate ?? ""} max={issue.dueDate ?? ""} close={close}
        onPick={(value) => { if (value !== issue.startDate) send({ startDate: { value: value || null } }, "start date"); }} />}>
      <DateIcon /><DateText prefix="Start " value={issue.startDate} />
    </PopButton>}
    {dates && issue.dueDate && <PopButton issue={issue.key} name="Due date" textNamed className={late ? "card-button card-date overdue" : "card-button card-date"} editable={editable}
      popup={(close) => <DuePopup value={issue.dueDate ?? ""} min={issue.startDate ?? ""} close={close}
        onPick={(value) => { if (value !== issue.dueDate) send({ dueDate: { value: value || null } }, "due date"); }} />}>
      {late ? <NavIcon name="clock" /> : <DateIcon />}<DateText prefix={late ? "Overdue, " : "Due "} tooltip={late ? "Overdue, due" : undefined} value={issue.dueDate} />
    </PopButton>}
  </div>;
}
