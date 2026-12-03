import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { Editor } from "@tiptap/core";
import { createSchotyEditor, fromEditorContent, type RichTextDoc } from "../src/index.ts";

// Documents saved by the iOS app in CollaborationUITests (make test-ios-product writes
// them to SCHOTY_ROUNDTRIP_DIR). Loading each into the web editor must give back the
// identical canonical document: web → iOS → web without loss.
const dir = process.env["SCHOTY_ROUNDTRIP_DIR"];
let editor: Editor | undefined;
afterEach(() => editor?.destroy());

describe.skipIf(!dir)("web/iOS round trip", () => {
  it.each(["seed", "description", "comment"])("%s loads into the web editor unchanged", (name) => {
    const doc = JSON.parse(readFileSync(join(dir ?? "", `${name}.json`), "utf8")) as RichTextDoc;
    editor = createSchotyEditor({ doc });
    expect(fromEditorContent(editor.getJSON())).toEqual(doc);
  });
});
