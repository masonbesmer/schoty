import { useEffect, useRef, useState, type FocusEvent } from "react";
import { announce } from "./announce.tsx";
import { api, data, message, requestKey, versionTag } from "./api.ts";
import { CreateIssue } from "./CreateIssue.tsx";
import { Form, FormError, useAction } from "./forms.tsx";
import type { components } from "@schoty/sdk";
import { chipsFromParam, ME, UNASSIGNED, type Chip } from "./filters.ts";
import { priorities, priorityLabel, statusName, typeName, useProjectTypes, useRefresh, useScope, type Issue, type Project, type WorkflowStatus } from "./issues.ts";
import { useRoute } from "./route.ts";

type IssueCreate = components["schemas"]["IssueCreate"];
import { usePreference } from "./prefs.ts";
import { closesOnBlur, creatableTypes, focusPlace, pastedTitles, pasteLimit, startingType, statusFor, titleLimit } from "./quickCreate.ts";
import { ruleReasons } from "./rules.ts";
import { Notice } from "./ux/Notice.tsx";
import { SearchSelect } from "./ux/SearchSelect.tsx";

/**
 * Creates an issue of `type` in the project and brings it to `target` by the route the server gives (ADR 0179): a direct move with
 * open transitions, else the shortest run of defined transitions whose rules pass, which enters Done and Canceled only at
 * its end. Without a route the issue stays where it was made. Returns the issue and, when it did not get there, why.
 */
async function createIn(workspace: string, project: Project, title: string, type: string, target: WorkflowStatus, extra: Prefill = {}) {
  let issue = data(await api.POST("/workspaces/{workspace}/issues", {
    params: { path: { workspace }, header: { "Idempotency-Key": requestKey() } }, body: { projectId: project.id, title, type, ...extra },
  }));
  const go = async (move: { toStatus: string } | { transitionId: string }) => {
    issue = data(await api.POST("/workspaces/{workspace}/issues/{issue}/transition", {
      params: { path: { workspace, issue: issue.id }, header: { "If-Match": versionTag(issue.version), "Idempotency-Key": requestKey() } }, body: move,
    }));
  };
  try {
    if (issue.status === target.id) return { issue, stopped: undefined };
    const offered = data(await api.GET("/workspaces/{workspace}/issues/{issue}/transitions", { params: { path: { workspace, issue: issue.id }, query: { to: target.id } } }));
    if (offered.directStatuses?.includes(target.id)) {
      await go({ toStatus: target.id });
      return { issue, stopped: undefined };
    }
    const { steps, unmetRules } = offered.route ?? { steps: [] };
    for (const step of steps) await go({ transitionId: step.id });
    if (steps.length > 0) return { issue, stopped: undefined };
    const reasons = ruleReasons({ ...(unmetRules && { unmetRules }) });
    return { issue, stopped: reasons ? `it can’t go on to ${target.name} yet: ${reasons}.` : `no transition of its workflow leads from there to ${target.name}.` };
  } catch (error) {
    return { issue, stopped: `it can’t go on to ${target.name}: ${message(error)}` };
  }
}

/** What a new issue takes from the filter in effect, so it does not vanish from the list it was typed into (Tesler's law). */
type Prefill = Pick<IssueCreate, "priority" | "assigneeIds" | "labelIds" | "milestoneId">;

/**
 * The values of the filter in effect that one new issue can take: a single priority, assignee ("Me" is the reader), label or
 * milestone chip. With them `said` names them for the composer's hint. Chips of several values say nothing about which to take.
 */
function usePrefill(): { prefill: Prefill; said: string[] } {
  const { user } = useScope();
  const route = useRoute();
  const chips = chipsFromParam(route.filter);
  const one = (field: Chip["field"]) => { const chip = chips.find((item) => item.field === field); return chip?.values.length === 1 ? chip.values[0] : undefined; };
  const priority = one("priority");
  const assignee = one("assignee");
  const label = one("label");
  const milestone = one("milestone");
  const prefill: Prefill = {
    ...(priority && (priorities as readonly string[]).includes(priority) && { priority: priority as Issue["priority"] }),
    ...(assignee && assignee !== UNASSIGNED && { assigneeIds: [assignee === ME ? user : assignee] }),
    ...(label && { labelIds: [label] }),
    ...(milestone && { milestoneId: milestone }),
  };
  const said = [
    prefill.priority && `priority ${priorityLabel[prefill.priority] ?? prefill.priority}`,
    prefill.assigneeIds && (assignee === ME ? "assigned to you" : "the filter’s assignee"),
    prefill.labelIds && "the filter’s label", prefill.milestoneId && "the filter’s milestone",
  ].filter((item): item is string => Boolean(item));
  return { prefill, said };
}

