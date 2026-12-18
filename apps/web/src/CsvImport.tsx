import type { components } from "@schoty/sdk";
import { useEffect, useRef, useState } from "react";
import { api, data, requestKey } from "./api.ts";
import { assign, csvRecords, distinctHeaders, downloadName, fieldLabel, guessMapping, mappingProblem, nameColumns, rowError, separatorHint, type CsvField, type CsvMapping } from "./csv.ts";
import { assignField, guessFieldMapping, type CsvFieldMapping } from "./csv.ts";
import { projectFields } from "./grouping.ts";
import { Alert, useAction } from "./forms.tsx";
import { isWorkspaceAdmin, useProjectTypes, useRefresh, useScope, type Project, type SavedView } from "./issues.ts";
import { href, follow } from "./route.ts";
import { formatStamp } from "./time.ts";

type Result = components["schemas"]["CsvImportResult"];
type Preset = "jira" | "linear";
type Source = { file: File; headers: string[]; names: string[] };

const outcomeLabel: Record<Result["rows"][number]["outcome"], string> = { valid: "Ready", created: "Created", failed: "Has errors", not_applied: "Not imported" };

/**
 * Project › Import CSV (ADR 0058): choose a file and a preset or map its columns, preview
 * every row without writing, then import all rows at once with an Idempotency-Key.
 */
