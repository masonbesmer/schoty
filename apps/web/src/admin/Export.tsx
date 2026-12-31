import type { components } from "@schoty/sdk";
import { useQuery } from "@tanstack/react-query";
import { useState, type CSSProperties } from "react";
import { api, data } from "../api.ts";
import { Alert, Field, fieldError, Form, FormError, useSuggested, val } from "../forms.tsx";
import { useKey, useScope } from "../issues.ts";
import { ConfirmPassword, roleLabel, slugify, useAdminAction } from "./common.tsx";
import { counted, slugPattern, slugRule } from "../naming.ts";
import { href, navigate } from "../route.ts";
import { LoadFailed } from "../LoadFailed.tsx";
import { PageLoading } from "../loading.tsx";
import { useBackups } from "./Backups.tsx";
import { Button } from "../ux/Button.tsx";
import { ProgressBar, Steps } from "../ux/Progress.tsx";
import { fill } from "../ux/remember.ts";
import { importBar, uploadFetch, useImportProgress } from "../importProgress.ts";

/** A link to another Settings tab of this workspace (export and import live on different tabs, A17-2). */
function SettingsLink({ section, children }: { section: string; children: string }) {
  const { workspace } = useScope();
  return <a href={href({ workspace, settings: section })} onClick={(event) => { event.preventDefault(); navigate({ workspace, settings: section }); }}>{children}</a>;
}

/** Bytes in the largest unit that keeps the number at 1 or more, in the powers of 1024 the limits are set in: "4.3 MiB", "2 GiB". */
export function binarySize(bytes: number) {
  const units = ["B", "KiB", "MiB", "GiB", "TiB"];
  let n = bytes, unit = 0;
  // 1023.95 would round to "1024.0" of the smaller unit.
  while (n >= 1023.95 && unit < units.length - 1) { n /= 1024; unit++; }
  return `${(unit === 0 ? String(n) : n.toFixed(1)).replace(/\.0$/u, "")} ${units[unit] ?? "B"}`;
}

/** The used part of a quota in words: "less than 1%" rather than a "0%" that reads as nothing. */
export const share = (part: number, whole: number) => {
  const percent = whole > 0 ? part / whole * 100 : 0;
  return part > 0 && percent < 1 ? "less than 1%" : `${String(Math.round(percent))}%`;
};

/** Settings › Data shows Storage and, once that is known, Export under it, so that nothing moves when the usage arrives (ADR 0185). */
function useUsage() {
  const { workspace } = useScope();
  return useQuery({
    queryKey: useKey()("admin", "usage"),
    queryFn: async ({ signal }) => data(await api.GET("/workspaces/{workspace}/usage", { params: { path: { workspace } }, signal })),
  });
}

/** Attachment storage against the workspace quota. */
export function Storage() {
  const usage = useUsage();
  const u = usage.data;
  return <section className="panel" aria-labelledby="storage-title">
    <h2 id="storage-title">Storage</h2>
    {usage.error && <LoadFailed inline what="Storage usage" error={usage.error} busy={usage.isFetching} onRetry={() => usage.refetch()} />}
    {!u ? !usage.error && <PageLoading shape="text" rows={2}>Loading usage…</PageLoading> : <>
      <label className="field storage-use"><span>Attachments: {binarySize(u.attachmentBytes)} of {binarySize(u.attachmentQuotaBytes)} ({share(u.attachmentBytes, u.attachmentQuotaBytes)})</span>
        <meter min={0} max={u.attachmentQuotaBytes} high={u.attachmentQuotaBytes * 0.9} value={u.attachmentBytes} className={u.attachmentBytes >= u.attachmentQuotaBytes * 0.9 ? "high" : undefined}
          style={{ "--used": u.attachmentBytes > 0 ? `max(4px, ${String(Math.min(1, u.attachmentBytes / u.attachmentQuotaBytes) * 100)}%)` : "0px" } as CSSProperties} /></label>
      <p className="muted">Each file can be up to {binarySize(u.attachmentMaxFileBytes)}. Files being deleted count until cleanup finishes.
        The server administrator sets these limits.</p>
    </>}
  </section>;
}

/**
 * Lets the browser download a file by its address, so that it goes straight to disk with the browser's own progress and
 * under the server's name (P24-004, P24-013). A refusal shows as a failed download, never in place of the page.
 */
