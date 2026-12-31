import type { components } from "@schoty/sdk";
import { useEffect, useId, useRef, useState } from "react";
import { api, data, requestKey } from "./api.ts";
import { assign, csvRecords, decodeText, delimiterNote, delimiterOf, distinctHeaders, downloadName, fieldLabel, guessMapping, mappingProblem, nameColumns, previewSummary, repeatedColumn, rowError, toCsv, unreadable, withDates, type CsvField, type CsvMapping, type Delimiter } from "./csv.ts";
import { buttonClass } from "./ux/Button.tsx";
import { ProgressBar, Steps } from "./ux/Progress.tsx";
import { ErrorState, SuccessState } from "./ux/Result.tsx";
import { assignField, guessFieldMapping, type CsvFieldMapping } from "./csv.ts";
import { projectFields } from "./grouping.ts";
import { Alert, useAction } from "./forms.tsx";
import { importBar, uploadFetch, useImportProgress } from "./importProgress.ts";
import { isWorkspaceAdmin, useProjectTypes, useRefresh, useScope, type Project, type SavedView } from "./issues.ts";
import { href, follow, type Route } from "./route.ts";
import { formatDateTime, today } from "./time.ts";
import { WarningIcon } from "./icons/approvals.tsx";
import { DownloadIcon } from "./icons/board.tsx";
import { issueCount } from "./naming.ts";
import { LoadFailed } from "./LoadFailed.tsx";
import { Popover } from "./Popover.tsx";
import { TableScroll } from "./Table.tsx";
import { SearchSelect } from "./ux/SearchSelect.tsx";

type Result = components["schemas"]["CsvImportResult"];
type Preset = "jira" | "linear";
/** The chosen file as read here: its records, separator and encoding, so what is sent can be made strict (Postel's law). */
type Source = { file: File; headers: string[]; names: string[]; records: string[][]; delimiter: Delimiter; encoding: "utf-8" | "windows-1252" };

/** The most one import takes (the server's limit, said before a file is sent). */
const MAX_BYTES = 5 * 1024 * 1024;

/**
 * The file that is sent: the one chosen when it is already comma-separated UTF-8 with ISO dates, else the same rows written as
 * such (semicolons or tabs, Windows-1252, dates like 12/31/2026 are read here and sent strict). The same file always gives the
 * same bytes, so a repeated import is still noticed.
 */
function upload(source: Source, mapping: CsvMapping): File {
  const dated = withDates(source.records, mapping, today());
  if (source.delimiter === "," && source.encoding === "utf-8" && dated.changed === 0) return source.file;
  return new File([toCsv(dated.records)], source.file.name, { type: "text/csv" });
}

const outcomeLabel: Record<Result["rows"][number]["outcome"], string> = { valid: "Ready", created: "Created", failed: "Has errors", not_applied: "Not imported" };

/**
 * Project › Import CSV (ADR 0058): choose a file and a preset or map its columns, preview
 * every row without writing, then import all rows at once with an Idempotency-Key.
 */