export function CsvImport({ project }: { project: Project }) {
  const { workspace } = useScope();
  const refresh = useRefresh();
  const action = useAction();
  const statuses = new Map((useProjectTypes(project.id).data ?? []).flatMap((type) => type.statuses ?? []).map((status) => [status.id, status.name]));
  const [source, setSource] = useState<Source>();
  const [preset, setPreset] = useState<Preset | "">("");
  const [mapping, setMapping] = useState<CsvMapping>({});
  // Columns read as custom field values (QA A17-4), offered for the project's active fields.
  const customFields = projectFields([useProjectTypes(project.id).data]);
  const fieldNames = new Map(customFields.map((field) => [field.id, field.definition.name]));
  const [fieldMapping, setFieldMapping] = useState<CsvFieldMapping>({});
  const [fallback, setFallback] = useState(false);
  const [unfollow, setUnfollow] = useState(false);
  const [preview, setPreview] = useState<Result>();
  const [result, setResult] = useState<Result>();
  // One key per import attempt of the same file and settings; a retry repeats it, a change starts over.
  const [importKey, setImportKey] = useState<string>();
  // After an import the Import button is disabled, so focus goes to the result instead of the page body (A15-19).
  const imported = useRef<HTMLDivElement>(null);
  useEffect(() => { if (result?.committed) imported.current?.focus({ preventScroll: true }); }, [result]);
  const changed = () => { setPreview(undefined); setResult(undefined); setImportKey(undefined); };
  const problem = preset ? undefined : mappingProblem(mapping);

  const form = (file: File) => {
    const body = new FormData();
    body.set("file", file);
    if (preset) body.set("preset", preset); else body.set("mapping", JSON.stringify(mapping));
    if (!preset && Object.keys(fieldMapping).length > 0) body.set("fieldMapping", JSON.stringify(fieldMapping));
    if (fallback) body.set("statusFallback", "initial");
    if (unfollow) body.set("unfollow", "true");
    return body;
  };
  const fields = { file: "" };
  const runPreview = (file: File) => void action.run(async () => {
    const next = data(await api.POST("/workspaces/{workspace}/projects/{project}/imports/csv/preview", {
      params: { path: { workspace, project: project.id } }, body: fields, bodySerializer: () => form(file),
    }));
    // A preset becomes an explicit mapping that can be edited.
    setMapping(next.mapping);
    setFieldMapping(next.fieldMapping ?? {});
    setPreset("");
    setPreview(next);
    // A new preview replaces the last import's result (A08-3): the same file again shows its preview and can be imported.
    setResult(undefined);
    setImportKey(undefined);
  });
  const runImport = (file: File) => void action.run(async () => {
    const key = importKey ?? requestKey();
    setImportKey(key);
    const next = data(await api.POST("/workspaces/{workspace}/projects/{project}/imports/csv", {
      params: { path: { workspace, project: project.id }, header: { "Idempotency-Key": key } }, body: fields, bodySerializer: () => form(file),
    }));
    setResult(next);
    if (next.committed) await refresh();
  });

  const shown = result ?? preview;
  const ready = preview !== undefined && preview.rows.every((row) => row.outcome === "valid");
  const repeated = preview?.rows.filter((row) => row.importedAs).length ?? 0;
  return <div>
    <h2 id="import-title">Import CSV</h2>
    <p className="instruction">Each row becomes an issue in {project.name}. Up to 1,000 rows and 5 MiB per file; split larger exports into several files.
      Assignees must be emails of members who can be assigned here. A column can also fill a custom field: options by name, people by email.
      Rows go straight to the status and milestone the file names, open or closed: an import is not a workflow move. Descriptions are read as Markdown.
      Nothing is created until you import, and an import creates every row or none.</p>
    <fieldset disabled={action.busy} className="import-form">
      <label className="field"><span>CSV file</span><input type="file" accept=".csv,text/csv" onChange={(event) => {
        const file = event.target.files?.[0];
        changed();
        setSource(undefined);
        if (!file) return;
        void action.run(async () => {
          // The first 64 KiB hold the header row of any file the server accepts; the next rows show whether assignees are emails.
          const records = csvRecords(await file.slice(0, 65_536).text(), 51);
          // The server trims headers, so the mapping names them trimmed (QA A08-1).
          const headers = (records[0] ?? [""]).map((header) => header.trim());
          records[0] = headers;
          const names = nameColumns(records);
          setSource({ file, headers, names });
          const guessed = guessMapping(headers, names);
          setMapping(guessed);
          setFieldMapping(guessFieldMapping(headers, guessed, customFields));
        });
      }} /></label>
      <label className="field"><span>Columns from</span><select value={preset} onChange={(event) => {
        setPreset(event.target.value === "jira" || event.target.value === "linear" ? event.target.value : "");
        changed();
      }}>
        <option value="">My mapping below</option><option value="jira">Jira export (preset)</option><option value="linear">Linear export (preset)</option>
      </select></label>
      {preset && <p className="muted">The preset maps the export’s columns when you preview; you can change the mapping afterwards. Assignee columns hold names, so they are not imported.</p>}
      {source && !preset && <div className="table-scroll" tabIndex={0} role="region" aria-label="Column mapping"><table className="issues import-table">
        <caption>Column mapping</caption>
        <thead><tr><th scope="col">Column</th><th scope="col">Imported as</th></tr></thead>
        <tbody>{distinctHeaders(source.headers).map((header) => <tr key={header}>
          <th scope="row">{header || <em>(no name)</em>}</th>
          <td><select aria-label={`Import column ${header} as`} value={mapping[header] ?? (fieldMapping[header] ? `field:${fieldMapping[header]}` : "")} onChange={(event) => {
            const value = event.target.value;
            const custom = value.startsWith("field:") ? value.slice(6) : "";
            setMapping(assign(mapping, header, custom ? "" : value as CsvField | ""));
            setFieldMapping(assignField(fieldMapping, header, custom));
            changed();
          }}>
            <option value="">Not imported</option>
            {(Object.keys(fieldLabel) as CsvField[]).map((field) => <option key={field} value={field}>{fieldLabel[field]}</option>)}
            {customFields.length > 0 && <optgroup label="Custom fields">
              {customFields.map((field) => <option key={field.id} value={`field:${field.id}`}>{field.definition.name}</option>)}
            </optgroup>}
          </select>
          {source.names.includes(header) && <p className="hint">This column lists names, not emails, so it is not imported: assignees are matched by email only.
            A Schoty export lists assignees by name; assign them after importing.</p>}</td>
        </tr>)}</tbody>
      </table></div>}
      <label className="check"><input type="checkbox" checked={fallback} onChange={(event) => { setFallback(event.target.checked); changed(); }} />
        Import rows whose status is not in the workflow at the workflow’s first status</label>
      <label className="check"><input type="checkbox" checked={unfollow} onChange={(event) => { setUnfollow(event.target.checked); }} />
        Don’t follow imported issues (no notifications of their comments and status changes as their creator)</label>
      {source && separatorHint(source.headers) && <p className="notice error" role="alert">{separatorHint(source.headers)}</p>}
      {problem && source && <p className="muted">{problem}</p>}
      <div className="actions">
        <button type="button" className="secondary" disabled={!source || Boolean(problem)} onClick={() => { if (source) runPreview(source.file); }}>Preview</button>
        <button type="button" disabled={!source || !ready || result?.committed === true} onClick={() => { if (source) runImport(source.file); }}>
          Import {preview ? `${String(preview.rows.length)} ${preview.rows.length === 1 ? "issue" : "issues"}` : ""}</button>
      </div>
    </fieldset>
    <Alert>{action.error}</Alert>
    {preview && !ready && !result && <p className="notice error" role="alert">Fix the rows with errors in the file or the mapping, then preview again.</p>}
    {preview && !result && <p className="notice" role="status">
      Importing runs {project.name}’s automations on each new issue, as for issues created by hand: they may change the assignees, labels, dates or status the file gives.</p>}
    {preview?.importedAt && !result && <p className="notice" role="status">
      This file was already imported into {project.name} on {formatStamp(preview.importedAt)}. Importing it again creates its issues again.</p>}
    {repeated > 0 && !result && <p className="notice" role="status">
      {repeated === 1 ? "1 row has" : `${String(repeated)} rows have`} the external key of an issue an earlier import into {project.name} created. Importing creates {repeated === 1 ? "it" : "them"} again; remove {repeated === 1 ? "that row" : "those rows"} from the file to avoid duplicates.</p>}
    {result?.committed === false && <p className="notice error" role="alert">Nothing was imported: some rows have errors.</p>}
    {result?.committed && <div className="notice" role="status" tabIndex={-1} ref={imported}>
      <p>Imported {result.rows.length} {result.rows.length === 1 ? "issue" : "issues"}.</p>
      <ul className="records" aria-label="Imported issues">{result.rows.map((row) => row.key && <li key={row.row}>
        <a href={href({ workspace, project: project.id, issue: row.key })} onClick={(event) => { follow(event, { workspace, project: project.id, issue: row.key }); }}><code>{row.key}</code></a>{row.externalKey && <span className="muted"> from {row.externalKey}</span>}
      </li>)}</ul>
    </div>}
    {shown && !result?.committed && <div className="table-scroll" tabIndex={0} role="region" aria-label={result ? "Import result" : "Preview"}><table className="issues import-table">
      <caption>{result ? "Import result" : "Preview"}</caption>
      <thead><tr><th scope="col">Row</th><th scope="col">Title</th><th scope="col">Outcome</th><th scope="col">Status</th><th scope="col">Notes</th></tr></thead>
      <tbody>{shown.rows.map((row) => <tr key={row.row}>
        <td>{row.row}</td>
        <td className="text">{row.title ?? preview?.rows.find((item) => item.row === row.row)?.title ?? "—"}</td>
        <td>{outcomeLabel[row.outcome]}</td>
        <td>{row.status ? statuses.get(row.status) ?? row.status : "—"}</td>
        <td className="text"><ul className="notes">
          {row.errors.map((error, at) => <li key={`${String(at)}:${error.field}:${error.code}`} className="danger">{rowError(error, fieldNames)}</li>)}
          {row.statusFallback && <li>Status is not in the workflow; imported at the first status</li>}
          {row.newLabels && row.newLabels.length > 0 && <li>Creates labels {row.newLabels.join(", ")}</li>}
          {row.externalKey && <li>External key {row.externalKey}</li>}
          {row.importedAs && <li>Already imported as {row.importedAs}; importing again creates a second issue</li>}
        </ul></td>
      </tr>)}</tbody>
    </table></div>}
  </div>;
}

