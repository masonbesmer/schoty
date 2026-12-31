import type { components } from "@schoty/sdk";
import { useQueries } from "@tanstack/react-query";
import { useId, useState } from "react";
import { Conflict } from "./Conflict.tsx";
import { Dialog, DialogActions } from "./Dialog.tsx";
import { cardFieldsOf, rowColumns, type Column } from "./display.ts";
import { CardFieldChoices, ColumnChoices, GroupBy } from "./IssueTable.tsx";
import { api, data, message, versionTag } from "./api.ts";
import { announce } from "./announce.tsx";
import { focusAfter, nextRow } from "./focus.ts";
import { Alert, CountInput, Form, FormError, useAction, val } from "./forms.tsx";
import { may } from "./may.ts";
import { isWorkspaceAdmin, projectOfView, useKey, useRefresh, useScope, type SavedView } from "./issues.ts";
import { fieldGone, groupableFields, projectFields } from "./grouping.ts";
import { FilterBar, useViewProjects } from "./FilterBar.tsx";
import { joinFilter, savedFilter, splitFilter, withFilter } from "./filters.ts";
import { tip } from "./tooltip.ts";
import { TableScroll } from "./Table.tsx";
import { SearchSelect } from "./ux/SearchSelect.tsx";

type Columns = components["schemas"]["BoardColumns"];
type Mapping = components["schemas"]["BoardColumnMapping"];
type Background = components["schemas"]["ViewBackground"];
/** A column as edited: `limit` is its work-in-progress limit (ADR 0209), none when undefined. */
type Draft = { id?: string | undefined; key: string; name: string; limit?: number | undefined };
const slot = (m: Pick<Mapping, "projectId" | "type" | "status">) => `${m.projectId}|${m.type}|${m.status}`;

/** Edits a board's columns and the column of every readable project status. */
export function BoardSettings({ view, board, onClose }: { view: SavedView; board: Columns; onClose: () => void }) {
  // The columns as they were when the dialog opened: a save goes against their version, so it never undoes someone else's (P14-002).
  const [from, setFrom] = useState(board);
  return <Dialog title="Board columns" onClose={onClose}><ColumnsForm key={from.viewVersion} view={view} board={from} onLoad={setFrom} onClose={onClose} /></Dialog>;
}

