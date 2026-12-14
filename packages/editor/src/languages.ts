/**
 * Code block languages (ADR 0094). The id is what a code block stores in its `language` attribute
 * and what Markdown export writes after the fence, so ids are the common fence names.
 * No dependencies: the schema and the read-only renderer use this without loading a highlighter.
 */
export interface CodeLanguage {
  id: string;
  label: string;
  /** Other names typed after ``` or found in pasted `language-…` classes. */
  aliases?: readonly string[];
}

export const CODE_LANGUAGES: readonly CodeLanguage[] = [
  { id: "plaintext", label: "Plain text", aliases: ["text", "txt", "plain"] },
  { id: "bash", label: "Bash / Shell", aliases: ["sh", "shell", "zsh", "console", "shellsession"] },
  { id: "c", label: "C", aliases: ["h"] },
  { id: "cpp", label: "C++", aliases: ["c++", "cc", "cxx", "hpp"] },
  { id: "css", label: "CSS" },
  { id: "diff", label: "Diff", aliases: ["patch"] },
  { id: "dockerfile", label: "Dockerfile", aliases: ["docker"] },
  { id: "go", label: "Go", aliases: ["golang"] },
  { id: "html", label: "HTML", aliases: ["htm", "xhtml", "svg", "vue"] },
  { id: "ini", label: "INI", aliases: ["cfg", "conf", "properties"] },
  { id: "java", label: "Java" },
  { id: "javascript", label: "JavaScript", aliases: ["js", "jsx", "mjs", "cjs", "node"] },
  { id: "json", label: "JSON", aliases: ["jsonc", "json5"] },
  { id: "markdown", label: "Markdown", aliases: ["md", "mdx"] },
  { id: "nginx", label: "Nginx", aliases: ["nginxconf"] },
  { id: "python", label: "Python", aliases: ["py", "python3", "py3"] },
  { id: "rust", label: "Rust", aliases: ["rs"] },
  { id: "sql", label: "SQL", aliases: ["postgres", "postgresql", "psql", "mysql", "sqlite"] },
  { id: "toml", label: "TOML" },
  { id: "typescript", label: "TypeScript", aliases: ["ts", "tsx", "mts", "cts"] },
  { id: "xml", label: "XML", aliases: ["rss", "atom", "xsd", "xsl", "plist"] },
  { id: "yaml", label: "YAML", aliases: ["yml"] },
];

const byName = new Map<string, CodeLanguage>();
for (const language of CODE_LANGUAGES) {
  byName.set(language.id, language);
  for (const alias of language.aliases ?? []) byName.set(alias, language);
}

/** The language a stored or typed name means, or undefined when Schoty does not know it. */
export function findLanguage(name: unknown): CodeLanguage | undefined {
  return typeof name === "string" ? byName.get(name.trim().toLowerCase()) : undefined;
}

/**
 * The value to store for a typed name: the canonical id of a known language, the trimmed lower-case
 * name for an unknown one (kept so other tools' fences survive), null for none.
 */
export function normalizeLanguage(name: unknown): string | null {
  if (typeof name !== "string") return null;
  const trimmed = name.trim().toLowerCase();
  if (!trimmed) return null;
  return byName.get(trimmed)?.id ?? trimmed.slice(0, 40);
}

/** The name to show for a stored language: its label when known, otherwise the stored text. */
export function languageLabel(name: unknown): string | undefined {
  if (typeof name !== "string" || !name.trim()) return undefined;
  return findLanguage(name)?.label ?? name.trim();
}