/** Lines pasted into the title, waiting for the choice between one issue a line and one title. */
type Pasted = { titles: string[]; left: number; text: string };

/**
 * The inline composer of a status group (ADR 0084, ADR 0206): a type picker and a title. Enter creates the issue in the group's
 * status and keeps the composer open, empty and focused, for the next one; Escape, or leaving it empty, closes it. Pasting
 * several lines offers one issue a line. A refused create keeps the title and offers the full New issue dialog.
 * `onClose` says whether Escape closed it (focus then goes back to what opened it).
 */
export function QuickCreate({ project, target, label, onClose, onCreated }: {
  project: Project; target: WorkflowStatus; label: string; onClose: (escaped: boolean) => void; onCreated?: ((issue: Issue) => void) | undefined;
}) {
  const { workspace } = useScope();
  const refresh = useRefresh();
  const action = useAction();
  const input = useRef<HTMLInputElement>(null);
  const [title, setTitle] = useState("");
  // The project's own, not the names of the issues shown: there are none in a new project.
  const types = useProjectTypes(project.id).data;
  const choices = creatableTypes(types);
  // Per device, like the groups' fold state: the type chosen last in this project's composer.
  const [last, setLast] = usePreference(`quick-create-type:${project.id}`, "task");
  const type = startingType(types, last);
  const [pasted, setPasted] = useState<Pasted>();
  const [progress, setProgress] = useState<string>();
  // The last create was refused: the full form is offered, with what was typed.
  const [refused, setRefused] = useState(false);
  const [full, setFull] = useState<string>();
  // Focus goes back to the title once the composer is enabled again, after a batch or a choice that unmounted the focused button.
  const refocus = useRef(false);
  useEffect(() => {
    if (action.busy || !refocus.current) return;
    refocus.current = false;
    input.current?.focus();
  });

  const { prefill, said } = usePrefill();
  const make = async (name: string) => {
    let made;
    try { made = await createIn(workspace, project, name, type, statusFor(types, type, target), prefill); } catch (error) {
      // What the filter asked for may not fit this project (a label of another one): the issue is made without it, and the
      // message says so, rather than refusing the title (Tesler's law).
      if (said.length === 0) throw error;
      made = await createIn(workspace, project, name, type, statusFor(types, type, target));
      made = { ...made, stopped: `${made.stopped ? `${made.stopped} ` : ""}It was made without ${said.join(", ")}: ${message(error)}` };
    }
    onCreated?.(made.issue);
    return made;
  };
  const one = () => {
    void action.run(async () => {
      setRefused(false);
      let made;
      try { made = await make(title.trim()); } catch (error) { setRefused(true); throw error; }
      setTitle("");
      await refresh();
      const where = statusName(types, made.issue);
      announce(made.stopped ? `Created ${made.issue.key} in ${where}; ${made.stopped}` : `Created ${made.issue.key} in ${where}.`, { failure: Boolean(made.stopped) });
    });
  };
  const several = (batch: Pasted) => {
    void action.run(async () => {
      setRefused(false);
      const stopped: string[] = [];
      let done = 0;
      try {
        for (const name of batch.titles) {
          setProgress(`Creating ${String(done + 1)} of ${String(batch.titles.length)}…`);
          const made = await make(name);
          if (made.stopped) stopped.push(`${made.issue.key}: ${made.stopped}`);
          done += 1;
        }
      } catch (error) {
        // What was made stays made; the rest waits for another try.
        setPasted({ ...batch, titles: batch.titles.slice(done) });
        await refresh();
        throw new Error(`Created ${String(done)} of ${String(batch.titles.length)} issues. “${batch.titles[done] ?? ""}” was refused: ${message(error)}`, { cause: error });
      } finally { setProgress(undefined); }
      setPasted(undefined);
      refocus.current = true;
      await refresh();
      const count = `${String(done)} ${done === 1 ? "issue" : "issues"}`;
      announce(stopped.length > 0 ? `Created ${count} in ${label}; ${stopped.join(" ")}` : `Created ${count} in ${label}.`, { failure: stopped.length > 0 });
    });
  };
  const asOne = (batch: Pasted) => {
    setTitle((current) => `${current}${current && !current.endsWith(" ") ? " " : ""}${batch.text.trim().replace(/\s*[\r\n]+\s*/gu, " ")}`.slice(0, titleLimit));
    setPasted(undefined);
    refocus.current = true;
  };
  // Leaving an empty composer closes it, unless for its own controls (the type list's popup included), the button that toggles
  // it, or another window. Focus that goes nowhere at first (a popup closing hands it back a moment later) is judged once it
  // has landed.
  const blurred = (event: FocusEvent<HTMLFormElement>) => {
    const form = event.currentTarget;
    const holds = Boolean(title.trim() || pasted || refused || full !== undefined);
    const decide = (next: Element | null) => {
      if (form.isConnected && closesOnBlur({ holds, busy: action.busy, windowFocused: document.hasFocus() }, focusPlace(form, next))) onClose(false);
    };
    if (event.relatedTarget instanceof Element) decide(event.relatedTarget);
    else window.setTimeout(() => { decide(document.activeElement); }, 0);
  };
  const count = pasted ? `${String(pasted.titles.length)} issues` : "";
  return <>
    <Form className="row-add quick-create" action={action} fieldset={false} submit={one} onBlur={blurred}
      onKeyDown={(event) => {
        // Escape in the type list's popup closes that popup only.
        if (event.key !== "Escape" || full !== undefined || (event.target as Element).closest("[popover]")) return;
        event.preventDefault(); event.stopPropagation(); onClose(true);
      }}>
      {/* The project's types come from data, so they can be more than seven: a searchable select (choice overload). A pick
          hands focus on to the title, where the next keystroke belongs. */}
      {choices.length > 1 && <SearchSelect className="quick-create-type" aria-label={`Type of the new issue in ${label}`} value={type} disabled={action.busy}
        options={choices.map((item) => ({ value: item.type.key, label: typeName(types, item.type.key) }))}
        onChange={(picked) => { setLast(picked); input.current?.focus(); }} />}
      <input ref={input} aria-label={`New issue in ${label}`} placeholder="What needs to be done?" value={title} required maxLength={titleLimit} autoFocus disabled={action.busy}
        enterKeyHint="done" onChange={(event) => { setTitle(event.target.value); if (refused) setRefused(false); }}
        onPaste={(event) => {
          const text = event.clipboardData.getData("text/plain");
          const { titles, left } = pastedTitles(text);
          if (titles.length < 2) return;
          event.preventDefault();
          setPasted({ titles, left, text });
        }} />
      {/* The same offer, words and weight as the New issue dialog's (similarity, VIEWS-13): a notice with Keep as one title, then
          Create n issues, both outlined: the page keeps its one filled button. */}
      {pasted && <div className="quick-create-paste" role="group" aria-label="Pasted lines">
        <Notice tone="info" title={`You pasted ${String(pasted.titles.length)} lines`} action={<>
          <button type="button" className="secondary" disabled={action.busy} onClick={() => { asOne(pasted); }}>Keep as one title</button>
          <button type="button" className="secondary" autoFocus disabled={action.busy} aria-busy={progress ? true : undefined} onClick={() => { several(pasted); }}>{progress ?? `Create ${count}`}</button>
        </>}>
          <p>Create one issue per line?{pasted.left > 0 && ` Only the first ${String(pasteLimit)} lines are used: ${String(pasted.left)} more ${pasted.left === 1 ? "is" : "are"} left out.`}</p>
        </Notice>
      </div>}
      {refused && !pasted && <button type="button" className="secondary quick-create-full" onClick={() => { setFull(title); }}>Open full form</button>}
      {/* What the new issue takes from the filter in effect is said, so nothing about it surprises (mental model). */}
      {said.length > 0 && !pasted && <p className="hint quick-create-hint">Enter adds it with {said.join(", ")}, as the filter asks.</p>}
      <FormError />
    </Form>
    {full !== undefined && <CreateIssue project={project} type={type} title={full} returnFocus={() => input.current}
      onDone={() => { setTitle(""); setRefused(false); action.clear(); }} onClose={() => { setFull(undefined); }} />}
  </>;
}
