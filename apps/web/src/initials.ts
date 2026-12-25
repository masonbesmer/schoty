/**
 * The initials drawn in a person's avatar or a workspace's tile: the first letter or digit of the first two words that have
 * one, so "[Ops] Night shift" is "ON" and not "[N" (R08b-2). A name without any keeps its first character, whole.
 */
export function initials(name: string) {
  const marks = name.split(/\s+/u).flatMap((word) => /[\p{L}\p{N}]/u.exec(word)?.[0] ?? []).slice(0, 2);
  return (marks.length > 0 ? marks : Array.from(name.trim()).slice(0, 1)).join("").toUpperCase();
}
