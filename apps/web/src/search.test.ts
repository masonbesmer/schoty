import { describe, expect, it } from "vitest";
import { namedIssue, nearly, rank, type Command } from "./commands.ts";
import { emojiFor } from "./EmojiPicker.tsx";
import { chord, shortcutKey } from "./keyboard.ts";
import { marked, resultRoute, searchable, searchEscape, type SearchResult } from "./search.ts";

describe("search text", () => {
  it("is trimmed, and says why it cannot be sent", () => {
    expect(searchable("  coupon ")).toEqual({ q: "coupon" });
    expect(searchable(" \t ").problem).toBe("empty");
    expect(searchable("a".repeat(201)).problem).toBe("long");
    // Characters, as the server counts them, not UTF-16 units.
    expect(searchable("😀".repeat(200)).problem).toBeUndefined();
  });
  it("closes the suggestions on the first Escape and clears the field on the next", () => {
    // Just typed: the suggestions are not asked for yet (no rows), and still the first Escape only closes the list.
    expect(searchEscape({ open: true, rows: 0, text: "again" })).toBe("close");
    expect(searchEscape({ open: true, rows: 3, text: "again" })).toBe("close");
    // The list closed: the next Escape clears; so does the only one when the list was closed already.
    expect(searchEscape({ open: false, rows: 0, text: "again" })).toBe("clear");
    expect(searchEscape({ open: false, rows: 3, text: "again" })).toBe("clear");
    // Text that cannot be searched shows no list, so one Escape clears it.
    expect(searchEscape({ open: true, rows: 0, text: "a".repeat(201) })).toBe("clear");
    expect(searchEscape({ open: true, rows: 0, text: "   " })).toBe("clear");
    // An empty field: the recent searches close; with nothing open the key is not the field's.
    expect(searchEscape({ open: true, rows: 2, text: "" })).toBe("close");
    expect(searchEscape({ open: true, rows: 0, text: "" })).toBeUndefined();
    expect(searchEscape({ open: false, rows: 0, text: "" })).toBeUndefined();
  });
  it("marks the searched words, short ones only as whole words", () => {
    const matches = (text: string, q: string) => marked(text, q).filter((part) => part.match).map((part) => part.text);
    expect(marked("Fix the Coupon box", "coupon")).toEqual([{ text: "Fix the ", match: false }, { text: "Coupon", match: true }, { text: " box", match: false }]);
    expect(matches("ATL-9 Atlas at 99", "atl-9")).toEqual(["ATL", "9", "Atl"]);
    expect(matches("a (b) + c", "(+)")).toEqual([]);
    expect(matches("Überblick über", "ÜBER")).toEqual(["Über", "über"]);
  });
  it("opens each kind of result where its issues are", () => {
    const result = (value: Partial<SearchResult>): SearchResult => ({ id: "x", name: "X", kind: "issue" as const, ...value });
    const from = { workspace: "w", page: "home" as const };
    expect(resultRoute(from, "w", result({ key: "ATL-1" }), "me")).toEqual({ workspace: "w", page: "home", issue: "ATL-1" });
    expect(resultRoute(from, "w", result({ kind: "project" }), "me")).toEqual({ workspace: "w", project: "x" });
    expect(resultRoute(from, "w", result({ kind: "user" }), "me")).toEqual({ workspace: "w", page: "issues", filter: '{"kind":"assignee","id":"x"}' });
    // The reader's own issues are those assigned to "Me".
    expect(resultRoute(from, "w", result({ kind: "user", id: "me" }), "me")).toEqual({ workspace: "w", page: "issues", filter: '{"kind":"assigned-to-me"}' });
    expect(resultRoute(from, "w", result({ kind: "label" }), "me")).toEqual({ workspace: "w", page: "issues", filter: '{"kind":"label","id":"x"}' });
    expect(resultRoute(from, "w", result({ kind: "label", projectId: "p" }), "me")).toEqual({ workspace: "w", project: "p", tab: "issues", filter: '{"kind":"label","id":"x"}' });
  });
});