function ColumnsForm({ view, board, onLoad, onClose }: { view: SavedView; board: Columns; onLoad: (latest: Columns) => void; onClose: () => void }) {
  const { workspace, projects } = useScope();
  const key = useKey();
  const refresh = useRefresh();
  const action = useAction();
  const [columns, setColumns] = useState<Draft[]>(board.columns.map((column) => ({ id: column.id, key: column.id, name: column.name, limit: column.wipLimit })));
  const limitHint = useId();
  const edit = (key: string, change: Partial<Draft>) => { setColumns((now) => now.map((item) => item.key === key ? { ...item, ...change } : item)); };
  const [placement, setPlacement] = useState(() => {
    const result = new Map<string, { column: string; isDefault: boolean }>();
    for (const column of board.columns) for (const m of column.mappings) result.set(slot(m), { column: column.id, isDefault: m.default });
    return result;
  });
  const [theirs, setTheirs] = useState<Columns>();
  const initial = new Set(board.columns.flatMap((column) => column.mappings.map((m) => m.projectId)));
  const [included, setIncluded] = useState<string[]>(() => [...initial]);
  const types = useQueries({
    queries: included.map((project) => ({
      queryKey: key("project-types", project),
      staleTime: 60_000,
      queryFn: async ({ signal }: { signal: AbortSignal }) => data(await api.GET("/workspaces/{workspace}/projects/{project}/issue-types", {
        params: { path: { workspace, project } }, signal,
      })).items,
    })),
  });

  const move = (at: number, by: number) => {
    const next = [...columns];
    const [item] = next.splice(at, 1);
    if (item) next.splice(at + by, 0, item);
    setColumns(next);
  };
  const place = (target: string, column: string) => {
    const next = new Map(placement);
    if (column) next.set(target, { column, isDefault: false }); else next.delete(target);
    setPlacement(next);
  };

  /** `over`: the newer columns these are saved over. One of ours that they no longer have is made again, as a new column. */
  const save = (version: number, over?: Columns) => {
    void action.run(async () => {
        const body = columns.map((column) => ({
          ...(column.id && (!over || over.columns.some((item) => item.id === column.id)) && { id: column.id }), name: column.name.trim(),
          ...(column.limit !== undefined && { wipLimit: column.limit }),
          mappings: [...placement].filter(([, value]) => value.column === column.key).map(([target, value]) => {
            const [projectId = "", type = "", status = ""] = target.split("|");
            return { projectId, type, status, default: value.isDefault };
          }).filter((m) => included.includes(m.projectId)),
        }));
        const path = { workspace, view: view.id };
        const result = await api.PUT("/workspaces/{workspace}/views/{view}/columns", {
          params: { path, header: { "If-Match": versionTag(version) } }, body: { columns: body },
        });
        if (result.response.status === 412) {
          setTheirs(data(await api.GET("/workspaces/{workspace}/views/{view}/columns", { params: { path } })));
          return;
        }
        data(result);
        await refresh();
        onClose();
    });
  };
  return <Form className="board-settings" action={action} submit={() => { save(board.viewVersion); }}>
      <legend className="visually-hidden">Columns</legend>
      <ol className="records column-rows">{columns.map((column, at) => <li key={column.key} className="inline-form">
        <label className="field"><span>Column {at + 1}</span><input id={`column-${column.key}`} name={`column-${column.key}`} value={column.name} required maxLength={100}
          onChange={(event) => { edit(column.key, { name: event.target.value }); }} /></label>
        {/* How many cards the column should hold at most; typed as people write numbers, empty for none (Postel's law). */}
        <label className="field column-limit"><span>Limit<span className="visually-hidden"> for {column.name || "the column without a name"}</span></span>
          <CountInput name={`limit-${column.key}`} value={column.limit} min={1} max={999} placeholder="None" aria-describedby={limitHint}
            onCount={(limit) => { edit(column.key, { limit }); }} onClear={() => { edit(column.key, { limit: undefined }); }} /></label>
        <button type="button" className="quiet" disabled={at === 0} aria-label={`Move ${column.name} up`} {...tip("Earlier on the board (further left)")} onClick={() => { move(at, -1); }}>↑</button>
        <button type="button" className="quiet" disabled={at === columns.length - 1} aria-label={`Move ${column.name} down`} {...tip("Later on the board (further right)")} onClick={() => { move(at, 1); }}>↓</button>
        <button type="button" className="quiet danger" onClick={(event) => {
          const next = nextRow(event.currentTarget, "li", "input");
          setColumns(columns.filter((item) => item.key !== column.key));
          focusAfter(next, "add-column");
          // Nothing is saved yet, and a slip is put right with Undo, which puts the column back where it was (Tesler's law, Flow).
          announce(`Removed the column ${column.name || "without a name"}. Save columns to keep it so.`, { undo: () => {
            setColumns((now) => now.some((item) => item.key === column.key) ? now : [...now.slice(0, at), column, ...now.slice(at)]);
            requestAnimationFrame(() => { document.getElementById(`column-${column.key}`)?.focus(); });
          } });
        }}>Remove<span className="visually-hidden"> {column.name}</span></button>
      </li>)}</ol>
      <p id={limitHint} className="hint">A limit is how many cards a column should hold at most, from 1 to 999; leave it empty for none.
        A column at its limit still takes cards, and its head says when it is over.</p>
      <button type="button" className="secondary" id="add-column" onClick={() => {
        const id = crypto.randomUUID();
        setColumns([...columns, { key: id, name: "New column" }]);
        // The new column's name is selected, so typing replaces it (P06-009).
        requestAnimationFrame(() => { const field = document.getElementById(`column-${id}`); if (field instanceof HTMLInputElement) { field.focus(); field.select(); } });
      }}>Add column</button>
      <h3>Statuses</h3>
      {/* Projects can be many: searchable (choice overload). */}
      <SearchSelect label="Show statuses from" value="" placeholder="Add a project…" onChange={(value) => { if (value) setIncluded([...included, value]); }}
        options={projects.filter((p) => !included.includes(p.id)).map((p) => ({ value: p.id, label: p.name }))} />
      {included.map((project, at) => {
        const name = projects.find((p) => p.id === project)?.name ?? "Project";
        return <TableScroll key={project} label={`Statuses of ${name}`}><table className="issues">
          <caption>{name}</caption>
          <thead><tr><th scope="col">Type and status</th><th scope="col">Column</th><th scope="col">Default for drops</th></tr></thead>
          <tbody>{(types[at]?.data ?? []).filter((t) => t.active).flatMap((t) => (t.statuses ?? []).map((status) => {
            const target = slot({ projectId: project, type: t.type.key, status: status.id });
            const current = placement.get(target);
            return <tr key={target}>
              <td>{t.type.settings.name} · {status.name}</td>
              <td><SearchSelect aria-label={`Column for ${name} ${t.type.settings.name} ${status.name}`} value={current?.column ?? ""}
                onChange={(value) => { place(target, value); }}
                options={[{ value: "", label: "Not on this board" }, ...columns.map((column) => ({ value: column.key, label: column.name || "Column without a name" }))]} /></td>
              <td><label className="check-target"><input type="checkbox" aria-label={`Default for ${name} ${t.type.settings.name} in its column`} disabled={!current}
                checked={current?.isDefault ?? false} onChange={(event) => {
                  const next = new Map(placement);
                  for (const [other, value] of next) {
                    if (event.target.checked && value.column === current?.column && other.startsWith(`${project}|${t.type.key}|`)) next.set(other, { ...value, isDefault: false });
                  }
                  if (current) next.set(target, { ...current, isDefault: event.target.checked });
                  setPlacement(next);
                }} /></label></td>
            </tr>;
          }))}</tbody>
        </table></TableScroll>;
      })}
      <FormError />
      {theirs && <Conflict what="This board" onOverwrite={() => { setTheirs(undefined); save(theirs.viewVersion, theirs); }} onLoad={() => { onLoad(theirs); }} />}
      <DialogActions><button type="submit" disabled={theirs !== undefined}>Save columns</button></DialogActions>
    </Form>;
}