export function CsvImport({ project }: { project: Project }) {
  const { workspace } = useScope();
  const refresh = useRefresh();
  const action = useAction();
  const types = useProjectTypes(project.id);
  const statuses = new Map((types.data ?? []).flatMap((type) => type.statuses ?? []).map((status) => [status.id, status.name]));
  const [source, setSource] = useState<Source>();
  const [preset, setPreset] = useState<Preset | "">("");
  const [mapping, setMapping] = useState<CsvMapping>({});
  // Columns read as custom field values (QA A17-4), offered for the project's active fields.
  const customFields = projectFields([types.data]);
  const definitions = new Map(customFields.map((field) => [field.id, field.definition]));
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
  // A preview is drawn under the form, often below the window: the buttons that go with it move to the top of the window, with
  // what came of it under them (R05-26). Focus stays on Preview, one Tab before Import; the first line is said as a status.
  const actions = useRef<HTMLDivElement>(null);
  useEffect(() => { if (preview) actions.current?.scrollIntoView({ block: "start" }); }, [preview]);
  const changed = () => { setPreview(undefined); setResult(undefined); setImportKey(undefined); };
  const problem = preset ? undefined : mappingProblem(mapping);
  // What only another file, or leaving a column out, can solve: said before the preview, which stays off (QA P08-005, P08-006).
  const refused = source && !preset ? repeatedColumn(source.headers, mapping, fieldMapping) : undefined;
  // Which of the two requests is running, for the bar that shows it is (Doherty threshold).
  const [phase, setPhase] = useState<"preview" | "import">();
  const fileInput = useRef<HTMLInputElement>(null);
  const startOver = () => {
    changed();
    setSource(undefined);
    setMapping({});
    setFieldMapping({});
    if (fileInput.current) { fileInput.current.value = ""; fileInput.current.focus(); }
  };

  const form = (chosen: Source) => {
    const body = new FormData();
    body.set("file", upload(chosen, preset ? {} : mapping));
    if (preset) body.set("preset", preset); else body.set("mapping", JSON.stringify(mapping));
    if (!preset && Object.keys(fieldMapping).length > 0) body.set("fieldMapping", JSON.stringify(fieldMapping));
    if (fallback) body.set("statusFallback", "initial");
    if (unfollow) body.set("unfollow", "true");
    return body;
  };
  const fields = { file: "" };
  // How far a preview or import has come (ADR 0211): the upload's bytes, then the server's count of rows.
  const progress = useImportProgress();
  const readProgress = async (key: string, signal: AbortSignal) => (await api.GET("/workspaces/{workspace}/imports/progress/{key}", {
    params: { path: { workspace, key } }, signal })).data;
  const runPreview = (chosen: Source) => void action.run(async () => {
    setPhase("preview");
    const next = data(await progress.run((key, onSent) => api.POST("/workspaces/{workspace}/projects/{project}/imports/csv/preview", {
      params: { path: { workspace, project: project.id }, header: { "Progress-Key": key } }, body: fields, bodySerializer: () => form(chosen), fetch: uploadFetch(onSent),
    }), readProgress).finally(() => { setPhase(undefined); }));
    // A preset becomes an explicit mapping that can be edited.
    setMapping(next.mapping);
    setFieldMapping(next.fieldMapping ?? {});
    setPreset("");
    setPreview(next);
    // A new preview replaces the last import's result (A08-3): the same file again shows its preview and can be imported.
    setResult(undefined);
    setImportKey(undefined);
  });
  const runImport = (chosen: Source) => void action.run(async () => {
    const key = importKey ?? requestKey();
    setImportKey(key);
    setPhase("import");
    const next = data(await progress.run((progressKey, onSent) => api.POST("/workspaces/{workspace}/projects/{project}/imports/csv", {
      params: { path: { workspace, project: project.id }, header: { "Idempotency-Key": key, "Progress-Key": progressKey } }, body: fields,
      bodySerializer: () => form(chosen), fetch: uploadFetch(onSent),
    }), readProgress).finally(() => { setPhase(undefined); }));
    setResult(next);
    if (next.committed) await refresh();
  });

  const bar = phase && importBar(progress.stage, phase === "import"
    ? { reading: "Reading the file…", verb: "Importing", noun: "issues" } : { reading: "Reading the file…", verb: "Checking", noun: "rows" });
  const shown = result ?? preview;
  const ready = preview !== undefined && preview.rows.every((row) => row.outcome === "valid");
  const repeated = preview?.rows.filter((row) => row.importedAs).length ?? 0;
  // Without the project's types the custom fields and the names of its statuses are missing, so nothing is mapped by hand.
  const unnamed = types.error && !types.data;
  const again = Boolean(preview?.importedAt) || repeated > 0;
  // Where the reader is in the import (goal-gradient effect): the first step counts as begun.
  const step = result?.committed ? 3 : preview ? 2 : source ? 1 : 0;
  const separator = source && delimiterNote(source.delimiter);
  const mappingOptions = [{ value: "", label: "Not imported" },
    ...(Object.keys(fieldLabel) as CsvField[]).map((field) => ({ value: field, label: fieldLabel[field], group: "Fields" })),
    ...customFields.map((field) => ({ value: `field:${field.id}`, label: field.definition.name, group: "Custom fields" }))];
  const issuesOf: Route = { workspace, project: project.id, tab: "issues" };
  return <div className="import-page">
    {/* The project header names the page; the heading stays for screen readers and names the region. */}
    <h2 id="import-title" className="visually-hidden">Import CSV</h2>
    <Steps steps={["Choose a file", "Match columns", "Review", "Done"]} current={step} label="Import steps" />
    {/* The one sentence everybody needs; the details for those who look (paradox of the active user, cognitive load). */}
    <p className="instruction">Each row becomes an issue in {project.name}. Nothing is created until you import, and an import creates every row or none.</p>
    <details className="folded import-about"><summary>What an import reads</summary>
      <ul>
        <li>Up to 1,000 rows and 5 MiB per file; split larger exports into several files.</li>
        <li>Commas, semicolons or tabs between columns; UTF-8 or a spreadsheet’s plain CSV encoding; headers in any letter case.</li>
        <li>Dates as 2026-12-31, 12/31/2026, 31.12.2026 or Dec 31 2026.</li>
        <li>Assignees as emails of members who can be assigned here. A column can also fill a custom field: options by name, people by email.</li>
        <li>Rows go straight to the status and milestone the file names, open or closed: an import is not a workflow move. Descriptions are read as Markdown.</li>
        <li>Importing runs {project.name}’s automations on each new issue, as for issues created by hand: they may change the assignees, labels, dates or status the file gives.</li>
      </ul>
    </details>
    <fieldset disabled={action.busy} className="import-form">
      <label className="field"><span>CSV file</span><input ref={fileInput} type="file" accept=".csv,.tsv,.txt,text/csv,text/tab-separated-values,text/plain" onChange={(event) => {
        const file = event.target.files?.[0];
        changed();
        setSource(undefined);
        if (!file) return;
        void action.run(async () => {
          // The limits are said before anything is sent (Postel's law: clear boundaries).
          const bytes = new Uint8Array(await file.arrayBuffer());
          const unusable = unreadable(bytes.slice(0, 65_536));
          if (unusable) throw new Error(unusable);
          if (file.size > MAX_BYTES) throw new Error("This file is larger than 5 MiB, the most one import takes. Split it into several files and import them one after another.");
          const decoded = decodeText(bytes);
          if (!decoded) throw new Error(unreadable(new Uint8Array([0])) ?? "This file is not CSV text.");
          const delimiter = delimiterOf(decoded.text);
          const records = csvRecords(decoded.text, Infinity, delimiter);
          // The server trims headers, so the mapping names them trimmed (QA A08-1).
          const headers = (records[0] ?? [""]).map((header) => header.trim());
          records[0] = headers;
          // The first rows show whether assignees are emails.
          const names = nameColumns(records.slice(0, 51));
          setSource({ file, headers, names, records, delimiter, encoding: decoded.encoding });
          const guessed = guessMapping(headers, names);
          setMapping(guessed);
          setFieldMapping(guessFieldMapping(headers, guessed, customFields));
        });
      }} /></label>
      {separator && <p className="hint" role="status">{separator}</p>}
      <label className="field"><span>Columns from</span><select value={preset} onChange={(event) => {
        setPreset(event.target.value === "jira" || event.target.value === "linear" ? event.target.value : "");
        changed();
      }}>
        <option value="">My mapping below</option><option value="jira">Jira export (preset)</option><option value="linear">Linear export (preset)</option>
      </select></label>
      {preset && <p className="muted">The preset maps the export’s columns when you preview; you can change the mapping afterwards. Assignee columns hold names, so they are not imported.</p>}
      {unnamed && <LoadFailed inline what="This project’s issue types" error={types.error} busy={types.isFetching} onRetry={() => types.refetch()} />}
      {source && !preset && !unnamed && <TableScroll label="Column mapping"><table className="issues import-table">
        <caption>Column mapping</caption>
        <thead><tr><th scope="col">Column</th><th scope="col">Imported as</th></tr></thead>
        <tbody>{distinctHeaders(source.headers).map((header) => <tr key={header}>
          <th scope="row">{header || <em>(no name)</em>}</th>
          {/* A dozen fields and the project's custom fields: searchable, in groups (choice overload). */}
          <td><SearchSelect aria-label={`Import column ${header} as`} value={mapping[header] ?? (fieldMapping[header] ? `field:${fieldMapping[header]}` : "")} onChange={(value) => {
            const custom = value.startsWith("field:") ? value.slice(6) : "";
            setMapping(assign(mapping, header, custom ? "" : value as CsvField | ""));
            setFieldMapping(assignField(fieldMapping, header, custom));
            changed();
          }} options={mappingOptions} />
          {source.names.includes(header) && <p className="hint">This column lists names, not emails, so it is not imported: assignees are matched by email only.
            A Schoty export lists assignees by name; assign them after importing.</p>}</td>
        </tr>)}</tbody>
      </table></TableScroll>}
      <label className="check"><input type="checkbox" checked={fallback} onChange={(event) => { setFallback(event.target.checked); changed(); }} />
        Import rows whose status is not in the workflow at the workflow’s first status</label>
      <label className="check"><input type="checkbox" checked={unfollow} onChange={(event) => { setUnfollow(event.target.checked); }} />
        Don’t follow imported issues (no notifications of their comments and status changes as their creator)</label>
      {refused && <p className="notice error" role="alert">{refused}</p>}
      {problem && source && <p className="muted">{problem}</p>}
      <div ref={actions} className="actions">
        <button type="button" className="secondary" disabled={!source || Boolean(problem ?? refused) || (Boolean(unnamed) && !preset)} onClick={() => { if (source) runPreview(source); }}>Preview</button>
        <button type="button" disabled={!source || !ready || result?.committed === true} onClick={() => { if (source) runImport(source); }}>
          Import {preview ? `${issueCount(preview.rows.length)}${again ? " again" : ""}` : ""}</button>
      </div>
    </fieldset>
    {/* A wait the reader can see and measure (Doherty threshold, goal-gradient effect, ADR 0211): the upload's bytes, then
        "Importing 120 of 480 issues" as the server works through the rows; words alone while it reads the file. */}
    {phase && <ProgressBar label={phase === "import" ? `Importing ${preview ? issueCount(preview.rows.length) : "the file"}` : "Checking every row of the file"}
      value={bar?.value}>{bar?.text}</ProgressBar>}
    <Alert>{action.error}</Alert>
    {/* Here before it has anything to say, so that a screen reader says it when it does. */}
    <p role="status" className="import-summary">{preview && !result && previewSummary(preview.rows)}</p>
    {/* One thing asks for attention at a time (selective attention, VIEWS-06): rows to fix first, else the duplicates warning.
        The automations note lives in "What an import reads". */}
    {preview && !ready && !result && <p className="notice error" role="alert">Fix the rows with errors in the file or the mapping, then preview again.</p>}
    {again && ready && !result && <div className="notice warning" role="alert">
      <strong>Importing creates duplicates.</strong>{" "}
      {preview.importedAt && `This file was already imported into ${project.name} on ${formatDateTime(preview.importedAt)}. `}
      {repeated > 0 && `${repeated === 1 ? "1 row is" : `${String(repeated)} rows are`} already here from an earlier import (see Notes below); remove ${repeated === 1 ? "it" : "them"} from the file to avoid a second copy.`}</div>}
    {/* The end of the flow, designed (peak-end rule): a failure says what was kept and how to go on; a success gives the count,
        every new issue and the next step. */}
    {result?.committed === false && <ErrorState level={3} title="Nothing was imported"
      kept="Your file and the column mapping. Fix the rows marked below in the file or the mapping, then preview again.">
      {previewSummary(result.rows.map((row) => ({ outcome: row.outcome === "failed" ? "failed" : "valid" })))} An import creates every row or none, so no issue was created.
    </ErrorState>}
    {result?.committed && <div className="import-done" role="status" tabIndex={-1} ref={imported}>
      <SuccessState level={3} focus={false} title={`Imported ${issueCount(result.rows.length)}.`}
        next={<>
          <a className={buttonClass("secondary")} href={href(issuesOf)} onClick={(event) => { follow(event, issuesOf); }}>Show them in Issues</a>
          <button type="button" className="quiet" onClick={startOver}>Import another file</button>
        </>}>
        <p>They are in {project.name}, with the statuses and milestones the file names.</p>
        <ul className="records" aria-label="Imported issues">{result.rows.map((row) => row.key && <li key={row.row}>
          <a href={href({ workspace, project: project.id, issue: row.key })} onClick={(event) => { follow(event, { workspace, project: project.id, issue: row.key }); }}><code>{row.key}</code></a>{row.externalKey && <span className="muted"> from {row.externalKey}</span>}
        </li>)}</ul>
      </SuccessState>
    </div>}
    {shown && !result?.committed && <TableScroll label={result ? "Import result" : "Preview"} cards><table className="issues import-table import-preview">
      <caption>{result ? "Import result" : "Preview"}</caption>
      <thead><tr><th scope="col">Row</th><th scope="col">Title</th><th scope="col">Outcome</th><th scope="col">Status</th><th scope="col">Notes</th></tr></thead>
      <tbody>{shown.rows.map((row) => {
        const title = row.title ?? preview?.rows.find((item) => item.row === row.row)?.title;
        const notes = [
          // An error is marked by its icon and words, not by red ink alone (GLOB-12).
          ...row.errors.map((error, at) => <li key={`${String(at)}:${error.field}:${error.code}`} className="danger"><WarningIcon /><span className="visually-hidden">Error: </span>{rowError(error, definitions)}</li>),
          row.statusFallback && <li key="status">Status is not in the workflow; imported at the first status</li>,
          row.newLabels && row.newLabels.length > 0 && <li key="labels">Creates labels {row.newLabels.join(", ")}</li>,
          row.externalKey && <li key="external">External key {row.externalKey}</li>,
          row.importedAs && <li key="again">Already imported as {row.importedAs}</li>,
        ].filter(Boolean);
        return <tr key={row.row}>
        <td>{row.row}</td>
        <td className="text">{title ? title : "—"}</td>
        <td>{row.outcome === "failed" ? <span className="import-failed"><WarningIcon />{outcomeLabel.failed}</span> : outcomeLabel[row.outcome]}</td>
        <td>{row.status ? statuses.get(row.status) ?? row.status : "—"}</td>
        {/* An empty cell is left out where the rows are drawn as cards. */}
        <td className="text">{notes.length > 0 && <ul className="notes">{notes}</ul>}</td>
      </tr>;
      })}</tbody>
    </table></TableScroll>}
  </div>;
}

