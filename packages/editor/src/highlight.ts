/**
 * Syntax highlighting for code blocks (ADR 0094): highlight.js grammars through lowlight, limited to
 * the languages in CODE_LANGUAGES. Its own entry point (`@schoty/editor/highlight`), so hosts load it
 * lazily and the iOS bundle does not include it.
 */
import { createLowlight } from "lowlight";
import bash from "highlight.js/lib/languages/bash";
import c from "highlight.js/lib/languages/c";
import cpp from "highlight.js/lib/languages/cpp";
import css from "highlight.js/lib/languages/css";
import diff from "highlight.js/lib/languages/diff";
import dockerfile from "highlight.js/lib/languages/dockerfile";
import go from "highlight.js/lib/languages/go";
import ini from "highlight.js/lib/languages/ini";
import java from "highlight.js/lib/languages/java";
import javascript from "highlight.js/lib/languages/javascript";
import json from "highlight.js/lib/languages/json";
import markdown from "highlight.js/lib/languages/markdown";
import nginx from "highlight.js/lib/languages/nginx";
import python from "highlight.js/lib/languages/python";
import rust from "highlight.js/lib/languages/rust";
import sql from "highlight.js/lib/languages/sql";
import typescript from "highlight.js/lib/languages/typescript";
import xml from "highlight.js/lib/languages/xml";
import yaml from "highlight.js/lib/languages/yaml";
import { CODE_LANGUAGES, findLanguage } from "./languages.ts";

const lowlight = createLowlight({ bash, c, cpp, css, diff, dockerfile, go, ini, java, javascript, json, markdown, nginx, python, rust, sql, typescript, xml, yaml });

/** Language id → grammar, where they differ. Plain text has no grammar. */
const grammarOf: Record<string, string | undefined> = { html: "xml", toml: "ini", plaintext: undefined };
const grammar = (id: string) => id in grammarOf ? grammarOf[id] : id;
/** Grammar → the language id auto-detection reports. */
const idOfGrammar: Record<string, string> = { xml: "html" };

/** Auto-detection guesses only for blocks this size and when highlight.js is fairly sure. */
const DETECT_MIN = 16;
const DETECT_MAX = 10_000;
const DETECT_RELEVANCE = 5;
/** Longer blocks are shown plain: highlighting them would stall typing. */
export const HIGHLIGHT_MAX = 100_000;
const detectSubset = [...new Set(CODE_LANGUAGES.map((l) => grammar(l.id)).filter((g): g is string => !!g))];

/** Highlighted code: text, or a span with highlight.js classes (`hljs-keyword`, …) around more of the same. */
export type HighlightNode = string | { className: string; children: HighlightNode[] };

export interface Highlighted {
  /** The language used: the chosen one when Schoty knows it, otherwise the detected one, if any. */
  language: string | undefined;
  /** True when no language was chosen and `language` was detected. */
  detected: boolean;
  nodes: HighlightNode[];
}

interface HastText { type: "text"; value: string }
interface HastElement { type: "element"; properties?: { className?: unknown }; children: HastChild[] }
type HastChild = HastText | HastElement | { type: string };

function convert(children: readonly HastChild[]): HighlightNode[] {
  return children.flatMap((child): HighlightNode[] => {
    if (child.type === "text") return [(child as HastText).value];
    if (child.type !== "element") return [];
    const element = child as HastElement;
    const names = Array.isArray(element.properties?.className) ? (element.properties.className as unknown[]).map(String) : [];
    const inner = convert(element.children);
    return names.length ? [{ className: names.join(" "), children: inner }] : inner;
  });
}

const cache = new Map<string, Highlighted>();
const CACHE_SIZE = 256;

/**
 * Highlights a code block's text. `language` is the stored attribute: a known language is used as is
 * (plain text is never highlighted), an unknown one leaves the text plain, and none auto-detects.
 */
export function highlightCode(text: string, language: unknown): Highlighted {
  const key = `${typeof language === "string" ? language : ""}\u0000${text}`;
  const hit = cache.get(key);
  if (hit) {
    cache.delete(key);
    cache.set(key, hit);
    return hit;
  }
  const result = compute(text, language);
  cache.set(key, result);
  if (cache.size > CACHE_SIZE) cache.delete(cache.keys().next().value as string);
  return result;
}

function compute(text: string, language: unknown): Highlighted {
  const plain: HighlightNode[] = text ? [text] : [];
  const chosen = typeof language === "string" && language.trim() ? language : undefined;
  const known = findLanguage(chosen);
  if (chosen) {
    const g = known ? grammar(known.id) : undefined;
    if (!g || text.length > HIGHLIGHT_MAX) return { language: known?.id, detected: false, nodes: plain };
    return { language: known?.id, detected: false, nodes: convert(lowlight.highlight(g, text).children as HastChild[]) };
  }
  if (text.trim().length < DETECT_MIN || text.length > DETECT_MAX) return { language: undefined, detected: false, nodes: plain };
  const root = lowlight.highlightAuto(text, { subset: detectSubset });
  const found = root.data?.language;
  if (!found || (root.data?.relevance ?? 0) < DETECT_RELEVANCE) return { language: undefined, detected: false, nodes: plain };
  return { language: idOfGrammar[found] ?? found, detected: true, nodes: convert(root.children as HastChild[]) };
}

/** Flattens highlighted nodes into ranges over the text, for editor decorations (inner spans come before the span around them). */
export function highlightRanges(nodes: readonly HighlightNode[]): { from: number; to: number; className: string }[] {
  const ranges: { from: number; to: number; className: string }[] = [];
  let at = 0;
  const walk = (list: readonly HighlightNode[]) => {
    for (const node of list) {
      if (typeof node === "string") { at += node.length; continue; }
      const from = at;
      walk(node.children);
      if (at > from) ranges.push({ from, to: at, className: node.className });
    }
  };
  walk(nodes);
  return ranges;
}
