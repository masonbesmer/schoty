import type { components } from "@schoty/sdk";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import { APIError, api, check, data, pages, problemCode, versionTag } from "../api.ts";
import { focusSoon } from "../focus.ts";
import { Alert, CopyButton, Form, FormError, val } from "../forms.tsx";
import { issueCount } from "../naming.ts";
import { useEdits } from "../edits.ts";
import { Behind } from "../Conflict.tsx";
import { isWorkspaceAdmin, useKey, useScope, type Project } from "../issues.ts";
import { SaveBar, StoredSelect, useAdminAction } from "./common.tsx";
import { useSettingsGuard } from "./guard.ts";
import { ask } from "../confirm.tsx";
import { Loading, PageLoading } from "../loading.tsx";
import { LoadFailed } from "../LoadFailed.tsx";
import { TableScroll } from "../Table.tsx";
import { announce } from "../announce.tsx";
import { FormActions } from "../Dialog.tsx";
import { EmptyState } from "../EmptyState.tsx";
import { slugify } from "../naming.ts";
import { InfoTip } from "../Tip.tsx";
import { MoreMenu } from "../ux/Menu.tsx";

type Publication = components["schemas"]["Publication"];
type PublicationField = components["schemas"]["PublicationField"];
type PublicationInput = components["schemas"]["PublicationInput"];

const fieldOptions: { id: PublicationField; label: string }[] = [
  { id: "key", label: "Key" }, { id: "status", label: "Status" }, { id: "priority", label: "Priority" }, { id: "labels", label: "Labels" },
  { id: "startDate", label: "Start date" }, { id: "dueDate", label: "Due date" }, { id: "assignees", label: "Assignees (display names)" },
];
const maxIssues = 500;

export function useInstance() {
  return useQuery({
    queryKey: ["schoty", "instance"],
    staleTime: 60_000,
    queryFn: async ({ signal }) => data(await api.GET("/instance", { signal })),
  });
}

export function useWorkspace() {
  const { workspace } = useScope();
  const key = useKey();
  return useQuery({
    queryKey: key("workspace"),
    queryFn: async ({ signal }) => data(await api.GET("/workspaces/{workspace}", { params: { path: { workspace } }, signal })),
  });
}

/** The public URL of a just created or rotated publication. The server shows it only once. */
function OnceURL({ url, onDone }: { url: string; onDone: () => void }) {
  const [copied, setCopied] = useState("");
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => { ref.current?.focus(); }, [url]);
  return <div className="notice" role="status" tabIndex={-1} ref={ref}>
    <p>Copy the public URL now. It won’t be shown again; rotate the link to get a new one.</p>
    <code className="one-time">{url}</code>
    <div className="actions">
      <button type="button" className="secondary" onClick={() => {
        void navigator.clipboard.writeText(url).then(() => { setCopied("Copied"); }, () => { setCopied("Could not copy. Select the URL and copy it."); });
      }}>Copy URL</button>
      <button type="button" className="secondary" onClick={onDone}>Done</button>
      {copied && <span>{copied}</span>}
    </div>
  </div>;
}

