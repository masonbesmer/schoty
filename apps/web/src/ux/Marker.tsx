/**
 * Unfinished things stay in view (Laws of UX: Zeigarnik effect, selective attention, Von Restorff effect).
 *
 *   <Marker>Draft</Marker>   <Marker tone="attention">Waiting for you</Marker>   <Marker tone="unsaved">Not saved</Marker>
 *
 * A small tag beside the name of something left half-done: a draft not sent, settings not saved, a run waiting for a decision,
 * setup not finished. It has a dot (shape) and words, never colour alone, and the place it stands in should offer the way to
 * resume (the row opens it, or a button beside it). Use it sparingly: one marker per item, only for what needs the person.
 *
 * Connected structures (uniform connectedness) are plain CSS classes in ux.css: `ul.ux-tree` (nested lists with guide lines
 * from parent to child: sub-issue trees, parent–child settings) and `ol.ux-timeline` (one vertical line through the markers of
 * its items: activity, run stages, status history).
 */
import type { ReactNode } from "react";

export type MarkerTone = "draft" | "unsaved" | "attention";

export function Marker({ tone = "draft", children }: { tone?: MarkerTone; children: ReactNode }) {
  return <span className={`ux-marker ux-marker-${tone}`}>{children}</span>;
}