const backgrounds: Background[] = ["slate", "sand", "sage", "sky", "lavender", "rose", "dawn", "lagoon", "meadow", "dusk"];

/** The view's background image (ADR 0061); the image id makes a replaced image a new URL. */
export const backgroundImageURL = (workspace: string, view: SavedView) =>
  `/api/v4/workspaces/${encodeURIComponent(workspace)}/views/${encodeURIComponent(view.id)}/background-image?v=${encodeURIComponent(view.display.backgroundImage ?? "")}`;

/** Uploads, previews and removes a board's background image; each change is saved at once. */
function BackgroundImage({ view, onChanged }: { view: SavedView; onChanged: (view: SavedView) => void }) {
  const { workspace } = useScope();
  const refresh = useRefresh();
  const action = useAction();
  const params = { path: { workspace, view: view.id }, header: { "If-Match": versionTag(view.version) } };
  return <div className="background-image">
    {view.display.backgroundImage && <>
      <img className="background-preview" src={backgroundImageURL(workspace, view)} alt="Current background image" />
      <button type="button" className="secondary" disabled={action.busy} onClick={() => void action.run(async () => {
        onChanged(data(await api.DELETE("/workspaces/{workspace}/views/{view}/background-image", { params })));
        await refresh();
      })}>Remove background image</button>
    </>}
    <label className="field"><span>{view.display.backgroundImage ? "Replace the background image" : "Background image"} (PNG, JPEG or WebP, up to 5 MB)</span>
      <input type="file" accept="image/png,image/jpeg,image/webp" disabled={action.busy} onChange={(event) => {
        const input = event.currentTarget;
        const file = input.files?.[0];
        if (!file) return;
        void action.run(async () => {
          const form = new FormData();
          form.set("file", file);
          try {
            onChanged(data(await api.POST("/workspaces/{workspace}/views/{view}/background-image", { params, body: { file: "" }, bodySerializer: () => form })));
          } finally { input.value = ""; }
          await refresh();
        });
      }} />
    </label>
    <Alert>{action.error}</Alert>
  </div>;
}

/** Renames a view and changes who can see it. */
export function ViewSharing({ view, onClose }: { view: SavedView; onClose: () => void }) {
  // As it was when the dialog opened: a save goes against that version, so it never undoes someone else's change (P14-002).
  const [from, setFrom] = useState(view);
  const [round, setRound] = useState(0);
  return <Dialog title="View settings" onClose={onClose}>
    <ViewForm key={round} view={from} onImage={setFrom} onLoad={(latest) => { setFrom(latest); setRound(round + 1); }} onClose={onClose} />
  </Dialog>;
}

