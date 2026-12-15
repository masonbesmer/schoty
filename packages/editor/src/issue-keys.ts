import { Extension } from "@tiptap/core";
import { Plugin, PluginKey, type EditorState } from "@tiptap/pm/state";

/** Finds a readable issue by its key; undefined when there is none the reader may see. */
export type ResolveIssueKey = (key: string) => Promise<{ id: string; key: string } | undefined>;

/** An issue key (the server's pattern) ending the text before the cursor, after a space, an opening bracket or the line start. */
const KEY_BEFORE = /(?:^|[\s([{])([A-Z][A-Z0-9]{1,9}-[1-9][0-9]{0,18})$/u;
/** Typing one of these after a key links it. */
const BOUNDARY = /^[\s.,;:!?)\]}]$/u;

type Pending = { id: number; from: number; to: number; key: string };
type Meta = { add?: Pending; remove?: number };
const pluginKey = new PluginKey<Pending[]>("schotyIssueKeys");

/** The key the text before `pos` ends with, outside code, links and code blocks. */
export function keyBefore(state: EditorState, pos: number): { from: number; key: string } | undefined {
  const $pos = state.doc.resolve(pos);
  const parent = $pos.parent;
  if (!parent.isTextblock || parent.type.spec.code) return undefined;
  const before = parent.textBetween(0, $pos.parentOffset, undefined, "￼");
  const match = KEY_BEFORE.exec(before);
  const key = match?.[1];
  if (!key) return undefined;
  const from = pos - key.length;
  if (state.doc.rangeHasMark(from, pos, state.schema.marks["code"]!) || state.doc.rangeHasMark(from, pos, state.schema.marks["link"]!)) return undefined;
  return { from, key };
}

/**
 * Typed issue keys become issue references (ADR 0109): when a space or punctuation follows "KEY-123", the host's
 * resolver looks the key up, and if the reader may see that issue the text is replaced by an `issueRef` node. The text
 * stays as typed while the lookup runs, and is left alone if it changed meanwhile or the key is unknown. Pasted text,
 * code and links are never changed. Without a resolver nothing happens.
 */
export const IssueKeys = Extension.create<{ resolve: ResolveIssueKey | undefined }>({
  name: "schotyIssueKeys",
  addOptions: () => ({ resolve: undefined }),
  addProseMirrorPlugins() {
    const resolve = this.options.resolve;
    if (!resolve) return [];
    const lookups = new Map<string, Promise<{ id: string; key: string } | undefined>>();
    let next = 0;
    return [new Plugin<Pending[]>({
      key: pluginKey,
      state: {
        init: () => [],
        apply(tr, pending) {
          const meta = tr.getMeta(pluginKey) as Meta | undefined;
          let list = pending.map((item) => ({ ...item, from: tr.mapping.map(item.from, 1), to: tr.mapping.map(item.to, -1) }))
            .filter((item) => item.to - item.from === item.key.length && item.id !== meta?.remove);
          if (meta?.add) list = [...list, meta.add];
          return list;
        },
      },
      props: {
        handleTextInput(view, from, to, text) {
          if (from !== to || !BOUNDARY.test(text)) return false;
          const found = keyBefore(view.state, from);
          if (!found) return false;
          const item: Pending = { id: ++next, from: found.from, to: from, key: found.key };
          view.dispatch(view.state.tr.setMeta(pluginKey, { add: item } satisfies Meta));
          let lookup = lookups.get(found.key);
          if (!lookup) {
            lookup = resolve(found.key).catch(() => undefined);
            lookups.set(found.key, lookup);
          }
          void lookup.then((issue) => {
            if (view.isDestroyed) return;
            const current = pluginKey.getState(view.state)?.find((candidate) => candidate.id === item.id);
            if (!current) return;
            const tr = view.state.tr.setMeta(pluginKey, { remove: item.id } satisfies Meta);
            if (issue && view.state.doc.textBetween(current.from, current.to) === item.key) {
              tr.replaceWith(current.from, current.to, view.state.schema.nodes["issueRef"]!.create({ id: issue.id, key: issue.key }));
            }
            view.dispatch(tr);
          });
          return false;
        },
      },
    })];
  },
});
