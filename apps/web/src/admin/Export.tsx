import type { components } from "@schoty/sdk";
import { useQuery } from "@tanstack/react-query";
import { useState, type CSSProperties } from "react";
import { api, data, message } from "../api.ts";
import { Alert, Field, useSuggested, val } from "../forms.tsx";
import { useKey, useScope } from "../issues.ts";
import { ConfirmPassword, roleLabel, slugify, useAdminAction } from "./common.tsx";
import { slugPattern, slugRule } from "../naming.ts";
import { href, navigate } from "../route.ts";
import { Loading } from "../loading.tsx";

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

/** Attachment storage against the workspace quota. */
export function Storage() {
  const { workspace } = useScope();
  const usage = useQuery({
    queryKey: useKey()("admin", "usage"),
    queryFn: async ({ signal }) => data(await api.GET("/workspaces/{workspace}/usage", { params: { path: { workspace } }, signal })),
  });
  const u = usage.data;
  return <section className="panel" aria-labelledby="storage-title">
    <h2 id="storage-title">Storage</h2>
    {usage.error && <Alert>{message(usage.error)}</Alert>}
    {!u ? !usage.error && <Loading>Loading usage…</Loading> : <>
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
  const [asked, setAsked] = useState<"archive" | "ndjson">();
  const [started, setStarted] = useState("");
  const start = (format: "archive" | "ndjson") => {
    setAsked(format);
    setStarted("");
    action.run(async () => {
      // The server wants a recent sign-in, and a download cannot ask for the password: ask before it starts.
      const { recentAuthSeconds } = data(await api.GET("/me"));
      if (recentAuthSeconds !== undefined && recentAuthSeconds < 10) throw new ConfirmPassword();
      download(`/api/v2/workspaces/${workspace}/export?format=${format}`);
      setStarted(`Your browser is downloading the ${format === "archive" ? "archive" : "data file"} and shows its progress. A large workspace can take a while; if the download breaks off, start it again.`);
    });
  };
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
      <button disabled={action.busy} onClick={() => { start("archive"); }}>{action.busy && asked === "archive" ? "Starting download…" : "Download archive"}</button>
      <button className="secondary" disabled={action.busy} onClick={() => { start("ndjson"); }}>{action.busy && asked === "ndjson" ? "Starting download…" : "Download data only"}</button>
    </div>
    <p role="status" className="muted">{started}</p>
  </section>;
}

type ImportResult = components["schemas"]["WorkspaceImport"];

/** Creates a new workspace from an archive. Instance administrators only (ADR 0038). */
export function Import() {
  const action = useAdminAction();
  const [result, setResult] = useState<ImportResult>();
  const [name, setName] = useState("");
  // The address follows the name until the person edits it, as in Create workspace; a name without Latin letters suggests none (P24-003).
  const slug = useSuggested(slugify(name));
  return <section className="panel" aria-labelledby="import-title">
    {action.dialog}
    <h2 id="import-title">Import a workspace</h2>
    <p>Upload an archive exported from a Schoty server with the same version. It becomes a new workspace with new identities;
      members are matched to existing accounts by email and get access with the role the archive gives them; others get disabled accounts you can
      invite later. Import only archives you trust: Schoty checks that an archive is complete, not who made or edited it. GitHub links are not imported,
      and recurring issues arrive paused.</p>
    <p className="muted">To get an archive, a workspace owner or admin on the source server opens Settings › Data and chooses Download archive.
      {" "}<SettingsLink section="data">Go to the download for this workspace</SettingsLink></p>
    <form onSubmit={(event) => {
      event.preventDefault();
      const form = event.currentTarget;
      const fields = new FormData(form);
      const file = fields.get("archive");
      // A new import replaces the last one's outcome; the form empties after success (A12-3).
      setResult(undefined);
      action.run(async () => {
        if (!(file instanceof File) || file.size === 0) throw new Error("Choose an archive file.");
        setResult(data(await api.POST("/workspaces/import", {
          params: { query: { slug: val(fields, "slug"), name: name.trim() } },
          body: file as unknown as string,
          bodySerializer: (body: unknown) => body as Blob,
          headers: { "Content-Type": "application/zip" },
        })));
        form.reset();
        setName("");
        slug.onChange({ target: { value: "" } });
      });
    }}>
      <fieldset disabled={action.busy}>
        <label className="field"><span>Archive</span><input name="archive" type="file" accept=".zip,application/zip" required /></label>
        <Field label="New workspace name" name="name" maxLength={200} value={name} onChange={(event) => { setName(event.target.value); }} />
        <Field label="Address (slug)" name="slug" aria-describedby="import-slug-rule" placeholder="e.g. acme" pattern={slugPattern} title={`Use ${slugRule}.`} maxLength={63} {...slug} />
        <p id="import-slug-rule" className="muted">Use {slugRule}.</p>
        <button type="submit">{action.busy ? "Importing…" : "Import"}</button>
      </fieldset>
    </form>
    <Alert>{action.error}</Alert>
    {result && <Imported result={result} />}
  </section>;
}

const people = (count: number) => count === 1 ? "1 person" : `${String(count)} people`;

/** What the import did, and what it left out (P24-005). */
function Imported({ result }: { result: ImportResult }) {
  const accounts = result.matchedAccounts ?? [];
  const skipped = result.skippedRows ?? {};
  const left = [
    [skipped.workspace_memberships, "membership", "memberships"], [skipped.project_grants, "project role", "project roles"],
    [skipped.issue_assignees, "issue assignment", "issue assignments"], [skipped.issue_field_user_values, "person field value", "person field values"],
  ].flatMap(([count, one, many]) => typeof count === "number" && count > 0 ? [`${String(count)} ${String(count === 1 ? one : many)}`] : []);
  return <div role="status" className="notice import-result">
    <p>Imported <a href={`/?workspace=${result.workspace.id}`}>{result.workspace.name}</a>: {Object.values(result.rows).reduce((a, b) => a + b, 0).toLocaleString("en-US")} records.</p>
    {accounts.length > 0 && <>
      <p>{people(accounts.length)} with an account here {accounts.length === 1 ? "is" : "are"} now {accounts.length === 1 ? "a member" : "members"}:</p>
      <ul>{accounts.map((a) => <li key={a.email}>{a.displayName} ({a.email}){a.role && <>: {roleLabel[a.role]}</>}{!a.active && ", but the account is disabled"}</li>)}</ul>
    </>}
    {result.createdAccounts.length > 0 && <>
      <p>Disabled accounts were created for these people. Invite or reset them to give access:</p>
      <ul>{result.createdAccounts.map((a) => <li key={a.email}>{a.displayName} ({a.email})</li>)}</ul>
    </>}
    {left.length > 0 && <p>Left out because they belong to service identities, which stay on the source server: {left.join(", ")}.</p>}
  </div>;
}