/**
 * A saved view's "Export CSV" (ADR 0058): a button that opens the choices and the download, so that the option and what
 * comes of it do not crowd the view's header (P08-004, P06-015, P08-011). Up to 10,000 issues; X-Truncated says when more match.
 */
export function ExportCsv({ view }: { view: SavedView }) {
  const { workspace, role } = useScope();
  const id = useId();
  const button = useRef<HTMLButtonElement>(null);
  const action = useAction();
  const [saved, setSaved] = useState("");
  // Owners and administrators see members' emails, so they may export assignees by email and import the file back (ADR 0105).
  const [emails, setEmails] = useState(false);
  return <>
    <button ref={button} type="button" className="secondary export-csv" popoverTarget={`${id}-pop`}><DownloadIcon /><span>Export CSV</span></button>
    <Popover id={`${id}-pop`} anchor={button} label="Export CSV" className="head-pop export-pop" onClosed={() => { setSaved(""); }}>
      <p>Saves this view’s issues as a CSV file for a spreadsheet, up to 10,000.</p>
      {isWorkspaceAdmin(role) && <label className="check"><input type="checkbox" checked={emails} aria-describedby={`${id}-emails`} onChange={(event) => { setEmails(event.target.checked); }} />
        Assignees as emails</label>}
      {isWorkspaceAdmin(role) && <p id={`${id}-emails`} className="hint">Instead of names, so that the file can be imported again with its assignees.</p>}
      <div className="actions dialog-actions"><button type="button" data-autofocus disabled={action.busy} onClick={() => void action.run(async () => {
        setSaved("");
        const result = await api.GET("/workspaces/{workspace}/views/{view}/export.csv", {
          params: { path: { workspace, view: view.id }, query: emails ? { emails: true } : {} }, parseAs: "blob" });
        const blob = data(result);
        const name = downloadName(result.response.headers.get("Content-Disposition"), "view.csv");
        // Excel reads a file without a byte order mark in the computer's own encoding and garbles names and titles (P08-014).
        const url = URL.createObjectURL(new Blob(["\uFEFF", blob], { type: "text/csv;charset=utf-8" }));
        const link = document.createElement("a");
        link.href = url;
        link.download = name;
        link.click();
        // Revoked later: the download may start after click() returns.
        setTimeout(() => { URL.revokeObjectURL(url); }, 60_000);
        const count = csvRecords(await blob.text(), Infinity).length - 1;
        setSaved(result.response.headers.get("X-Truncated") === "true"
          ? `Downloaded the first ${count.toLocaleString("en-US")} issues. This view has more: filter it to export the rest.` : `Downloaded ${issueCount(count)}.`);
      })}>{action.busy ? "Preparing…" : "Download CSV"}</button></div>
      <p role="status" className="export-done">{saved}</p>
      <Alert>{action.error}</Alert>
    </Popover>
  </>;
}
