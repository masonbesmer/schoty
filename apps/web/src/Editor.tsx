import { createAtlasEditor, type RichTextDoc as EditorDoc } from "@atlas/editor";
import type { RichTextDoc } from "@atlas/sdk";
import { useEffect, useRef } from "react";

/** Mounts the shared Tiptap schema. Content is built from JSON nodes; no HTML is rendered. */
export default function DescriptionEditor({ doc, onChange }: { doc: RichTextDoc; onChange: (doc: RichTextDoc) => void }) {
  const element = useRef<HTMLDivElement>(null);
  const change = useRef(onChange);
  useEffect(() => { change.current = onChange; }, [onChange]);
  useEffect(() => {
    if (!element.current) return;
    const editor = createAtlasEditor({ element: element.current, doc: doc as unknown as EditorDoc, onChange: (next) => { change.current(next as unknown as RichTextDoc); } });
    editor.view.dom.setAttribute("aria-label", "Description");
    editor.view.dom.setAttribute("role", "textbox");
    editor.view.dom.setAttribute("aria-multiline", "true");
    return () => { editor.destroy(); };
    // The editor owns its state after mount; a new document remounts it through the parent's key.
  }, []); // eslint-disable-line react-hooks/exhaustive-deps
  return <div ref={element} className="editor" />;
}