/** Project settings › Public boards (ADR 0052): list, create, rotate, revoke or reactivate, delete. */
export function Publications({ project }: { project: Project }) {
  const { workspace, role } = useScope();
  const key = useKey()("admin", "publications", project.id);
  const client = useQueryClient();
  const instance = useInstance();
  const workspaceQuery = useWorkspace();
  const action = useAdminAction();
  const [url, setURL] = useState<string>();
  const [editing, setEditing] = useState<string>();
  const list = useQuery({
    queryKey: key,
    retry: false,
    queryFn: async ({ signal }) => pages(async (cursor) => data(await api.GET("/workspaces/{workspace}/projects/{project}/publications", {
      params: { path: { workspace, project: project.id }, query: cursor ? { cursor } : {} }, signal,
    }))),
  });
  const refresh = () => client.invalidateQueries({ queryKey: key });
  // Without the publish right the section is not for this person.
  if (problemCode(list.error) === "forbidden") return null;
  // Whether the server and the workspace allow public boards says what this section offers, so it needs all three answers.
  const reads = [list, instance, workspaceQuery];
  const failed = reads.find((read) => read.error && problemCode(read.error) !== "public_boards_disabled");
  const enabled = instance.data?.publicBoardsEnabled === true;
  const setting = workspaceQuery.data?.publicBoards ?? "off";
  const canPublish = enabled && setting !== "off" && Boolean(list.data) && !project.archivedAt;
  const path = (item: Publication) => ({ path: { workspace, project: project.id, publication: item.id }, header: { "If-Match": versionTag(item.version) } });
  const input = (item: Publication, active: boolean): PublicationInput => ({ name: item.name, layout: item.layout, fields: item.fields,
    issueIds: item.issueIds, slug: item.slug ?? null, indexable: item.indexable, active });

  return <section className="panel" aria-labelledby="publications-title">
    {action.dialog}
    <h3 id="publications-title" tabIndex={-1}>Public boards</h3>
    <p className="muted">A public board shows only the issues and fields you pick, read-only, to anyone with its link. Descriptions, comments, attachments and custom fields are never shared.</p>
    {instance.data && !enabled && <p className="notice">Public boards are turned off on this server.
      {isWorkspaceAdmin(role) && " You can still revoke and delete existing public boards."}</p>}
    {enabled && workspaceQuery.data && setting === "off" && <p className="notice">Public boards are turned off for this workspace.
      {isWorkspaceAdmin(role) && " Turn them on in Settings › Workspace."}</p>}
    {failed && <LoadFailed what="The published boards" error={failed.error} busy={reads.some((read) => read.isFetching)}
      onRetry={() => Promise.all(reads.filter((read) => read.error).map((read) => read.refetch()))} />}
    {!failed && reads.some((read) => read.isPending && !read.error) && <PageLoading shape="table" rows={2}>Loading public boards…</PageLoading>}
    {url && <OnceURL url={url} onDone={() => { setURL(undefined); focusSoon("publications-title"); }} />}
    <Alert>{action.error}</Alert>
    {list.data?.length === 0 && <EmptyState icon="boards" title="No public boards yet.">{canPublish ? "Pick the issues and fields to show below; only those are shared, read-only, by a link." : "A public board shares chosen issues, read-only, by a link."}</EmptyState>}
    {list.data && list.data.length > 0 && <TableScroll label="Published boards" actions cards><table className="issues">
      <caption className="visually-hidden">Public boards of {project.name}</caption>
      <thead><tr><th scope="col">Name</th><th scope="col">Shown</th><th scope="col">Status</th><th scope="col"><span className="visually-hidden">Actions</span></th></tr></thead>
      <tbody>{list.data.map((item) => <tr key={item.id}>
        <td>{item.name}{item.slug && <><br /><code>/p/s/{item.slug}</code></>}</td>
        <td>{issueCount(item.issueIds.length)} as a {item.layout}; {item.fields.length > 0
          ? item.fields.map((field) => fieldOptions.find((o) => o.id === field)?.label ?? field).join(", ") : "titles only"}{item.indexable && "; indexable"}</td>
        <td>{item.active ? "Shared" : "Revoked"}</td>
        <td className="actions">
          {/* A published board is edited in place: its links stay the same (A10-14). */}
          {canPublish && <button id={`edit-publication-${item.id}`} className="secondary" disabled={action.busy} aria-expanded={editing === item.id}
            onClick={() => { setEditing(editing === item.id ? undefined : item.id); }}>Edit<span className="visually-hidden"> {item.name}</span></button>}
          {/* The rarer actions wait behind "…" (Hick's law); Delete, which cannot be undone, comes last under a line. */}
          <MoreMenu label={`More actions for ${item.name}`} items={[
            ...canPublish && item.active ? [{ label: "Rotate link", run: () => {
              ask({ title: `Rotate the link of ${item.name}?`, detail: item.slug ? `The current URL and the slug URL /p/s/${item.slug} stop working. You can set a slug again afterwards.` : "The current URL stops working.", action: "Rotate link" }, () => {
                action.run(async () => {
                  const rotated = data(await api.POST("/workspaces/{workspace}/projects/{project}/publications/{publication}/rotate-token", { params: path(item) }));
                  setURL(rotated.url);
                  await refresh();
                });
              });
            } }] : [],
            // Revoking can be taken back, so it happens at once and the toast offers Undo (Tesler's law, Flow).
            ...item.active || canPublish ? [{ label: item.active ? "Revoke" : "Reactivate", disabled: action.busy, run: () => {
              const active = !item.active;
              action.run(async () => {
                const changed = data(await api.PUT("/workspaces/{workspace}/projects/{project}/publications/{publication}", { params: path(item), body: input(item, active) }));
                await refresh();
                announce(active ? `${item.name} is shared again; its links work.` : `${item.name} is revoked: its links show nothing until it is reactivated.`, { undo: () => {
                  action.run(async () => {
                    data(await api.PUT("/workspaces/{workspace}/projects/{project}/publications/{publication}", { params: path(changed), body: input(changed, !active) }));
                    await refresh();
                  });
                } });
              });
            } }] : [],
            { label: "Delete…", danger: true, disabled: action.busy, run: () => {
              ask({ title: `Delete the public board ${item.name}?`, detail: "Its links stop working and it cannot be restored.", action: "Delete" }, () => {
                action.run(async () => {
                  check(await api.DELETE("/workspaces/{workspace}/projects/{project}/publications/{publication}", { params: path(item) }));
                  await refresh();
                });
              });
            } },
          ]} />
        </td>
      </tr>)}</tbody>
    </table></TableScroll>}
    {canPublish && editing && list.data?.find((item) => item.id === editing) && <PublicationForm key={editing} project={project}
      existing={list.data.find((item) => item.id === editing)} onSaved={async () => {
        const id = editing;
        setEditing(undefined);
        await refresh();
        focusSoon(`edit-publication-${id}`);
      }} onCancel={() => { const id = editing; setEditing(undefined); focusSoon(`edit-publication-${id}`); }} />}
    {canPublish && !editing && <PublicationForm project={project} onSaved={async (created) => { if (created) setURL(created); await refresh(); }} />}
  </section>;
}

