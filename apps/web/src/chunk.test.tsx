// @vitest-environment jsdom
import { act, Suspense, type ComponentType } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { lazyChunk } from "./chunk.tsx";

let root: Root;
let box: HTMLElement;
beforeEach(() => { vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true); box = document.createElement("div"); root = createRoot(box); });
afterEach(() => { act(() => { root.unmount(); }); vi.unstubAllGlobals(); });

it("does not keep a failure: a part whose code could not be loaded ahead loads when it is opened, and one that failed when opened again (Y3-C4)", async () => {
  let online = false, asked = 0;
  const Part = lazyChunk(() => { asked++; return online ? Promise.resolve({ default: () => <>the page</> }) : Promise.reject<{ default: ComponentType<object> }>(new Error("offline")); });
  const open = async (on: boolean) => { await act(async () => { root.render(on ? <Suspense fallback="…"><Part /></Suspense> : null); await Promise.resolve(); }); return box.textContent; };
  expect(await Part.preload()).toBe(false);
  expect(Part.isHere()).toBe(false);
  expect(await open(true)).toContain("could not load");
  // It asked once for itself, and not again and again.
  expect(asked).toBe(2);
  await open(false);
  online = true;
  expect(await open(true)).toBe("the page");
  expect(Part.isHere()).toBe(true);
});
