import { createSchotyEditor, type RichTextDoc as EditorDoc } from "@schoty/editor";
import type { RichTextDoc } from "@schoty/sdk";
import { useEffect, useRef } from "react";

/** Mounts the shared Tiptap schema. Content is built from JSON nodes; no HTML is rendered. */
export default function DescriptionEditor({ doc, onChange, editable = true, label = "Description" }: {
  doc: RichTextDoc; onChange: (doc: RichTextDoc) => void; editable?: boolean; label?: string;
}) {
  const element = useRef<HTMLDivElement>(null);
  const change = useRef(onChange);
  useEffect(() => { change.current = onChange; }, [onChange]);
  useEffect(() => {
    if (!element.current) return;
    const editor = createSchotyEditor({ element: element.current, doc: doc as unknown as EditorDoc, editable, onChange: (next) => { change.current(next as unknown as RichTextDoc); } });
    if (!editable) editor.view.dom.setAttribute("aria-readonly", "true");
    editor.view.dom.setAttribute("aria-label", label);
    editor.view.dom.setAttribute("role", "textbox");
    editor.view.dom.setAttribute("aria-multiline", "true");
    return () => { editor.destroy(); };
    // The editor owns its state after mount; a new document remounts it through the parent's key.
  }, []); // eslint-disable-line react-hooks/exhaustive-deps
  return <div ref={element} className="editor" />;
}