/** Creates a public board, or with `existing` edits one in place (same links): name, layout, fields, issues, slug. */
function PublicationForm({ project, existing, onSaved, onCancel }: {
  project: Project; existing?: Publication | undefined; onSaved: (url?: string) => Promise<void>; onCancel?: () => void;
}) {
  const { workspace } = useScope();
  const key = useKey();
  const id = useId();
  const action = useAdminAction();
  const [errors, setErrors] = useState<{ issues: string[]; slug: string; form: string }>({ issues: [], slug: "", form: "" });
  const issues = useQuery({
    queryKey: key("admin", "publication-issues", project.id),
    queryFn: async ({ signal }) => pages(async (cursor) => {
      const page = data(await api.GET("/workspaces/{workspace}/issues", { params: { path: { workspace }, query: { projectId: project.id, limit: 100, ...(cursor && { cursor }) } }, signal }));
      return { items: page.items, ...(page.nextCursor && { nextCursor: page.nextCursor }) };
    }),
  });
  const [filter, setFilter] = useState("");
  const wanted = filter.trim().toLowerCase();
  const shows = (issue: { key: string; title: string }) => !wanted || `${issue.key} ${issue.title}`.toLowerCase().includes(wanted);
  const describe = (issueId: string) => {
    const issue = issues.data?.find((item) => item.id === issueId);
    return issue ? `${issue.key} ${issue.title}` : issueId;
  };
  return <Form action={action} submit={(fields, form) => {
    const issueIds = fields.getAll("issue").filter((v): v is string => typeof v === "string");
    const chosen = fields.getAll("field").filter((v): v is PublicationField => fieldOptions.some((o) => o.id === v));
    const layout = val(fields, "layout") === "board" ? "board" : "list";
    const problems = { issues: [] as string[], slug: "", form: "" };
    if (issueIds.length === 0) problems.issues.push("Choose at least one issue.");
    if (issueIds.length > maxIssues) problems.issues.push(`Choose at most ${String(maxIssues)} issues.`);
    if (layout === "board" && !chosen.includes("status")) problems.form = "A board groups issues by status: include the Status field or choose the list layout.";
    setErrors(problems);
    if (problems.issues.length > 0 || problems.form) return;
    const slug = val(fields, "slug").trim();
    action.run(async () => {
      const body = { name: val(fields, "name").trim(), layout, fields: chosen, issueIds, slug: slug || null, indexable: fields.get("indexable") === "on" } as const;
      try {
        if (existing) {
          data(await api.PUT("/workspaces/{workspace}/projects/{project}/publications/{publication}", {
            params: { path: { workspace, project: project.id, publication: existing.id }, header: { "If-Match": versionTag(existing.version) } },
            body: { ...body, active: existing.active },
          }));
          await onSaved();
          return;
        }
        const created = data(await api.POST("/workspaces/{workspace}/projects/{project}/publications", {
          params: { path: { workspace, project: project.id } }, body: { ...body, active: true },
        }));
        form.reset();
        await onSaved(created.url);
      } catch (error) {
        const fieldErrors = error instanceof APIError ? error.problem?.fieldErrors ?? [] : [];
        const notPublishable = fieldErrors.filter((item) => item.field === "issueIds").map((item) =>
          `${describe(item.message ?? "")} can’t be published: it is no longer in this project or it is in the trash.`);
        if (notPublishable.length > 0) { setErrors({ issues: notPublishable, slug: "", form: "" }); return; }
        if (problemCode(error) === "slug_taken") { setErrors({ issues: [], slug: "That slug is already in use. Choose another.", form: "" }); return; }
        throw error;
      }
    });
  }}>
    <legend>{existing ? `Edit ${existing.name}` : "New public board"}</legend>
    {existing && <p className="muted">Changes show on the public page at once; its links stay the same.</p>}
    <label className="field"><span>Public board name</span><input name="name" required maxLength={200} defaultValue={existing?.name} /></label>
    <label className="field"><span>Layout</span><StoredSelect name="layout" defaultValue={existing?.layout ?? "board"}>
      <option value="board">Board, by status</option><option value="list">List</option>
    </StoredSelect></label>
    <fieldset>
      <legend>Fields shown besides the title</legend>
      <div className="check-row">{fieldOptions.map((option) => <label key={option.id} className="check">
        <input type="checkbox" name="field" value={option.id} defaultChecked={existing ? existing.fields.includes(option.id) : option.id === "status"} /> {option.label}
      </label>)}</div>
    </fieldset>
    <fieldset aria-describedby={errors.issues.length > 0 ? `${id}-issues` : undefined}>
      <legend>Issues to publish</legend>
      {issues.error && <LoadFailed inline what="The issues" error={issues.error} busy={issues.isFetching} onRetry={() => issues.refetch()} />}
      {issues.isPending && <Loading shape="list" rows={4}>Loading issues…</Loading>}
      {issues.data?.length === 0 && <p className="muted">This project has no issues yet. Create some, then publish them here.</p>}
      {/* A long list is narrowed by typing a key or words of a title; the ticks of hidden ones stay (choice overload). */}
      {(issues.data?.length ?? 0) > 7 && <label className="field table-filter"><span>Filter issues</span><input type="search" autoComplete="off" value={filter}
        onChange={(event) => { setFilter(event.target.value); }} onKeyDown={(event) => { if (event.key === "Enter") event.preventDefault(); }} /></label>}
      <div className="publication-issues">{(issues.data ?? []).map((issue) => <label key={issue.id} className="check" hidden={!shows(issue)}>
        <input type="checkbox" name="issue" value={issue.id} defaultChecked={existing?.issueIds.includes(issue.id)} /> <code>{issue.key}</code> {issue.title}
      </label>)}</div>
      {wanted && issues.data && !issues.data.some(shows) && <p className="muted">No issue matches “{filter.trim()}”.</p>}
      {errors.issues.length > 0 && <div id={`${id}-issues`} className="notice error" role="alert"><ul>{errors.issues.map((text) => <li key={text}>{text}</li>)}</ul></div>}
    </fieldset>
    <label className="field"><span>Slug (optional)</span>
      {/* Typed as words, it becomes a slug when the field is left (Postel's law): "Q1 Roadmap" → "q1-roadmap". */}
      <input name="slug" defaultValue={existing?.slug} pattern="[a-z0-9\-]{3,40}" required={false} spellCheck={false} autoComplete="off"
        aria-describedby={`${id}-slug`} aria-invalid={Boolean(errors.slug) || undefined}
        onBlur={(event) => { const tidy = slugify(event.target.value).slice(0, 40); if (tidy !== event.target.value.trim() || event.target.value !== event.target.value.trim()) event.target.value = tidy; }} />
    </label>
    <p id={`${id}-slug`} className={errors.slug ? "notice error" : "muted"} role={errors.slug ? "alert" : undefined}>
      {errors.slug || "3 to 40 lowercase letters, digits or hyphens. Also serves the board at /p/s/your-slug. Leave empty for the private link only."}</p>
    <label className="check"><input type="checkbox" name="indexable" defaultChecked={existing?.indexable} /> Allow search engines to index this board</label>
    <Alert>{errors.form || action.error}</Alert>
    <FormError />
    {/* Cancel, then the one primary of the Sharing part at the end edge (Jakob's law, Von Restorff effect). */}
    <FormActions onCancel={onCancel}><button type="submit">{existing ? "Save public board" : "Publish"}</button></FormActions>
  </Form>;
}