function download(address: string) {
  const link = document.createElement("a");
  link.href = address;
  link.download = "";
  document.body.append(link);
  link.click();
  link.remove();
}

/** Downloads the workspace dataset (ADR 0031) or the full archive with files (ADR 0038). */
export function Export() {
  const { workspace, instanceAdmin } = useScope();
  const action = useAdminAction();
  const usage = useUsage();
  const [asked, setAsked] = useState<"archive" | "ndjson">();
  const [started, setStarted] = useState("");
  const start = (format: "archive" | "ndjson") => {
    setAsked(format);
    setStarted("");
    action.run(async () => {
      // The server wants a recent sign-in, and a download cannot ask for the password: ask before it starts.
      const { recentAuthSeconds } = data(await api.GET("/me"));
      if (recentAuthSeconds !== undefined && recentAuthSeconds < 10) throw new ConfirmPassword();
      download(`/api/v4/workspaces/${workspace}/export?format=${format}`);
      setStarted(`Your browser is downloading the ${format === "archive" ? "archive" : "data file"} and shows its progress. A large workspace can take a while; if the download breaks off, start it again.`);
    });
  };
  if (usage.isPending) return null;
  return <section className="panel" aria-labelledby="export-title">
    {action.dialog}
    <h2 id="export-title">Export</h2>
    <p>Download every project, issue, comment, field, workflow, template, recurring rule, and shared view in this workspace.
      The archive adds every attachment file and can be imported into another Schoty server; the data file lists attachments
      with their checksums only. Personal views, notifications, open invitations, and all credentials are left out.</p>
    <p className="muted">To import the archive, an instance administrator of the target server opens Settings › Backups and import there.
      {instanceAdmin && <> <SettingsLink section="backups">Go to the import on this server</SettingsLink></>}</p>
    <Alert>{action.error}</Alert>
    <div className="actions">
      <Button busy={action.busy && asked === "archive"} busyLabel="Starting download…" disabled={action.busy && asked !== "archive"} onClick={() => { start("archive"); }}>Download archive</Button>
      <Button variant="secondary" busy={action.busy && asked === "ndjson"} busyLabel="Starting download…" disabled={action.busy && asked !== "ndjson"} onClick={() => { start("ndjson"); }}>Download data only</Button>
    </div>
    <p role="status" className="muted">{started}</p>
  </section>;
}

type ImportResult = components["schemas"]["WorkspaceImport"];

