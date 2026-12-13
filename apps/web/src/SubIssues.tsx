import { NavIcon, PriorityIcon } from "@schoty/design-tokens";
import { useQuery } from "@tanstack/react-query";
import { useId, useRef, useState } from "react";
import { flushSync } from "react-dom";
import { api, data, message } from "./api.ts";
import { Avatars, DateText } from "./Badges.tsx";
import { CreateIssue } from "./CreateIssue.tsx";
import { Alert } from "./forms.tsx";
import { StatusMark } from "./IssueRows.tsx";
import { useNames } from "./IssueTable.tsx";
import { priorityLabel, useKey, useScope, workflowStatus, type Issue, type Project } from "./issues.ts";
import { usePreference } from "./prefs.ts";
import { href, navigate, useRoute } from "./route.ts";
import { PersonIcon } from "./icons/subissues.tsx";
import "./css/subissues.css";

/**
 * The issue's direct children as Huly-style rows (ADR 0086): a "Sub-issues (n)" header that collapses the list (per device)
 * and, with `project`, a "+" that opens the New issue dialog for a child. While there are none, editors get Huly's
 * "+ Add sub-issue" row (ADR 0089) and readers nothing.
 */
export function SubIssues({ issue, project }: { issue: Issue; project?: Project | undefined }) {
  const { workspace } = useScope();
  const key = useKey();
  const route = useRoute();
  const id = useId();
  const add = useRef<HTMLButtonElement>(null);
  const [creating, setCreating] = useState(false);
  const [collapsed, setCollapsed] = usePreference("subissues-collapsed", "false");
  const children = useQuery({
    queryKey: key("issue", issue.id, "children"),
    queryFn: async ({ signal }) => data(await api.GET("/workspaces/{workspace}/issues/{issue}/children", { params: { path: { workspace, issue: issue.id } }, signal })).items,
  });
  const items = children.data ?? [];
  const names = useNames(items);
  const dialog = creating && project && <CreateIssue project={project} parent={issue} onClose={() => {
    flushSync(() => { setCreating(false); });
    add.current?.focus();
  }} />;
  if (children.error) return <Alert>{message(children.error)}</Alert>;
  // With no children, Huly shows one "+ Add sub-issue" row for editors (ADR 0089); nothing for readers.
  if (items.length === 0) return children.isPending || !project ? null : <div className="add-subissue">
    <button ref={add} type="button" className="quiet" onClick={() => { setCreating(true); }}><NavIcon name="plus" />Add sub-issue</button>
    {dialog}
  </div>;
  const open = collapsed !== "true";
  return <section className="subissues" aria-label="Child issues">
    <div className="subissues-head">
      <h3><button type="button" className="quiet subissues-toggle" aria-expanded={open} aria-controls={id}
        onClick={() => { setCollapsed(open ? "true" : "false"); }}><NavIcon name="expand" />Sub-issues ({items.length})</button></h3>
      {project && <button ref={add} type="button" className="quiet subissues-add" title="Add sub-issue" aria-label="Add sub-issue"
        onClick={() => { setCreating(true); }}><NavIcon name="plus" /></button>}
    </div>
    {open && <ul id={id} className="subissue-rows">{items.map((child) => {
      const status = workflowStatus(names.typesOf(child.projectId), child);
      const priority = priorityLabel[child.priority] ?? child.priority;
      const target = { ...route, issue: child.key };
      return <li key={child.id} className="subissue-row">
        <span className={`subissue-priority priority-${child.priority}`} title={child.priority === "none" ? undefined : `Priority: ${priority}`}>
          {child.priority !== "none" && <><PriorityIcon priority={child.priority} /><span className="visually-hidden">Priority: {priority}</span></>}</span>
        <code className="subissue-key">{child.key}</code>
        {status ? <StatusMark status={status} /> : <span className="row-status"><span className="visually-hidden">{names.status(child)}</span></span>}
        <a className="subissue-title" href={href(target)} title={child.title} onClick={(event) => { event.preventDefault(); navigate(target); }}>{child.title}</a>
        {child.labelIds.slice(0, 2).map((label) => <span key={label} className="subissue-pill subissue-label">
          <span className="visually-hidden">Label: </span>{names.label(label)}</span>)}
        <span className="subissue-divider" aria-hidden="true" />
        <span className="subissue-date">
          <span className="visually-hidden">{child.dueDate ? "Due: " : "Updated: "}</span><DateText value={child.dueDate ?? child.updatedAt} /></span>
        {child.assigneeIds.length > 0 ? <Avatars names={child.assigneeIds.map(names.person)} full={child.assigneeIds.map(names.fullName)} limit={1} />
          : <span className="subissue-unassigned" title="Unassigned"><PersonIcon /><span className="visually-hidden">Unassigned</span></span>}
      </li>;
    })}</ul>}
    {dialog}
  </section>;
}
