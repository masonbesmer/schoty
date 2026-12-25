import { NavIcon, PriorityIcon } from "@schoty/design-tokens";
import { NoPriorityIcon } from "./icons/issue-chrome.tsx";
import { priorityLabel, type Issue, type useMilestones } from "./issues.ts";
import { priorityOrder } from "./PropertyChip.tsx";
import type { SelectItem } from "./SelectPopup.tsx";

type Milestones = ReturnType<typeof useMilestones>["data"];

/** The rows of the priority popup, wherever it opens (the properties, a card, a list's cell, an issue's menu). */
export const priorityItems = (): SelectItem[] => priorityOrder.map((item) => ({ id: item, label: priorityLabel[item] ?? item, icon: item === "none" ? <NoPriorityIcon /> : <PriorityIcon priority={item} /> }));

/** The milestones an issue can be put in: the open ones and its own. */
export const milestonesFor = (issue: Issue, milestones: Milestones) => milestones?.filter((item) => item.state === "open" || item.id === issue.milestoneId) ?? [];

/** The rows of the milestone popup; the first one, with no id, takes the issue out of its milestone. */
export const milestoneItems = (issue: Issue, milestones: Milestones): SelectItem[] => [{ id: "", label: "No milestone", icon: <NavIcon name="milestones" /> },
  ...milestonesFor(issue, milestones).map((item) => ({ id: item.id, label: item.state === "closed" ? `${item.name} (closed)` : item.name, icon: <NavIcon name="milestones" /> }))];