/** Downloads a saved view as CSV (up to 10,000 issues; X-Truncated says when more match). */
export function ExportCsv({ view }: { view: SavedView }) {
  const { workspace, role } = useScope();
  const action = useAction();
  const [truncated, setTruncated] = useState(false);
  // Owners and administrators see members' emails, so they may export assignees by email and import the file back (ADR 0105).
  const [emails, setEmails] = useState(false);
  return <>
    {isWorkspaceAdmin(role) && <label className="check"><input type="checkbox" checked={emails} onChange={(event) => { setEmails(event.target.checked); }} />
      Assignees as emails</label>}
    <button type="button" className="secondary" disabled={action.busy} onClick={() => void action.run(async () => {
      const result = await api.GET("/workspaces/{workspace}/views/{view}/export.csv", {
        params: { path: { workspace, view: view.id }, query: emails ? { emails: true } : {} }, parseAs: "blob" });
      const blob = data(result);
      setTruncated(result.response.headers.get("X-Truncated") === "true");
      const name = downloadName(result.response.headers.get("Content-Disposition"), "view.csv");
      const url = URL.createObjectURL(blob);
      const link = document.createElement("a");
      link.href = url;
      link.download = name;
      link.click();
      // Revoked later: the download may start after click() returns.
      setTimeout(() => { URL.revokeObjectURL(url); }, 60_000);
    })}>Export CSV</button>
    {truncated && <p className="notice" role="status">The file holds the first 10,000 issues of this view.</p>}
    <Alert>{action.error}</Alert>
  </>;
}