const settingLabel: Record<components["schemas"]["PublicBoardsSetting"], string> = {
  off: "Nobody (off)", admins: "Workspace owners and admins", managers: "Owners, admins and project managers",
};

/**
 * Settings › Workspace: its name, and who may publish public boards while the server allows them. `children` are the parts
 * under it: they come with the form, so that it does not push them down (ADR 0185).
 */
export function WorkspaceSettings({ children }: { children?: ReactNode }) {
  const { workspace, role } = useScope();
  const instance = useInstance();
  const workspaceQuery = useWorkspace();
  if (!isWorkspaceAdmin(role)) return <p className="notice">Only workspace owners and admins manage workspace settings.</p>;
  const reads = [workspaceQuery, instance];
  const error = workspaceQuery.error ?? instance.error;
  const loaded = workspaceQuery.data && instance.data;
  return <><section className="panel" aria-labelledby="workspace-title">
    <h2 id="workspace-title">Workspace</h2>
    {error && <LoadFailed what="The workspace settings" error={error} busy={reads.some((read) => read.isFetching)}
      onRetry={() => Promise.all(reads.filter((read) => read.error).map((read) => read.refetch()))} />}
    {!loaded && !error && <PageLoading shape="form" rows={3}>Loading workspace settings…</PageLoading>}
    {workspaceQuery.data && instance.data && <>
      <WorkspaceForm key={workspace} current={workspaceQuery.data} publicBoards={instance.data.publicBoardsEnabled === true} />
      <p className="muted">Workspace ID <code>{workspace}</code> <CopyButton text={workspace} quiet>Copy ID</CopyButton></p>
    </>}
  </section>{loaded && children}</>;
}

