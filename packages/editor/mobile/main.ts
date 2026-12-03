// Entry for the editor bundled into the iOS app (WKWebView). Loaded from the app
// bundle only; talks to native exclusively through the validated bridge.
import { createSchotyEditor, handleBridgeRequest, interceptLinks, type Event } from "../src/index.ts";

interface WebKitWindow {
  webkit?: { messageHandlers?: { schotyEditor?: { postMessage(body: string): void } } };
}

const post = (e: Event) => (window as unknown as WebKitWindow).webkit?.messageHandlers?.schotyEditor?.postMessage(JSON.stringify(e));
const root = document.getElementById("editor") as HTMLElement;
let timer: ReturnType<typeof setTimeout> | undefined;

const editor = createSchotyEditor({
  element: root,
  onChange: (doc) => {
    clearTimeout(timer);
    timer = setTimeout(() => post({ v: 1, type: "change", doc }), 150);
  },
});
interceptLinks(root, post);
// Lets the host show its formatting bar above the keyboard while this editor has focus.
editor.on("focus", () => post({ v: 1, type: "focus", focused: true }));
editor.on("blur", () => post({ v: 1, type: "focus", focused: false }));
new ResizeObserver(() => post({ v: 1, type: "height", px: Math.ceil(document.documentElement.scrollHeight) })).observe(root);

Object.defineProperty(window, "schotyEditor", {
  value: Object.freeze({ receive: (raw: unknown) => handleBridgeRequest(editor, raw) }),
  writable: false,
  configurable: false,
});
post({ v: 1, type: "ready" });
