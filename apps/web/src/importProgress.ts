import type { components } from "@schoty/sdk";
import { useRef, useState } from "react";
import { requestKey } from "./api.ts";

/**
 * Determinate progress for imports (ADR 0211; Laws of UX: Doherty threshold, goal-gradient effect). An import is one request:
 * its upload reports the bytes sent (`uploadFetch`), and once the server has the file it reports how far it has come under the
 * request's Progress-Key, which `useImportProgress` reads every 400 ms until the answer comes. The request keeps going through
 * the API client, so its credentials, the session-ended check and its errors are those of every other request.
 */

export type ImportReport = components["schemas"]["ImportProgress"];
/** Bytes of the request body sent so far. */
export type Sent = { loaded: number; total: number };
/** What is known of a running import: the upload, then the server's report. */
export type ImportStage = { sent?: Sent | undefined; report?: ImportReport | undefined };

/** Statuses whose response has no body: a `Response` refuses one for them. */
export const bodiless = (status: number) => status === 101 || status === 204 || status === 205 || status === 304;

/** The headers of `XMLHttpRequest.getAllResponseHeaders()`, one "name: value" a line. */
export function parseHeaders(raw: string): Headers {
  const headers = new Headers();
  for (const line of raw.trim().split(/[\r\n]+/u)) {
    const at = line.indexOf(":");
    if (at > 0) headers.append(line.slice(0, at).trim(), line.slice(at + 1).trim());
  }
  return headers;
}

/**
 * A `fetch` for one API request (`api.POST(…, { fetch: uploadFetch(onSent) })`) that sends it through XMLHttpRequest, the one
 * browser API that reports how much of a body has gone. The request is the client's own (its URL, method, headers and body),
 * so nothing about it changes but that `onSent` hears the upload. A network failure rejects as fetch does.
 */
export function uploadFetch(onSent: (sent: Sent) => void) {
  return async (request: Request): Promise<Response> => {
    const body = request.body ? await request.blob() : null;
    return new Promise<Response>((resolve, reject) => {
      const xhr = new XMLHttpRequest();
      xhr.open(request.method, request.url);
      xhr.withCredentials = request.credentials === "include";
      request.headers.forEach((value, name) => { xhr.setRequestHeader(name, value); });
      xhr.responseType = "blob";
      const size = body?.size ?? 0;
      onSent({ loaded: 0, total: size });
      xhr.upload.onprogress = (event) => { onSent({ loaded: event.loaded, total: event.lengthComputable ? event.total : size }); };
      xhr.upload.onload = () => { onSent({ loaded: size, total: size }); };
      xhr.onload = () => {
        const headers = parseHeaders(xhr.getAllResponseHeaders());
        resolve(new Response(bodiless(xhr.status) ? null : xhr.response as Blob, { status: xhr.status, statusText: xhr.statusText, headers }));
      };
      xhr.onerror = () => { reject(new TypeError("Failed to fetch")); };
      xhr.ontimeout = () => { reject(new TypeError("Failed to fetch")); };
      xhr.onabort = () => { reject(new DOMException("The request was aborted.", "AbortError")); };
      request.signal.addEventListener("abort", () => { xhr.abort(); }, { once: true });
      xhr.send(body);
    });
  };
}

/** Bytes as people read them: "830 KB", "4.2 MB". */
export function byteSize(bytes: number): string {
  if (bytes < 1000) return `${String(bytes)} bytes`;
  const units = ["KB", "MB", "GB"];
  let n = bytes / 1000, unit = 0;
  while (n >= 999.95 && unit < units.length - 1) { n /= 1000; unit++; }
  return `${n.toFixed(n < 10 ? 1 : 0).replace(/\.0$/u, "")} ${units[unit] ?? "GB"}`;
}

/** The words for one kind of import: what it reads first, and what it counts. */
export type ImportWords = { reading: string; verb: string; noun: string; files?: string | undefined };

/**
 * The bar of a running import: `value` from 0 to 1 when the size is known (the upload's bytes, then the server's count),
 * undefined while it is not (the server is reading the file), and the words beside it: "Uploading 1.2 MB of 4.2 MB",
 * "Importing 120 of 480 issues".
 */
export function importBar(stage: ImportStage | undefined, words: ImportWords): { value: number | undefined; text: string } {
  const report = stage?.report;
  if (report && report.total > 0) {
    const done = Math.min(report.done, report.total);
    const counted = `${done.toLocaleString("en-US")} of ${report.total.toLocaleString("en-US")}`;
    if (report.phase === "finishing" || report.state === "succeeded") return { value: 1, text: "Finishing…" };
    return { value: done / report.total, text: report.phase === "files" ? `${words.files ?? "Storing files"}: ${counted} done` : `${words.verb} ${counted} ${words.noun}` };
  }
  const sent = stage?.sent;
  if (sent && sent.total > 0 && sent.loaded < sent.total) {
    return { value: sent.loaded / sent.total, text: `Uploading ${byteSize(sent.loaded)} of ${byteSize(sent.total)}` };
  }
  return { value: undefined, text: sent && sent.total > 0 ? words.reading : "Starting…" };
}

/** The later of two reports of one import: counts never go back, whatever order the answers land in. */
export function laterReport(old: ImportReport | undefined, next: ImportReport): ImportReport {
  return old && (old.done > next.done || old.total > next.total) ? { ...next, done: Math.max(old.done, next.done), total: Math.max(old.total, next.total) } : next;
}

/** How often a running import's progress is read: within the Doherty threshold. */
const every = 400;

/**
 * Runs an import with progress: `send` gets a fresh Progress-Key and the upload's listener, `read` asks for the report under
 * that key (undefined while there is none). The stage is there while the import runs and gone when its answer has come.
 */
export function useImportProgress() {
  const [stage, setStage] = useState<ImportStage>();
  const running = useRef<AbortController>(undefined);
  async function run<T>(send: (key: string, onSent: (sent: Sent) => void) => Promise<T>, read: (key: string, signal: AbortSignal) => Promise<ImportReport | undefined>): Promise<T> {
    running.current?.abort();
    const stop = new AbortController();
    running.current = stop;
    const key = requestKey();
    // Changed by the upload's listener and the end of the request while the loop below waits.
    const live = { uploaded: false };
    const stopped = () => stop.signal.aborted;
    setStage({});
    // Asked only once the file is up: until then the server has nothing to report, and the upload says how far it is.
    const poll = async () => {
      while (!stopped()) {
        await new Promise((resolve) => setTimeout(resolve, every));
        if (stopped() || !live.uploaded) continue;
        const report = await read(key, stop.signal).catch(() => undefined);
        if (report && !stopped()) setStage((now) => now && { ...now, report: laterReport(now.report, report) });
      }
    };
    void poll();
    try {
      return await send(key, (sent) => {
        if (sent.total > 0 && sent.loaded >= sent.total) live.uploaded = true;
        if (!stopped()) setStage((now) => now && { ...now, sent });
      });
    } finally {
      stop.abort();
      if (running.current === stop) { running.current = undefined; setStage(undefined); }
    }
  }
  return { stage, run };
}
