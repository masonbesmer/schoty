import type { components } from "@schoty/sdk";
import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { api, data, message, problemCode } from "../api.ts";
import { Alert, val } from "../forms.tsx";
import { useKey, useScope } from "../issues.ts";
import { slugify, useAdminAction } from "./common.tsx";
import { today } from "../time.ts";
import { href, navigate } from "../route.ts";
import { Loading } from "../loading.tsx";

/** A link to another Settings tab of this workspace (export and import live on different tabs, A17-2). */
function SettingsLink({ section, children }: { section: string; children: string }) {
  const { workspace } = useScope();
  return <a href={href({ workspace, settings: section })} onClick={(event) => { event.preventDefault(); navigate({ workspace, settings: section }); }}>{children}</a>;
}

const mib = (bytes: number) => `${(bytes / 1048576).toFixed(1)} MiB`;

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
      <label className="field"><span>Attachments: {mib(u.attachmentBytes)} of {mib(u.attachmentQuotaBytes)}</span>
        <meter min={0} max={u.attachmentQuotaBytes} high={u.attachmentQuotaBytes * 0.9} value={u.attachmentBytes} /></label>
      <p className="muted">Each file can be up to {mib(u.attachmentMaxFileBytes)}. Files being deleted count until cleanup finishes.
        The server administrator sets these limits.</p>
    </>}
  </section>;
}

function save(blob: Blob, name: string) {
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = name;
  link.click();
  URL.revokeObjectURL(url);
}

/** Downloads the workspace dataset (ADR 0031) or the full archive with files (ADR 0038). */
export function Export() {
  const { workspace, instanceAdmin } = useScope();
  const action = useAdminAction();
  const day = () => today();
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
      <button disabled={action.busy} onClick={() => {
        action.run(async () => {
          save(data(await api.GET("/workspaces/{workspace}/export", { params: { path: { workspace }, query: { format: "archive" } }, parseAs: "blob" })), `schoty-export-${day()}.zip`);
        });
      }}>{action.busy ? "Preparing export…" : "Download archive"}</button>
      <button className="secondary" disabled={action.busy} onClick={() => {
        action.run(async () => {
          save(data(await api.GET("/workspaces/{workspace}/export", { params: { path: { workspace } }, parseAs: "blob" })), `schoty-export-${day()}.ndjson`);
        });
      }}>Download data only</button>
    </div>
  </section>;
}

type ImportResult = components["schemas"]["WorkspaceImport"];

/** Creates a new workspace from an archive. Instance administrators only (ADR 0038). */
export function Import() {
  const action = useAdminAction();
  const [result, setResult] = useState<ImportResult>();
  return <section className="panel" aria-labelledby="import-title">
    {action.dialog}
    <h2 id="import-title">Import a workspace</h2>
    <p>Upload an archive exported from a Schoty server with the same version. It becomes a new workspace with new identities;
      members are matched to existing accounts by email, and others get disabled accounts you can invite later. GitHub links are not imported,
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
        const name = val(fields, "name").trim();
        try {
          setResult(data(await api.POST("/workspaces/import", {
            params: { query: { slug: slugify(name), name } },
            body: file as unknown as string,
            bodySerializer: (body: unknown) => body as Blob,
            headers: { "Content-Type": "application/zip" },
          })));
        } catch (error) {
          // The slug comes from the name; say it in the form's words.
          if (problemCode(error) === "slug_taken") throw new Error(`A workspace with a name like “${name}” already exists. Choose another name.`, { cause: error });
          throw error;
        }
        form.reset();
      });
    }}>
      <fieldset disabled={action.busy}>
        <label className="field"><span>Archive</span><input name="archive" type="file" accept=".zip,application/zip" required /></label>
        <label className="field"><span>New workspace name</span><input name="name" required maxLength={200} /></label>
        <button type="submit">{action.busy ? "Importing…" : "Import"}</button>
      </fieldset>
    </form>
    <Alert>{action.error}</Alert>
    {result && <div role="status" className="notice">
      <p>Imported <a href={`/?workspace=${result.workspace.id}`}>{result.workspace.name}</a>: {Object.values(result.rows).reduce((a, b) => a + b, 0)} records,
        {" "}{result.matchedMembers} {result.matchedMembers === 1 ? "member" : "members"} matched to existing accounts.</p>
      {result.createdAccounts.length > 0 && <>
        <p>Disabled accounts were created for these people. Invite or reset them to give access:</p>
        <ul>{result.createdAccounts.map((a) => <li key={a.email}>{a.displayName} ({a.email})</li>)}</ul>
      </>}
    </div>}
  </section>;
}
