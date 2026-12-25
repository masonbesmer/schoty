import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { useFieldSave, useSaid, whenGone, type Hold } from "./fieldSave.ts";
import { focusAfter, focusOn, pageHeading, type Target } from "./focus.ts";
import { priorityLabel, useMilestones, type Issue } from "./issues.ts";
import { DuePopup } from "./NewIssuePopups.tsx";
import { Popover } from "./Popover.tsx";
import { milestoneItems, priorityItems } from "./propertyItems.tsx";
import { SelectPopup } from "./SelectPopup.tsx";
import { formatDay } from "./time.ts";
import { StatusChoices, useTransitions } from "./Transitions.tsx";

/** The properties with a popup of their own: a row's cells and the matching items of an issue's menu open the same one (ADR 0198). */
export type Property = "status" | "priority" | "milestone" | "start" | "due";
export const propertyName: Record<Property, string> = { status: "Status", priority: "Priority", milestone: "Milestone", start: "Start date", due: "Due date" };

/** Where a popup opens: under the control that was pressed, or where the pointer was. */
export type PopupPlace = HTMLElement | { x: number; y: number };

/** How long a popup waits for its list (what the workflow allows, the milestones) before it opens with what there is. */
const WAIT_MS = 350;

/**
 * One property of an issue, changed in the popup that the issue's properties use for it (select list, status list or date
 * card), at a row's cell or an issue's menu. It is drawn only while it is open. Choosing saves at once; `hold` gets the new
 * value to show until the list has read it. A field is saved from the issue as it was when the popup opened (`useFieldSave`);
 * the statuses are those the issue can go to now.
 */
export function PropertyPopup({ id, issue: current, property, place, returnFocus, hold, onClosed }: {
  id: string; issue: Issue; property: Property; place: PopupPlace; returnFocus: Target; hold: Hold; onClosed: () => void;
}) {
  const [issue] = useState(current);
  const [element] = useState(() => place instanceof HTMLElement ? place : undefined);
  const spot = useRef<HTMLSpanElement>(null);
  const anchor = useRef<HTMLElement | null>(element ?? null);
  useEffect(() => { anchor.current ??= spot.current; }, []);
  const send = useFieldSave(issue, hold);
  const said = useSaid(issue);
  const { data: milestones, isPending: naming } = useMilestones(issue.projectId);
  // It opens with what it lists, not as a line that says it loads and then grows.
  const transitions = useTransitions(property === "status" ? current : undefined);
  const [waited, setWaited] = useState(false);
  useEffect(() => { const timer = setTimeout(() => { setWaited(true); }, WAIT_MS); return () => { clearTimeout(timer); }; }, []);
  const open = waited || !(property === "status" ? transitions.isPending : property === "milestone" && naming);
  const close = () => {
    const layer = document.getElementById(id);
    // Its row went meanwhile and took it along: the focus has gone on from there.
    if (!layer) return;
    focusOn(returnFocus, { preventScroll: true });
    layer.hidePopover();
  };
  // The issue left the list or the board while the popup was open (someone else moved it, or a filter): the row is still there
  // at this moment, so what stands beside it can be found.
  const { id: gone } = issue;
  useLayoutEffect(() => () => { if (document.getElementById(id)?.matches(":popover-open")) focusAfter(...whenGone(gone), pageHeading); }, [id, gone]);
  const date = (field: "startDate" | "dueDate", what: string) => (value: string) => {
    if (value !== (issue[field] ?? "")) send({ [field]: { value: value || null } }, { what, from: issue, shows: { [field]: value || undefined },
      done: value ? `Set the ${what} of ${issue.key} to ${formatDay(value)}.` : `Cleared the ${what} of ${issue.key}.`, now: (on) => on[field] ? formatDay(on[field]) : "no date" });
  };
  const content = () => {
    switch (property) {
      case "status": return <StatusChoices issue={current} onClose={close} onPick={async (run, to) => {
        const follow = said();
        const moved = await run();
        hold.show({ status: moved.status });
        hold.saved({ status: moved.status }, moved.version);
        close();
        void follow(`Changed the status of ${issue.key} to ${to.name}.`);
      }} />;
      case "priority": return <SelectPopup label="Priority" search="Set priority…" items={priorityItems()} selected={[issue.priority]} onPick={(value) => {
        close();
        const priority = value as Issue["priority"];
        if (priority !== issue.priority) send({ priority }, { what: "priority", from: issue, shows: { priority }, done: `Set the priority of ${issue.key} to ${priorityLabel[priority] ?? priority}.`,
          now: (on) => priorityLabel[on.priority] ?? on.priority });
      }} />;
      case "milestone": return <SelectPopup label="Milestone" search="Select milestone" items={milestoneItems(issue, milestones)} selected={[issue.milestoneId ?? ""]} onPick={(value) => {
        close();
        const name = (on: string | undefined) => milestones?.find((item) => item.id === on)?.name ?? (on ? "another milestone" : "no milestone");
        if (value !== (issue.milestoneId ?? "")) send({ milestoneId: { value: value || null } }, { what: "milestone", from: issue, shows: { milestoneId: value || undefined },
          done: value ? `Set the milestone of ${issue.key} to ${name(value)}.` : `Took ${issue.key} out of its milestone.`, now: (on) => name(on.milestoneId) });
      }} />;
      case "start": return <DuePopup title="Start date" caption="Work starts on this date" value={issue.startDate ?? ""} max={issue.dueDate ?? ""} close={close} onPick={date("startDate", "start date")} />;
      case "due": return <DuePopup value={issue.dueDate ?? ""} min={issue.startDate ?? ""} close={close} onPick={date("dueDate", "due date")} />;
    }
  };
  return <>
    {!element && "x" in place && <span ref={spot} aria-hidden="true" style={{ position: "fixed", insetBlockStart: place.y, insetInlineStart: place.x }} />}
    <Popover id={id} anchor={anchor} label={`${propertyName[property]}: ${issue.key}`} className="select-pop" open={open} onClosed={onClosed}>{open && content()}</Popover>
  </>;
}