function ViewForm({ view, onImage, onLoad, onClose }: { view: SavedView; onImage: (view: SavedView) => void; onLoad: (latest: SavedView) => void; onClose: () => void }) {
  const { workspace, projects, role, user } = useScope();
  const key = useKey();
  const refresh = useRefresh();
  const action = useAction();
  const id = useId();
  const [theirs, setTheirs] = useState<SavedView>();
  const [grouping, setGrouping] = useState(view.display.grouping);
  const [groupField, setGroupField] = useState(view.display.groupFieldId ?? "");
  const types = useQueries({
    queries: projects.map((project) => ({
      queryKey: key("project-types", project.id), staleTime: 60_000,
      queryFn: async ({ signal }: { signal: AbortSignal }) => data(await api.GET("/workspaces/{workspace}/projects/{project}/issue-types", {
        params: { path: { workspace, project: project.id } }, signal,
      })).items,
    })),
  });
  const fields = groupableFields(types.map((query) => query.data));
  // Custom field columns (QA A17-4); a stored field this reader cannot see stays in the view.
  const columnFields = projectFields(types.map((query) => query.data));
  const [fieldColumns, setFieldColumns] = useState<string[]>(view.display.fieldColumns ?? []);
  // A stored field this reader cannot use stays selectable, so saving keeps it unchanged.
  // Field grouping always names a field: the first usable one once the types have loaded.
  if (grouping === "field" && !groupField && fields[0]) setGroupField(fields[0].id);
  const hiddenField = view.display.groupFieldId !== undefined && !fields.some((field) => field.id === view.display.groupFieldId) ? view.display.groupFieldId : undefined;
  const [scope, setScope] = useState(view.scope);
  const [scopeProject, setScopeProject] = useState(projectOfView(view) ?? "");
  // Only the scopes this person may share with, as in Save as view (P09-007), and the one the view already has.
  const shareable = projects.filter((project) => may(project).configure || (view.scope === "project" && project.id === view.scopeId));
  const everyone = isWorkspaceAdmin(role) || view.scope === "workspace";
  const [layout, setLayout] = useState(view.display.layout);
  // A view without a list of columns draws the usual ones, which are ticked here; it stays without one until the reader changes them.
  const [columns, setColumns] = useState<Column[]>(view.display.columns);
  const [background, setBackground] = useState(view.display.background);
  // Stays absent ("all fields") unless the view stores a list or the reader changes it.
  const [stored, setCardFields] = useState(view.display.cardFields);
  const cardFields = cardFieldsOf({ cardFields: stored });
  // The editor shows the filter's chip-shaped rules; the rest (the project scope, nested groups) is kept as stored.
  const [{ rest, chips: initial }] = useState(() => splitFilter(view.query?.filter));
  const [chips, setChips] = useState(initial);
  const filterProjects = useViewProjects(view);
  const save = (form: FormData, from: SavedView) => {
    const scopeId = form.get("scopeId");
    const path = { workspace, view: view.id };
    void action.run(async () => {
      if (!view.query) throw new Error("This view uses filters you can’t read, so only its owner or an admin with access can change it.");
      // Someone else's version since the dialog opened: nothing is saved until the user has chosen between the two.
      const conflict = async () => { setTheirs(data(await api.GET("/workspaces/{workspace}/views/{view}", { params: { path } }))); };
      // A preset replaces a stored image, which only its own endpoint removes (ADR 0061).
      // Once removed, the view has no image, so a retry skips this step.
      const removed = Boolean(background && from.display.backgroundImage);
      let version = from.version;
      if (removed) {
        const result = await api.DELETE("/workspaces/{workspace}/views/{view}/background-image", { params: { path, header: { "If-Match": versionTag(version) } } });
        if (result.response.status === 412) { await conflict(); return; }
        const without = data(result);
        version = without.version;
        onImage(without);
        await refresh();
      }
      try {
        const result = await api.PUT("/workspaces/{workspace}/views/{view}", {
          params: { path, header: { "If-Match": versionTag(version) } },
          body: { name: val(form, "name").trim(), scope, query: withFilter(view.query, joinFilter(rest, chips)),
            display: { layout, grouping, ...(grouping === "field" && { groupFieldId: groupField }), columns, ...(fieldColumns.length > 0 && { fieldColumns }),
              ...(stored && { cardFields: stored }), ...(background && { background }),
              ...(view.display.hideClosedAfterDays && { hideClosedAfterDays: view.display.hideClosedAfterDays }),
              ...(view.display.hideReleased && { hideReleased: true }) },
            ...(scope === "project" && typeof scopeId === "string" && { scopeId }) },
        });
        if (result.response.status === 412) { await conflict(); return; }
        data(result);
      } catch (error) {
        if (removed) throw new Error(`The background image was removed, but the other settings were not saved: ${message(error)}`, { cause: error });
        throw error;
      }
      await refresh();
      onClose();
    });
  };
  return <Form action={action} id={id} submit={(form) => { save(form, view); }}>
      <label className="field"><span>View name</span><input name="name" defaultValue={view.name} required maxLength={200} /></label>
      <label className="field"><span>Visible to</span><select value={scope} onChange={(event) => { setScope(event.target.value as SavedView["scope"]); }}>
        <option value="personal">{view.ownerId === user ? "Only me" : "Only the owner"}</option>
        {shareable.length > 0 && <option value="project">Everyone in a project</option>}{everyone && <option value="workspace">Everyone in the workspace</option>}
      </select></label>
      {(shareable.length === 0 || !everyone) && <p className="hint">{shareable.length === 0 ? "Only managers of a project can share a view with everyone in it" : "You can share it with the projects you manage"}; workspace owners and admins can share one with the whole workspace.</p>}
      {/* A personal or workspace view whose filter names one project starts on that project (A06-4). */}
      {scope === "project" && <SearchSelect label="Project" name="scopeId" value={scopeProject || shareable[0]?.id || ""} onChange={setScopeProject}
        options={shareable.map((project) => ({ value: project.id, label: project.name }))} />}
      {view.query && <fieldset className="filter-editor"><legend>Issues shown</legend>
        <FilterBar chips={chips} onChange={setChips} base={joinFilter(rest, [])} saved={joinFilter(rest, [])} projects={filterProjects} />
        {savedFilter(joinFilter(rest, [])).other.length > 0 && <p className="hint">A rule without a × can’t be changed here. Saving keeps it.</p>}
      </fieldset>}
      <label className="field"><span>Show as</span><select value={layout} onChange={(event) => { setLayout(event.target.value as SavedView["display"]["layout"]); }}>
        <option value="board">Board</option><option value="list">List</option>
      </select></label>
      {/* Eleven choices: a searchable list, plain colours and gradients apart (choice overload, chunking). */}
      {layout === "board" && <SearchSelect label="Board background" value={background ?? ""} onChange={(value) => { setBackground(backgrounds.find((item) => item === value)); }}
        options={[{ value: "", label: "Default" }, ...backgrounds.map((item, at) => ({ value: item, label: item.charAt(0).toUpperCase() + item.slice(1), group: at < 6 ? "Colours" : "Gradients" }))]} />}
      {layout === "board" && <BackgroundImage view={view} onChanged={(next) => { onImage(next); if (next.display.backgroundImage) setBackground(undefined); }} />}
      {layout === "board" && <CardFieldChoices fields={cardFields} onChange={setCardFields} />}
      {layout === "list" && <>
        <GroupBy grouping={grouping} fieldId={groupField} fields={fields} withProject hiddenField={hiddenField} hiddenName={hiddenField && fieldGone(types.map((query) => query.data), hiddenField)}
          onChange={(next, field) => { setGrouping(next); setGroupField(field); }} />
        <ColumnChoices columns={columns.length > 0 ? columns : rowColumns} onChange={setColumns} blocked={cardFields.includes("blocked")}
          fields={columnFields} fieldColumns={fieldColumns} onFields={setFieldColumns}
          onBlocked={(on) => { setCardFields(on ? [...cardFields, "blocked"] : cardFields.filter((field) => field !== "blocked")); }} />
      </>}
      <p className="instruction">Shared views show each reader only the issues they can access.</p>
      <FormError />
      {theirs && <Conflict what="This view" onLoad={() => { onLoad(theirs); }}
        onOverwrite={() => { const form = document.getElementById(id); setTheirs(undefined); if (form instanceof HTMLFormElement) save(new FormData(form), theirs); }} />}
      <DialogActions><button type="submit" disabled={theirs !== undefined || (grouping === "field" && !groupField)}>Save view</button></DialogActions>
    </Form>;
}
