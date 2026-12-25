import { lazy, useEffect, useState, type ComponentType } from "react";

/**
 * A lazily loaded part of the app (the editor) that may fail to load: after an upgrade the tab still asks for the old
 * chunk, which is gone (404) or answered with a page instead of a script (wrong MIME type). Either way the import
 * rejects; instead of an error that blanks the page, the part shows that Schoty was updated, with a reload (A14-2).
 */
export function lazyChunk<P extends object>(load: () => Promise<{ default: ComponentType<P> }>) {
  let loaded: ComponentType<P> | undefined;
  let request: Promise<{ default: ComponentType<P> }> | undefined;
  const fetch = () => request ??= load().then((module) => { loaded = module.default; return module; }, (reason: unknown) => { request = undefined; throw reason; });
  // A failure is said by the part that needed the code, and forgotten with it: opened again, it asks again (Y3-C4).
  const Failed = () => {
    useEffect(() => () => { Lazy = make(); }, []);
    return <ChunkFailed />;
  };
  const make = () => lazy(() => fetch().catch(() => ({ default: Failed as ComponentType<P> })));
  let Lazy = make();
  // Once loaded (preload), the part draws at once instead of a loading line for a frame. Chosen per mount, so a part that
  // mounted while loading is not drawn anew (and its state lost) when the chunk lands.
  function Chunk(props: P) {
    const [Part] = useState<ComponentType<P>>(() => loaded ?? Lazy);
    return <Part {...props} />;
  }
  /** Fetches the code ahead; says whether it is here. A failure is nobody's to hear of yet and is not kept. */
  const preload = () => fetch().then(() => true, () => false);
  return Object.assign(Chunk, { preload, isHere: () => loaded !== undefined });
}

/** The rich-text editor (descriptions, comments, templates): one chunk, warmed once the workspace has loaded (Shell.tsx). */
export const LazyEditor = lazyChunk(() => import("./Editor.tsx"));

function ChunkFailed() {
  return <div className="notice error" role="alert">
    <p>Schoty was updated, or this part of it could not load. Reload the page to continue.</p>
    <div className="actions"><button type="button" onClick={() => { location.reload(); }}>Reload</button></div>
  </div>;
}

/** A named component of a lazily loaded module, loaded and failing as lazyChunk's (ADR 0164). */
export function lazyComponent<P extends object>(load: () => Promise<ComponentType<P>>) {
  return lazyChunk<P>(() => load().then((component) => ({ default: component })));
}
