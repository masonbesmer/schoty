// Letters NFKD does not split into a base letter and a mark.
const letters: Record<string, string> = { ß: "ss", æ: "ae", œ: "oe", ø: "o", đ: "d", ð: "d", þ: "th", ł: "l", ı: "i" };

/** Latin letters without accents: "Ünïcödé" → "unicode". Other scripts are left as they are. */
function plain(name: string) {
  return name.toLowerCase().normalize("NFKD").replace(/\p{M}/gu, "").replace(/[ßæœøđðþłı]/gu, (char) => letters[char] ?? char);
}

/** A URL-safe slug suggestion from a display name; empty when the name has no Latin letters or digits. */
export const slugify = (name: string) => plain(name).replace(/[^a-z0-9]+/gu, "-").replace(/^-+|-+$/gu, "").slice(0, 63);

/** The rule a workspace or project slug follows (the server's), for `pattern` and its message. */
export const slugPattern = "[a-z0-9][a-z0-9\\-]{1,62}";
export const slugRule = "2 to 63 lowercase letters, digits or hyphens, starting with a letter or digit";

/**
 * A project key suggestion (2 to 10 letters or digits, starting with a letter): the initials of a name of several
 * words, else the first three letters of one word; empty when the name has no Latin letters.
 */
export function suggestKey(name: string) {
  const words = plain(name).split(/[^a-z0-9]+/u).filter(Boolean);
  const start = words.findIndex((word) => /^[a-z]/u.test(word));
  if (start < 0) return "";
  const rest = words.slice(start);
  const key = rest.length > 1 ? rest.map((word) => word[0]).join("").slice(0, 4) : (rest[0] ?? "").slice(0, 3);
  return key.length >= 2 ? key.toUpperCase() : "";
}

/** A count with its noun: "1 file", "2 files", "1 person", "3 people". */
export const counted = (count: number, one: string, many = `${one}s`) => `${String(count)} ${count === 1 ? one : many}`;

/** "1 issue", "2 issues" (A01-10). */
export const issueCount = (count: number) => counted(count, "issue");
