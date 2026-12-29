import { afterEach, describe, expect, it, vi } from "vitest";
import { bodiless, byteSize, importBar, laterReport, parseHeaders, uploadFetch, type ImportReport } from "./importProgress.ts";

const words = { reading: "Reading the file…", verb: "Importing", noun: "issues" };
const report = (done: number, total: number, phase: ImportReport["phase"] = "rows", state: ImportReport["state"] = "running"): ImportReport =>
  ({ kind: "csv_import", phase, done, total, state, updatedAt: "2026-12-29T10:00:00Z" });

describe("importBar (Doherty threshold, goal-gradient effect)", () => {
  it("starts without a size, then counts the upload's bytes", () => {
    expect(importBar(undefined, words)).toEqual({ value: undefined, text: "Starting…" });
    expect(importBar({ sent: { loaded: 1_200_000, total: 4_000_000 } }, words)).toEqual({ value: 0.3, text: "Uploading 1.2 MB of 4 MB" });
  });
  it("waits in words while the server reads the file, then counts its rows", () => {
    expect(importBar({ sent: { loaded: 10, total: 10 } }, words)).toEqual({ value: undefined, text: "Reading the file…" });
    expect(importBar({ sent: { loaded: 10, total: 10 }, report: report(0, 0, "reading") }, words).value).toBeUndefined();
    expect(importBar({ sent: { loaded: 10, total: 10 }, report: report(120, 480) }, words)).toEqual({ value: 0.25, text: "Importing 120 of 480 issues" });
    expect(importBar({ report: report(1200, 5000, "files") }, { ...words, files: "Copying files" }).text).toBe("Copying files: 1,200 of 5,000 done");
    expect(importBar({ report: report(480, 480, "finishing") }, words)).toEqual({ value: 1, text: "Finishing…" });
  });
});

describe("laterReport", () => {
  it("never lets a count go back when answers land out of order", () => {
    expect(laterReport(undefined, report(3, 10))).toEqual(report(3, 10));
    expect(laterReport(report(5, 10), report(3, 10)).done).toBe(5);
    expect(laterReport(report(5, 10), report(7, 10)).done).toBe(7);
  });
});

describe("response parts", () => {
  it("reads XMLHttpRequest's header lines and knows the statuses without a body", () => {
    const headers = parseHeaders("content-type: application/json\r\nretry-after: 60\r\nx-odd:  a: b \r\n");
    expect(headers.get("Content-Type")).toBe("application/json");
    expect(headers.get("Retry-After")).toBe("60");
    expect(headers.get("x-odd")).toBe("a: b");
    expect([200, 204, 304, 422].map(bodiless)).toEqual([false, true, true, false]);
    expect([512, 830_000, 4_200_000, 2_000_000_000].map(byteSize)).toEqual(["512 bytes", "830 KB", "4.2 MB", "2 GB"]);
  });
});

/** A stand-in for the browser's XMLHttpRequest: it records the request and answers when told to. */
class FakeXHR {
  static last: FakeXHR | undefined;
  method = ""; url = ""; headers: Record<string, string> = {}; sent: unknown; withCredentials = false; responseType = "";
  status = 0; statusText = ""; response: unknown = null;
  upload: { onprogress?: (event: { loaded: number; total: number; lengthComputable: boolean }) => void; onload?: () => void } = {};
  onload?: () => void; onerror?: () => void; onabort?: () => void; ontimeout?: () => void;
  constructor() { FakeXHR.last = this; }
  open(method: string, url: string) { this.method = method; this.url = url; }
  setRequestHeader(name: string, value: string) { this.headers[name] = value; }
  send(body: unknown) { this.sent = body; }
  abort() { this.onabort?.(); }
  getAllResponseHeaders() { return "content-type: application/json\r\n"; }
}

describe("uploadFetch", () => {
  afterEach(() => { vi.unstubAllGlobals(); FakeXHR.last = undefined; });
  it("sends the client's request as it is, reports the bytes sent and answers with the server's response", async () => {
    vi.stubGlobal("XMLHttpRequest", FakeXHR);
    const sent: number[] = [];
    const request = new Request("https://schoty.test/api/v4/workspaces/import?slug=a&name=A", { method: "POST", body: new Blob(["0123456789"]),
      headers: { "Content-Type": "application/zip", "Progress-Key": "k1" } });
    const answer = uploadFetch((progress) => { sent.push(progress.loaded); })(request);
    await vi.waitFor(() => { expect(FakeXHR.last?.sent).toBeDefined(); });
    const xhr = FakeXHR.last;
    if (!xhr) throw new Error("no request");
    expect([xhr.method, xhr.url, xhr.headers["content-type"], xhr.headers["progress-key"]]).toEqual(["POST", request.url, "application/zip", "k1"]);
    xhr.upload.onprogress?.({ loaded: 4, total: 10, lengthComputable: true });
    xhr.upload.onload?.();
    xhr.status = 201; xhr.statusText = "Created"; xhr.response = new Blob(['{"ok":true}']);
    xhr.onload?.();
    const response = await answer;
    expect(sent).toEqual([0, 4, 10]);
    expect(response.status).toBe(201);
    expect(response.headers.get("content-type")).toBe("application/json");
    expect(await response.json()).toEqual({ ok: true });
  });
  it("fails as fetch does when the network does", async () => {
    vi.stubGlobal("XMLHttpRequest", FakeXHR);
    const answer = uploadFetch(() => undefined)(new Request("https://schoty.test/x", { method: "POST", body: "a" }));
    await vi.waitFor(() => { expect(FakeXHR.last?.sent).toBeDefined(); });
    FakeXHR.last?.onerror?.();
    await expect(answer).rejects.toBeInstanceOf(TypeError);
  });
});
