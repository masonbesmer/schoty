import { Extension } from "@tiptap/core";
import { Plugin } from "@tiptap/pm/state";
import { Decoration, DecorationSet } from "@tiptap/pm/view";

/**
 * Reads a document's headings to assistive technology two levels down (P16-013): inside an issue the page's own sections are
 * level 2, so a level 1 heading of the text is a level 3 of the page. Only a decoration: the document, what it looks like
 * and what is copied out of it stay as they are.
 */
export const HeadingOutline = Extension.create({
  name: "headingOutline",
  addProseMirrorPlugins() {
    return [new Plugin({
      props: {
        decorations(state) {
          const found: Decoration[] = [];
          state.doc.descendants((node, at) => {
            if (node.type.name === "heading") found.push(Decoration.node(at, at + node.nodeSize, { "aria-level": String(Number(node.attrs["level"]) + 2) }));
            return !node.isTextblock;
          });
          return DecorationSet.create(state.doc, found);
        },
      },
    })];
  },
});