/** Creates a new workspace from an archive. Instance administrators only (ADR 0038). */
export function Import() {
  const action = useAdminAction();
  const backups = useBackups();
  const [result, setResult] = useState<ImportResult>();
  const [name, setName] = useState("");
  const [step, setStep] = useState(0);
  // The address follows the name until the person edits it, as in Create workspace; a name without Latin letters suggests none (P24-003).
  const slug = useSuggested(slugify(name));
  const progress = useImportProgress();
  const bar = importBar(progress.stage, { reading: "Checking the archive", verb: "Importing", noun: "records", files: "Storing attachment files" });
  if (backups.isPending) return null;
  return <section className="panel" aria-labelledby="import-title">
    {action.dialog}
    <h2 id="import-title">Import a workspace</h2>
    <p className="muted">Upload an archive exported from a Schoty server with the same version. It becomes a new workspace with new identities;
      members are matched to existing accounts by email and get access with the role the archive gives them; others get disabled accounts you can
      invite later. Import only archives you trust: Schoty checks that an archive is complete, not who made or edited it. GitHub links are not imported,
      and recurring issues arrive paused.</p>
    <p className="muted">To get an archive, a workspace owner or admin on the source server opens Settings › Data and chooses Download archive.
      {" "}<SettingsLink section="data">Go to the download for this workspace</SettingsLink></p>
    {/* Three steps on one form (goal-gradient effect): the archive, the new workspace's name, then the import itself. */}
    <Steps label="Importing a workspace" steps={["Choose the file", "Name the workspace", "Import"]} current={result || action.busy ? 2 : step} complete={Boolean(result)} />
    <Form action={action} refuses={{ invalid_archive: ["archive"], archive_too_large: ["archive"] }} submit={(fields, form) => {
      const file = fields.get("archive");
      // A new import replaces the last one's outcome; the form empties after success (A12-3).
      setResult(undefined);
      action.run(async () => {
        if (!(file instanceof File) || file.size === 0) throw fieldError("Choose an archive file.", "archive");
        // The upload's bytes, then the archive's records and files as the server works through them (ADR 0211).
        setResult(data(await progress.run((key, onSent) => api.POST("/workspaces/import", {
          params: { query: { slug: val(fields, "slug"), name: name.trim() }, header: { "Progress-Key": key } },
          body: file as unknown as string,
          bodySerializer: (body: unknown) => body as Blob,
          headers: { "Content-Type": "application/zip" },
          fetch: uploadFetch(onSent),
        }), async (key, signal) => (await api.GET("/workspaces/import/progress/{key}", { params: { path: { key } }, signal })).data)));
        form.reset();
        setName("");
        slug.onChange({ target: { value: "" } });
      });
    }}>
      <div onFocus={() => { setStep(0); }}><label className="field"><span>Archive</span><input name="archive" type="file" accept=".zip,application/zip" required /></label></div>
      <div onFocus={() => { setStep(1); }}>
        <Field label="New workspace name" name="name" {...fill.thingName()} maxLength={200} value={name} onChange={(event) => { setName(event.target.value); }} />
        {/* Typed as words, it becomes an address when the field is left (Postel's law): "Acme Team" → "acme-team". */}
        <Field label="Address (slug)" name="slug" {...fill.thingName()} aria-describedby="import-slug-rule" placeholder="e.g. acme" pattern={slugPattern} maxLength={63} {...slug}
          onBlur={(event) => { const tidy = slugify(event.target.value); if (tidy && tidy !== event.target.value) slug.onChange({ target: { value: tidy } }); }} />
        <p id="import-slug-rule" className="hint">Use {slugRule}.</p>
      </div>
      <FormError />
      <Button type="submit" variant="secondary" busy={action.busy} busyLabel="Importing…">Import</Button>
    </Form>
    {/* How far it has come, measured where it can be (Doherty threshold, goal-gradient effect): the upload, then the records and
        files; words while the server reads the archive. A large archive takes minutes, so the page says to stay. */}
    {action.busy && <ProgressBar label="Importing the archive" value={bar.value}>{bar.text}{bar.text.endsWith("…") ? " " : ". "}Keep this page open until it ends.</ProgressBar>}
    <Alert>{action.error}</Alert>
    {result && <Imported result={result} />}
  </section>;
}

/** What the import did, and what it left out (P24-005). */
function Imported({ result }: { result: ImportResult }) {
  const accounts = result.matchedAccounts ?? [];
  const skipped = result.skippedRows ?? {};
  const left = [
    [skipped.workspace_memberships, "membership", "memberships"], [skipped.project_grants, "project role", "project roles"],
    [skipped.issue_assignees, "issue assignment", "issue assignments"], [skipped.issue_field_user_values, "person field value", "person field values"],
  ].flatMap(([count, one, many]) => typeof count === "number" && count > 0 ? [counted(count, String(one), String(many))] : []);
  // The import's last screen says what came of it, with its numbers and the way to the new workspace (peak-end rule).
  return <div role="status" className="notice success import-result">
    <p>Imported <a href={`/?workspace=${result.workspace.id}`}>{result.workspace.name}</a>: {Object.values(result.rows).reduce((a, b) => a + b, 0).toLocaleString("en-US")} records.</p>
    {accounts.length > 0 && <>
      <p>{counted(accounts.length, "person", "people")} with an account here {accounts.length === 1 ? "is" : "are"} now {accounts.length === 1 ? "a member" : "members"}:</p>
      <ul>{accounts.map((a) => <li key={a.email}>{a.displayName} ({a.email}){a.role && <>: {roleLabel[a.role]}</>}{!a.active && ", but the account is disabled"}</li>)}</ul>
    </>}
    {result.createdAccounts.length > 0 && <>
      <p>Disabled accounts were created for these people. Invite or reset them to give access:</p>
      <ul>{result.createdAccounts.map((a) => <li key={a.email}>{a.displayName} ({a.email})</li>)}</ul>
    </>}
    {left.length > 0 && <p>Left out because they belong to service identities, which stay on the source server: {left.join(", ")}.</p>}
  </div>;
}
