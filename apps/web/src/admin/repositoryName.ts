/**
 * A repository's owner/name (or group/subgroup/project on GitLab) from what was typed or pasted (Laws of UX: Postel's law):
 * "acme/widgets", " acme/widgets ", "https://github.com/acme/widgets", "https://gitlab.example.com/group/sub/app.git",
 * "git@github.com:acme/widgets.git". Undefined when no such path can be read from it.
 */
export function repositoryName(input: string): string | undefined {
  let text = input.trim();
  const ssh = /^[\w.-]+@[\w.-]+:(.+)$/u.exec(text);
  if (ssh?.[1]) text = ssh[1];
  else if (/^[a-z][a-z0-9+.-]*:\/\//iu.test(text)) {
    try { text = new URL(text).pathname; } catch { return undefined; }
  }
  text = text.replace(/^\/+|\/+$/gu, "").replace(/\.git$/u, "");
  // A link into the repository (…/tree/main, …/-/merge_requests/3, …/pull/4) keeps only the repository's own path.
  text = text.replace(/\/-\/.*$/u, "").replace(/\/(tree|blob|pull|pulls|issues|commit|commits|actions|wiki)(\/.*)?$/u, "");
  return /^[A-Za-z0-9_.-]+(\/[A-Za-z0-9_.-]+)+$/u.test(text) ? text : undefined;
}