/** The workspace's name and who may publish. Its address stays: links and exports name the workspace by it (P20-011). */
function WorkspaceForm({ current, publicBoards }: { current: components["schemas"]["Workspace"]; publicBoards: boolean }) {
  const { workspace, user } = useScope();
  const client = useQueryClient();
  const key = useKey();
  const action = useAdminAction();
  const [saved, setSaved] = useState(false);
  const edits = useEdits(current.version, { name: current.name, publicBoards: current.publicBoards ?? "off" });
  useSettingsGuard(edits.dirty, "the workspace settings");
  const { value } = edits;
  const refresh = () => Promise.all([client.invalidateQueries({ queryKey: key("workspace") }), client.invalidateQueries({ queryKey: key("admin", "workspace") }), client.invalidateQueries({ queryKey: ["schoty", user, "workspaces"] })]);
  const save = (version: number) => {
    setSaved(false);
    action.run(async () => {
      const result = await api.PATCH("/workspaces/{workspace}", {
        params: { path: { workspace }, header: { "If-Match": versionTag(version) } },
        body: { name: value.name.trim(), ...publicBoards && { publicBoards: value.publicBoards } },
      });
      if (result.response.status === 412) { await refresh(); edits.refused(version, "The workspace"); return; }
      const next = data(result);
      edits.saved(next.version, { name: next.name, publicBoards: next.publicBoards ?? "off" });
      await refresh();
      setSaved(true);
    });
  };
  return <>
    {action.dialog}
    <Form action={action} submit={() => { save(edits.version); }}>
      <label className="field"><span>Name</span><input name="name" required maxLength={200} value={value.name} onChange={(event) => { setSaved(false); edits.set({ ...value, name: event.target.value }); }} /></label>
      {publicBoards ? <>
        <label className="field"><span>Who may publish public boards</span>
          <select name="publicBoards" value={value.publicBoards} onChange={(event) => { setSaved(false); edits.set({ ...value, publicBoards: event.target.value as keyof typeof settingLabel }); }}>
            {Object.entries(settingLabel).map(([item, text]) => <option key={item} value={item}>{text}</option>)}
          </select>
        </label>
        <p className="muted">Public boards show chosen issues and fields to anyone with the link. Turning this off makes every existing public board unreachable.</p>
      </> : <p className="notice">Public boards are turned off on this server. <InfoTip label="What to ask the server operator" text="Ask them to turn on SCHOTY_PUBLIC_BOARDS in the server’s settings." />{" "}
        Existing public boards stay unreachable; owners and admins can still revoke and delete them in each project’s settings.</p>}
      <Behind edits={edits} what="The workspace" busy={action.busy} onOverwrite={() => { save(current.version); }} onLoad={() => { action.clear(); edits.load(); }} />
      <FormError />
      {/* "Saved." beside the button, so that saying it moves nothing (R08b-9); "Not saved" while it holds changes. */}
      <SaveBar dirty={edits.dirty && !edits.behind} saved={saved}><button type="submit" disabled={edits.behind}>Save workspace settings</button></SaveBar>
    </Form>
  </>;
}
