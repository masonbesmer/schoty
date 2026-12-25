import { QueryClientContext } from "@tanstack/react-query";
import { useEffectEvent, useLayoutEffect, useState, type ReactNode, type RefObject } from "react";
import { Staged } from "./keep.tsx";
import { PageLoading } from "./loading.tsx";
import { usePageClient, useReads } from "./settled.ts";
import { useTitle } from "./title.ts";

/** The code of a page that is loaded on its own (chunk.tsx). */
export type Code = { preload: () => Promise<boolean>; isHere: () => boolean };

/** Whether the code of a page is here. It is fetched before the page is made and not by it: React shows what waited for code up to 300 ms late. */
function useCode(code: Code | undefined): boolean {
  const [here, setHere] = useState(() => !code || code.isHere());
  useLayoutEffect(() => {
    if (here || !code) return undefined;
    let live = true;
    void code.preload().then(() => { if (live) setHere(true); });
    return () => { live = false; };
  }, [here, code]);
  return here;
}

function Named({ title }: { title: string | undefined }) { useTitle(title); return null; }

/**
 * A page of the workspace, drawn whole or not at all (ADR 0188 §3). It is made outside the document and stands in `place` once
 * everything it reads first has been read, its code included (`useReads`, `usePageClient`); the page before it stays till then,
 * for HOLD_MS at most (`shown`). After that one loader stands for the whole page, its header too, and then the page. Nothing in a
 * page has to know of this: its own loaders are for a read that hangs and for what is asked for later.
 * `onReady` asks for its place on screen; `onDrawn` says that it stands there. `first`: no page was on screen before it.
 */
export function PageLayer({ name, code, title, loading, first, shown, place, onReady, onDrawn, children }: {
  name: string; code: Code | undefined; loading: string; /** The tab's name while the loader stands, for a page that names it itself. */ title: string | undefined; first: boolean; shown: boolean; place: RefObject<HTMLElement | null>;
  onReady: () => void; onDrawn: () => void; children: ReactNode;
}) {
  const [host] = useState(() => document.createElement("div"));
  const { client, asked } = usePageClient();
  const here = useCode(code);
  const complete = useReads(here ? name : undefined, (_, hash) => asked.has(hash));
  const drawn = shown && complete;
  const ready = useEffectEvent(onReady), stands = useEffectEvent(onDrawn);
  // Before the paint, so that the page it takes over from goes in the same frame.
  useLayoutEffect(() => { if (!shown && complete) ready(); }, [shown, complete]);
  useLayoutEffect(() => { if (drawn) stands(); }, [drawn]);
  return <>
    {shown && !complete && <><Named title={title} /><PageLoading held={!first}>{loading}</PageLoading></>}
    <Staged host={host} place={place} shown={drawn}><QueryClientContext value={client}>{here && children}</QueryClientContext></Staged>
  </>;
}
