import { lazy, type ComponentType } from "react";

/**
 * A lazily loaded part of the app (the editor) that may fail to load: after an upgrade the tab still asks for the old
 * chunk, which is gone (404) or answered with a page instead of a script (wrong MIME type). Either way the import
 * rejects; instead of an error that blanks the page, the part shows that Schoty was updated, with a reload (A14-2).
 */
export function lazyChunk<P extends object>(load: () => Promise<{ default: ComponentType<P> }>) {
  return lazy(() => load().catch(() => ({ default: ChunkFailed as ComponentType<P> })));
}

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
