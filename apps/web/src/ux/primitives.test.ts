import { describe, expect, it } from "vitest";
import { actionLabel } from "../confirm.tsx";
import { emojiShown } from "../EmojiPicker.tsx";
import { recentFirst } from "../Picker.tsx";
import { withRecentFirst } from "../SelectPopup.tsx";
import { actionTime, toastTime } from "../announce.tsx";
import { enterKeys, isSubmitChord } from "../keyboard.ts";
import { limitState } from "./Progress.tsx";
import { recentIds, withRecent } from "./remember.ts";

const items = [{ id: "a", label: "Alpha" }, { id: "b", label: "Beta" }, { id: "c", label: "Gamma" }, { id: "d", label: "Delta" }];

describe("recent first (choice overload, working memory)", () => {
  it("puts a picked id in front, once, and keeps at most max", () => {
    expect(withRecent(["b", "c"], "a")).toEqual(["a", "b", "c"]);
    expect(withRecent(["a", "b", "c"], "c")).toEqual(["c", "a", "b"]);
    expect(withRecent(["a", "b", "c"], "d", 3)).toEqual(["d", "a", "b"]);
  });
  it("reads nothing when storage holds nothing", () => { expect(recentIds("recent:none")).toEqual([]); });
  it("lists the recent rows of a select popup first under Recent, the others after", () => {
    const rows = withRecentFirst(items, ["c", "x", "a"]);
    expect(rows.map((row) => row.id)).toEqual(["c", "a", "b", "d"]);
    expect(rows.slice(0, 2).every((row) => row.group === "Recent")).toBe(true);
    expect(rows[2]?.group).toBeUndefined();
  });
  it("changes nothing without recent ids, or when every row is recent", () => {
    expect(withRecentFirst(items, undefined)).toEqual(items);
    expect(withRecentFirst(items, ["a", "b", "c", "d"])).toEqual(items);
  });
  it("does the same for a picker's options", () => {
    expect(recentFirst(items, ["d"]).map((option) => option.id)).toEqual(["d", "a", "b", "c"]);
    expect(recentFirst(items, [])).toBe(items);
  });
  it("shows recently used emoji first until something is searched", () => {
    expect(emojiShown("", ["🚀"])[0]?.[0]).toBe("🚀");
    expect(emojiShown("", ["🚀"]).filter(([emoji]) => emoji === "🚀")).toHaveLength(1);
    expect(emojiShown("rocket", ["👍"])[0]?.[0]).toBe("🚀");
  });
});

describe("confirmations and toasts (cognitive bias, Tesler's law)", () => {
  it("never labels a destructive button OK or Yes", () => {
    expect(actionLabel("OK")).toBe("Continue");
    expect(actionLabel("yes")).toBe("Continue");
    expect(actionLabel("Delete project")).toBe("Delete project");
  });
  it("keeps a toast with a button at least ten seconds", () => {
    expect(actionTime("Moved ATL-1 to the trash.")).toBe(10_000);
    expect(actionTime("x".repeat(200))).toBe(toastTime("x".repeat(200)));
  });
});

describe("submit chord (Jakob's law)", () => {
  const key = (over: Partial<Parameters<typeof isSubmitChord>[0]>) => ({ key: "Enter", ctrlKey: false, metaKey: false, altKey: false, shiftKey: false, ...over });
  it("is Ctrl or Cmd with Enter, nothing else", () => {
    expect(isSubmitChord(key({ ctrlKey: true }))).toBe(true);
    expect(isSubmitChord(key({ metaKey: true }))).toBe(true);
    expect(isSubmitChord(key({}))).toBe(false);
    expect(isSubmitChord(key({ ctrlKey: true, shiftKey: true }))).toBe(false);
    expect(isSubmitChord(key({ ctrlKey: true, nativeEvent: { isComposing: true } }))).toBe(false);
  });
  it("is said under every field of several lines, in this device's keys", () => {
    expect(enterKeys({ submit: "saves the milestone", mac: false })).toBe("Enter starts a new line. Ctrl Enter saves the milestone.");
    expect(enterKeys({ submit: "saves the milestone", mac: true })).toBe("Enter starts a new line. ⌘Enter saves the milestone.");
    expect(enterKeys({ submit: "sends", enterSends: true, mac: false })).toBe("Enter sends. Shift Enter starts a new line; Ctrl Enter sends from a list or code block too.");
    expect(enterKeys({ mac: false })).toBe("Enter starts a new line. Changes save by themselves.");
  });
});

describe("a count against a limit (goal-gradient effect, Zeigarnik effect)", () => {
  it("says the count of the limit, at the limit and how far over it", () => {
    expect(limitState(2, 5)).toEqual({ state: "under", over: 0, words: "2 of 5", text: "2 of 5" });
    expect(limitState(5, 5)).toEqual({ state: "at", over: 0, words: "5 of 5", text: "5 of 5, at the limit" });
    expect(limitState(7, 5)).toEqual({ state: "over", over: 2, words: "7 of 5", text: "7 of 5, over the limit by 2" });
    expect(limitState(0, 1).state).toBe("under");
  });
});
