import { useQuery } from "@tanstack/react-query";
import { api, data, message } from "../api.ts";
import { Alert } from "../forms.tsx";
import { useKey, useScope } from "../issues.ts";
import { useAdminAction } from "./common.tsx";

const mib = (bytes: number) => `${(bytes / 1048576).toFixed(1)} MiB`;

/** Attachment storage against the organization quota. */
export function Storage() {
  const { org } = useScope();
  const usage = useQuery({
    queryKey: useKey()("admin", "usage"),
    queryFn: async ({ signal }) => data(await api.GET("/orgs/{org}/usage", { params: { path: { org } }, signal })),
  });
  const u = usage.data;
  return <section className="panel" aria-labelledby="storage-title">
    <h2 id="storage-title">Storage</h2>
    {usage.error && <Alert>{message(usage.error)}</Alert>}
    {!u ? !usage.error && <p role="status">Loading usage…</p> : <>
      <label className="field"><span>Attachments: {mib(u.attachmentBytes)} of {mib(u.attachmentQuotaBytes)}</span>
        <meter min={0} max={u.attachmentQuotaBytes} high={u.attachmentQuotaBytes * 0.9} value={u.attachmentBytes} /></label>
      <p className="muted">Each file can be up to {mib(u.attachmentMaxFileBytes)}. Files being deleted count until cleanup finishes.
        The server administrator sets these limits.</p>
    </>}
  </section>;
}

/** Downloads the organization dataset (newline-delimited JSON, ADR 0031). */
export function Export() {
  const { org } = useScope();
  const action = useAdminAction();
  return <section className="panel" aria-labelledby="export-title">
    {action.dialog}
    <h2 id="export-title">Export</h2>
    <p>Download every project, issue, comment, field, workflow, and shared view in this organization as newline-delimited JSON.
      Attachments are listed with their checksums; download their files from each issue. Personal views, open invitations,
      and all credentials are left out.</p>
    <Alert>{action.error}</Alert>
    <button disabled={action.busy} onClick={() => {
      action.run(async () => {
        const blob = data(await api.GET("/orgs/{org}/export", { params: { path: { org } }, parseAs: "blob" }));
        const url = URL.createObjectURL(blob);
        const link = document.createElement("a");
        link.href = url;
        link.download = `schoty-export-${new Date().toISOString().slice(0, 10)}.ndjson`;
        link.click();
        URL.revokeObjectURL(url);
      });
    }}>{action.busy ? "Preparing export…" : "Download export"}</button>
  </section>;
}
