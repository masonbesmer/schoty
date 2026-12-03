import type { RichTextDoc } from "./document.ts";

/**
 * Versioned native <-> editor bridge (protocol 1). Native calls
 * `window.schotyEditor.receive(json)` with a request string and gets a response string;
 * the editor reports events through `webkit.messageHandlers.schotyEditor.postMessage(json)`.
 * Messages are JSON strings, never evaluated code. No credentials cross the bridge.
 */
export const BRIDGE_VERSION = 1;
export const MAX_MESSAGE_BYTES = 1_100_000;

export const FORMATS = ["bold", "italic", "strike", "code", "bulletList", "orderedList", "taskList", "blockquote", "codeBlock", "heading1", "heading2", "heading3"] as const;
export type Format = (typeof FORMATS)[number];

export type Request =
  | { v: 1; id: string; cmd: "setDocument"; doc: RichTextDoc }
  | { v: 1; id: string; cmd: "getDocument" }
  | { v: 1; id: string; cmd: "focus" }
  | { v: 1; id: string; cmd: "setEditable"; editable: boolean }
  | { v: 1; id: string; cmd: "format"; format: Format }
  | { v: 1; id: string; cmd: "insertMention"; userId: string; label: string }
  | { v: 1; id: string; cmd: "insertIssueRef"; issueId: string; key: string }
  | { v: 1; id: string; cmd: "insertImage"; attachmentId: string; alt: string };

export type Response = { v: 1; id: string; ok: true; doc?: RichTextDoc } | { v: 1; id: string | null; ok: false; error: string };

export type Event =
  | { v: 1; type: "ready" }
  | { v: 1; type: "change"; doc: RichTextDoc }
  | { v: 1; type: "height"; px: number }
  | { v: 1; type: "openLink"; href: string }
  | { v: 1; type: "focus"; focused: boolean };

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const ISSUE_KEY = /^[A-Z][A-Z0-9]{1,9}-[1-9][0-9]{0,15}$/;
const REQUEST_ID = /^[A-Za-z0-9_-]{1,64}$/;

export class BridgeError extends Error {}

const isObject = (x: unknown): x is Record<string, unknown> => typeof x === "object" && x !== null && !Array.isArray(x);
const str = (x: unknown, max: number): x is string => typeof x === "string" && x.length > 0 && x.length <= max;

/** Parses and validates a native request. Throws BridgeError for anything not exactly allowed. */
export function parseRequest(raw: unknown): Request {
  if (typeof raw !== "string") throw new BridgeError("request must be a JSON string");
  if (raw.length > MAX_MESSAGE_BYTES) throw new BridgeError("request too large");
  let m: unknown;
  try {
    m = JSON.parse(raw);
  } catch {
    throw new BridgeError("malformed JSON");
  }
  if (!isObject(m) || m["v"] !== BRIDGE_VERSION) throw new BridgeError("unsupported protocol version");
  const id = m["id"];
  if (typeof id !== "string" || !REQUEST_ID.test(id)) throw new BridgeError("invalid request id");
  switch (m["cmd"]) {
    case "setDocument":
      if (!isObject(m["doc"]) || m["doc"]["type"] !== "doc" || !Array.isArray(m["doc"]["content"]) || typeof m["doc"]["schemaVersion"] !== "number")
        throw new BridgeError("invalid document");
      return { v: 1, id, cmd: "setDocument", doc: m["doc"] as unknown as RichTextDoc };
    case "getDocument":
    case "focus":
      return { v: 1, id, cmd: m["cmd"] };
    case "setEditable":
      if (typeof m["editable"] !== "boolean") throw new BridgeError("invalid editable");
      return { v: 1, id, cmd: "setEditable", editable: m["editable"] };
    case "format":
      if (!FORMATS.includes(m["format"] as Format)) throw new BridgeError("unknown format");
      return { v: 1, id, cmd: "format", format: m["format"] as Format };
    case "insertMention":
      if (!str(m["userId"], 36) || !UUID.test(m["userId"]) || !str(m["label"], 200)) throw new BridgeError("invalid mention");
      return { v: 1, id, cmd: "insertMention", userId: m["userId"], label: m["label"] };
    case "insertIssueRef":
      if (!str(m["issueId"], 36) || !UUID.test(m["issueId"]) || !str(m["key"], 30) || !ISSUE_KEY.test(m["key"])) throw new BridgeError("invalid issue reference");
      return { v: 1, id, cmd: "insertIssueRef", issueId: m["issueId"], key: m["key"] };
    case "insertImage":
      if (!str(m["attachmentId"], 36) || !UUID.test(m["attachmentId"]) || typeof m["alt"] !== "string" || m["alt"].length > 255)
        throw new BridgeError("invalid image");
      return { v: 1, id, cmd: "insertImage", attachmentId: m["attachmentId"], alt: m["alt"] };
    default:
      throw new BridgeError("unknown command");
  }
}
