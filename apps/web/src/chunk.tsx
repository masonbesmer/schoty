import { lazy, useState, type ComponentType } from "react";

/**
 * A lazily loaded part of the app (the editor) that may fail to load: after an upgrade the tab still asks for the old
 * chunk, which is gone (404) or answered with a page instead of a script (wrong MIME type). Either way the import
 * rejects; instead of an error that blanks the page, the part shows that Schoty was updated, with a reload (A14-2).
 */
export function lazyChunk<P extends object>(load: () => Promise<{ default: ComponentType<P> }>) {
  let loaded: ComponentType<P> | undefined;
  let request: Promise<{ default: ComponentType<P> }> | undefined;
  const fetch = () => request ??= load().catch(() => ({ default: ChunkFailed as ComponentType<P> })).then((module) => { loaded = module.default; return module; });
  const Lazy = lazy(fetch);
  // Once loaded (preload), the part draws at once instead of a loading line for a frame. Chosen per mount, so a part that
  // mounted while loading is not drawn anew (and its state lost) when the chunk lands.
  function Chunk(props: P) {
    const [Part] = useState<ComponentType<P>>(() => loaded ?? Lazy);
    return <Part {...props} />;
  }
  return Object.assign(Chunk, { preload: async () => { await fetch(); }, isHere: () => loaded !== undefined });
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
