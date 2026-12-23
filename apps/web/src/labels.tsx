type Label = { id: string; name: string; projectId?: string | undefined };
/** A label in a picker: `label` is its name, with its scope where another one here has the same name. */
export type LabelOption = { id: string; name: string; label: string; group: string };

const fold = (name: string) => name.trim().toLowerCase();

/**
 * A project's labels for a picker (P05-002, P25-009): the project's own first, then the workspace's, each under its scope. New
 * labels cannot repeat a name across the two, older pairs stay, so those name their scope wherever the label stands alone (a chip).
 */
export function labelOptions(labels: Label[] | undefined): LabelOption[] {
  const all = labels ?? [];
  const seen = new Map<string, number>();
  for (const { name } of all) seen.set(fold(name), (seen.get(fold(name)) ?? 0) + 1);
  const option = ({ id, name, projectId }: Label) => ({ id, name, group: projectId ? "This project" : "Workspace",
    label: (seen.get(fold(name)) ?? 0) > 1 ? `${name} (${projectId ? "this project" : "workspace"})` : name });
  return [...all.filter((label) => label.projectId), ...all.filter((label) => !label.projectId)].map(option);
}

/** The options of a plain select, under their scopes. */
export function LabelOptions({ labels }: { labels: Label[] | undefined }) {
  const options = labelOptions(labels);
  const groups = [...new Set(options.map((option) => option.group))];
  return <>{groups.map((group) => <optgroup key={group} label={group}>
    {options.filter((option) => option.group === group).map((option) => <option key={option.id} value={option.id}>{option.label}</option>)}</optgroup>)}</>;
}

/** Labels of one name are one filter value, whichever project or the workspace each belongs to: `ids` are all of theirs. */
export function mergeLabels(labels: Label[]): { id: string; label: string; ids: string[] }[] {
  const merged = new Map<string, { id: string; label: string; ids: string[] }>();
  for (const { id, name } of labels) {
    const same = merged.get(fold(name));
    if (!same) merged.set(fold(name), { id, label: name, ids: [id] });
    else if (!same.ids.includes(id)) same.ids.push(id);
  }
  return [...merged.values()].sort((a, b) => a.label.localeCompare(b.label));
}

/** `ids`: the values an option stands for, all of them picked with it unless `picks` says which. */
type Merged = { id: string; ids?: string[] | undefined; picks?: string[] | undefined };
/** The options a filter's values pick: one of a merged label's ids is enough (an older saved filter names one). */
export const pickedOptions = (options: Merged[], values: string[]): string[] => [...new Set(values.map((value) => options.find((option) => option.ids?.includes(value))?.id ?? value))];

/** The filter values for picked options: what a kept option already matched stays as it was, a new one brings all of its ids. */
export function valuesOf(options: Merged[], picked: string[], before: string[]): string[] {
  return picked.flatMap((id) => {
    const option = options.find((item) => item.id === id);
    const ids = option?.ids ?? [id];
    const kept = before.filter((value) => ids.includes(value));
    return kept.length > 0 ? kept : option?.picks ?? ids;
  });
}
