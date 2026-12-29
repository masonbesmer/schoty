import { describe, expect, it } from "vitest";
import { forgivePattern, validityProblem, wayOn, type Validity } from "../forms.tsx";
import { shapeOf } from "../loading.tsx";
import { countItems, MenuGroup } from "./Menu.tsx";
import { stepsFilled } from "./Progress.tsx";
import { searchSelectItems, searchSelectKey, searchSelectText } from "./SearchSelect.tsx";

const fine: Validity = { valueMissing: false, typeMismatch: false, patternMismatch: false, tooShort: false, tooLong: false, rangeUnderflow: false, rangeOverflow: false,
  stepMismatch: false, badInput: false, customError: false };

describe("SearchSelect (choice overload, Hick's law)", () => {
  const options = [{ value: "a", label: "Ann", hint: "ann@example.com", group: "People" }, { value: "b", label: "Bo", disabled: true }];
  it("draws the options as select popup rows, the hint as the quieter text", () => {
    expect(searchSelectItems(options)).toEqual([{ id: "a", label: "Ann", group: "People", via: "ann@example.com" }, { id: "b", label: "Bo", disabled: true }]);
  });
  it("names the current option, else the placeholder", () => {
    expect(searchSelectText(options, "a", "Choose…")).toBe("Ann");
    expect(searchSelectText(options, "", "Choose…")).toBe("Choose…");
    expect(searchSelectText(options, "gone", "Choose…")).toBe("Choose…");
  });
  it("opens on the arrows, Enter and Space, and starts the filter with a typed letter", () => {
    const key = (k: string, mods: Partial<Record<"altKey" | "ctrlKey" | "metaKey", boolean>> = {}) => searchSelectKey({ key: k, altKey: false, ctrlKey: false, metaKey: false, ...mods });
    expect(key("ArrowDown")).toBe("open");
    expect(key("ArrowUp")).toBe("open");
    expect(key("ArrowDown", { altKey: true })).toBe("open");
    expect(key("Enter")).toBe("open");
    expect(key(" ")).toBe("open");
    expect(key("a")).toBe("type");
    expect(key("a", { ctrlKey: true })).toBeUndefined();
    expect(key("Tab")).toBeUndefined();
  });
});

describe("forms check themselves, forgiving first (Postel's law)", () => {
  it("fits a value to a pattern by case, spaces and dashes before refusing it", () => {
    expect(forgivePattern("ATL", "[a-z][a-z0-9_\\-]{0,31}")).toBe("atl");
    expect(forgivePattern(" my-key ", "[a-z][a-z0-9_\\-]{0,31}")).toBe("my-key");
    expect(forgivePattern("usd", "[A-Z]{3}")).toBe("USD");
    expect(forgivePattern("123.456", "\\d{6}")).toBe("123456");
    expect(forgivePattern("12 34", "[0-9]+")).toBe("1234");
    expect(forgivePattern("hello world", "[0-9]+")).toBeUndefined();
    expect(forgivePattern("x", "[")).toBeUndefined();
  });
  it("says what to do for each refusal, at the field", () => {
    const say = (validity: Partial<Validity>, extra: Partial<Parameters<typeof validityProblem>[0]> = {}) =>
      validityProblem({ kind: "text", label: "Name", value: "ab", validity: { ...fine, ...validity }, ...extra });
    expect(say({})).toBeUndefined();
    expect(say({ valueMissing: true })).toBe("Name can’t be blank. Fill it in to continue.");
    expect(say({ valueMissing: true }, { kind: "checkbox", label: "I agree" })).toBe("Tick “I agree” to continue.");
    expect(say({ valueMissing: true }, { kind: "select-one", label: "Agent" })).toBe("Choose Agent to continue.");
    expect(say({ typeMismatch: true }, { kind: "email", label: "Email" })).toBe("Email needs an email address, like ann@example.com.");
    expect(say({ badInput: true }, { kind: "number", label: "Retries" })).toBe("Retries needs a number, like 12.");
    expect(say({ rangeUnderflow: true }, { label: "Retries", min: "1" })).toBe("Retries needs to be 1 or more.");
    expect(say({ rangeOverflow: true }, { label: "Retries", max: "3" })).toBe("Retries needs to be 3 or less.");
    expect(say({ stepMismatch: true }, { label: "Retries", value: "1.5" })).toBe("Retries needs a whole number, like 2.");
    expect(say({ tooShort: true }, { minLength: 3 })).toBe("Name needs at least 3 characters. This has 2.");
    expect(say({ patternMismatch: true }, { hint: "Lower-case letters and digits." })).toBe("Name is not in the form it needs. Lower-case letters and digits.");
    expect(say({ patternMismatch: true }, { title: "Use three letters, like USD." })).toBe("Name: Use three letters, like USD.");
    expect(say({ customError: true }, { message: "Use a number between 1 and 5." })).toBe("Use a number between 1 and 5.");
  });
  it("names a way on for the refusals people can act on, and none for the rest", () => {
    expect(wayOn("forbidden")).toMatch(/administrator/u);
    expect(wayOn("rate_limited")).toMatch(/Wait a moment/u);
    expect(wayOn("name_taken")).toBeUndefined();
    expect(wayOn(undefined)).toBeUndefined();
  });
});

describe("waits take the shape of what comes (Doherty threshold)", () => {
  it("reads the shape from the words when the caller names none", () => {
    expect(shapeOf("Loading editor…", "list")).toBe("editor");
    expect(shapeOf("Loading release notes…", "list")).toBe("text");
    expect(shapeOf("Loading notification settings…", "page")).toBe("form");
    expect(shapeOf("Loading runs…", "list")).toBe("list");
    expect(shapeOf("Loading Schoty…", "page")).toBe("page");
  });
});

describe("Steps reach the last mark (goal-gradient effect, Prägnanz)", () => {
  it("start half way to the second mark and reach the last one at the end", () => {
    expect(stepsFilled(4, 0)).toBeCloseTo(0.5 / 3);
    expect(stepsFilled(4, 1)).toBeCloseTo(1.5 / 3);
    expect(stepsFilled(4, 3)).toBe(1);
    expect(stepsFilled(4, 1, true)).toBe(1);
    expect(stepsFilled(1, 0)).toBe(1);
  });
});

describe("menus count their items (Hick's law)", () => {
  it("counts items inside MenuGroups and plain groups", () => {
    const item = (name: string) => <button key={name} type="button" role="menuitem">{name}</button>;
    expect(countItems(<>{item("a")}<MenuGroup label="Theme">{item("b")}{item("c")}</MenuGroup><div role="group">{item("d")}</div></>)).toBe(4);
  });
});