describe("palette ranking (P03-012)", () => {
  const command = (group: string, label: string, aliases?: string): Command => ({ id: label, group, label, aliases, run: () => undefined });
  const commands = [command("Pages", "My work"), command("Pages", "Dashboards"), command("Views", "Open by assignee"), command("Views", "Atlas: design reviews"),
    command("Views", "All projects board"), command("Settings", "Settings: Projects"), command("Appearance", "Theme: Dark"), command("Account", "Sign out", "log out"), command("Shortcuts", "Go to Board"), command("Shortcuts", "Go to Settings")];
  const labels = (text: string, limit?: number) => rank(commands, text, limit).map((item) => item.label);
  it("puts a word's start before its middle", () => {
    expect(labels("sign")).toEqual(["Sign out", "Open by assignee", "Atlas: design reviews"]);
    expect(labels("board").at(-1)).toBe("Dashboards");
    expect(labels("board", 2)).toEqual(["All projects board", "Go to Board"]);
  });
  it("finds groups and other words, and ignores punctuation", () => {
    expect(labels("views")).toEqual(["Open by assignee", "Atlas: design reviews", "All projects board"]);
    expect(labels("log out")).toEqual(["Sign out"]);
    expect(labels("go to settings")).toEqual(["Go to Settings"]);
    expect(labels("Theme: Dark")).toEqual(["Theme: Dark"]);
    expect(labels("?")).toEqual([]);
    expect(labels("nothing")).toEqual([]);
  });
  it("forgives one slip in a longer word (Postel's law), after every real match", () => {
    expect(labels("dahsboards")).toEqual(["Dashboards"]);
    expect(labels("setings")).toEqual(["Settings: Projects", "Go to Settings"]);
    expect(labels("sign out")).toEqual(["Sign out"]);
    expect(labels("sgin")).toEqual(["Sign out"]);
    // Short words must match: "wrk" is not "work".
    expect(labels("wrk")).toEqual([]);
    expect(nearly("Inbox", "inbx")).toBe(true);
    expect(nearly("Inbox", "inbxx")).toBe(true);
    expect(nearly("Inbox", "outbox")).toBe(false);
  });
  it("lists the first commands without a text, one group's together", () => {
    expect(labels("", 3)).toEqual(["My work", "Dashboards", "Open by assignee"]);
    const groups = rank(commands, "o").map((item) => item.group);
    expect(groups).toEqual([...groups].sort((a, b) => groups.indexOf(a) - groups.indexOf(b)));
  });
});

describe("shortcut keys", () => {
  const key = (value: string, code: string, shiftKey = false) => shortcutKey({ key: value, code, shiftKey });
  it("fall back to the printed letter only where the layout has none", () => {
    expect(key("с", "KeyC")).toBe("c"); // Russian
    expect(key("ψ", "KeyC")).toBe("c"); // Greek
    expect(key("л", "KeyK")).toBe("k");
    expect(key("؟", "Slash", true)).toBe("?");
    expect(key("C", "KeyC", true)).toBe("c");
    expect(key("c", "KeyI")).toBe("c"); // Dvorak
    expect(key("é", "Digit2")).toBe("é");
    expect(key("Escape", "Escape")).toBe("escape");
  });
  it("are written as the device writes them", () => {
    expect(chord("Ctrl Shift S", false)).toBe("Ctrl Shift S");
    expect(chord("Ctrl Shift S", true)).toBe("⌘⇧S");
  });
});

describe("emoji search (P03-021)", () => {
  it("finds an emoji by another word for it", () => {
    const found = (query: string) => emojiFor(query).map(([emoji]) => emoji);
    expect(found("smile")).toContain("😄");
    expect(found("laugh")).toContain("😄");
    expect(found("+1")).toEqual(["👍"]);
    expect(found("ok")[0]).toBe("👌");
    expect(found("Rocket")).toEqual(["🚀"]);
    expect(found("zzz")).toEqual([]);
  });
});

describe("an issue named in the palette (ADR 0196)", () => {
  const projects = [{ id: "a", key: "ATL" }, { id: "m", key: "MKT2" }];
  it("is a key of a known project, any case, or a number inside the open project", () => {
    expect(namedIssue("ATL-43", projects)).toEqual({ key: "ATL-43", exact: true });
    expect(namedIssue("  mkt2-7 ", projects, "a")).toEqual({ key: "MKT2-7", exact: true });
    expect(namedIssue("43", projects, "a")).toEqual({ key: "ATL-43", exact: false });
  });
  it("is understood however it is typed or pasted (Postel's law)", () => {
    for (const text of ["atl 43", "#ATL-43", "atl_043", "ATL-043", " Atl43 ", "https://schoty.test/?workspace=w&issue=atl-43"]) {
      expect(namedIssue(text, projects), text).toEqual({ key: "ATL-43", exact: true });
    }
    for (const text of ["#43", "043"]) expect(namedIssue(text, projects, "a"), text).toEqual({ key: "ATL-43", exact: false });
  });
  it("is nothing else", () => {
    for (const text of ["", "ATL", "ATL-", "ATL-0", "ATL-43 coupon", "XYZ-1", "a12", `ATL-${"9".repeat(19)}`]) expect(namedIssue(text, projects, "a"), text).toBeUndefined();
    for (const text of ["0", "#0", "4.3", "-4"]) expect(namedIssue(text, projects, "a"), text).toBeUndefined();
    // No project open, or one the reader cannot see.
    expect(namedIssue("43", projects)).toBeUndefined();
    expect(namedIssue("43", projects, "gone")).toBeUndefined();
  });
});
