// @vitest-environment jsdom
import { afterEach, describe, expect, it } from "vitest";
import { beyond, followKey, level, wayOf } from "./listKeys.ts";
import { busy } from "./shortcuts.tsx";

// jsdom draws nothing: every element counts as visible, and scrolling does nothing.
Element.prototype.checkVisibility = () => true;
Element.prototype.scrollIntoView = () => undefined;

const key = (name: string, more: KeyboardEventInit = {}) => new KeyboardEvent("keydown", { key: name, ...more });
const press = (name: string) => {
  const event = key(name);
  Object.defineProperty(event, "target", { value: document.activeElement });
  const way = wayOf(event);
  return way !== undefined && followKey(event, way);
};
const at = () => document.activeElement?.id ?? "";
const row = (id: string, cells = "") => `<li class="issue-row" data-issue="${id}"><label class="row-check"><input type="checkbox" id="${id}-check"></label><span class="row-title"><a id="${id}" href="#">${id}</a></span>${cells}</li>`;
const page = (html: string) => { document.body.innerHTML = `<button id="tool"></button><main id="main-content">${html}</main>`; };
afterEach(() => { document.body.innerHTML = ""; });

describe("the keys that move through lists and boards (ADR 0198)", () => {
  it("are the arrows and J, K, H and L, without Shift", () => {
    expect(["ArrowDown", "j", "ArrowUp", "k", "ArrowLeft", "h", "ArrowRight", "l"].map((name) => wayOf(key(name)))).toEqual(["down", "down", "up", "up", "left", "left", "right", "right"]);
    expect(wayOf(key("ArrowDown", { shiftKey: true }))).toBeUndefined();
    expect(wayOf(key("x"))).toBeUndefined();
  });

  it("go from row to row across groups, stop at a folded group and at what loads more, and end at the last", () => {
    page(`<div class="issue-list"><section class="issue-group"><button class="group-toggle" id="open"></button><ul>${row("a")}${row("b")}</ul></section>
      <section class="issue-group" data-folded><button class="group-toggle" id="folded"></button></section>
      <section class="issue-group"><button class="group-toggle" id="empty"></button></section></div><button data-load-more id="more"></button>`);
    document.getElementById("a")?.focus();
    const seen = [];
    while (press("ArrowDown")) seen.push(at());
    expect(seen).toEqual(["b", "folded", "more"]);
    const back = [];
    while (press("k")) back.push(at());
    expect(back).toEqual(["folded", "b", "a"]);
    // From a group's own button to the row under it.
    document.getElementById("open")?.focus();
    press("j");
    expect(at()).toBe("a");
  });

  it("keep to the control the focus is on, and go through a row's values", () => {
    const value = (id: string) => `<button data-edit="due" id="${id}-due"></button>`;
    page(`<div class="issue-list"><ul>${row("a", value("a"))}${row("b", value("b"))}${row("c")}</ul></div>`);
    document.getElementById("a")?.focus();
    press("ArrowRight");
    expect(at()).toBe("a-due");
    expect(press("ArrowRight")).toBe(false);
    press("ArrowDown");
    expect(at()).toBe("b-due");
    press("ArrowDown");
    expect(at()).toBe("c");
    document.getElementById("a-check")?.focus();
    press("j");
    expect(at()).toBe("b-check");
  });

  it("work on a row's checkbox, where other shortcuts do not, and in no field", () => {
    page(`<div class="issue-list"><ul>${row("a")}</ul></div><input id="field"><input type="radio" id="radio">`);
    const check = document.getElementById("a-check");
    expect(busy(check, true)).toBe(false);
    expect(busy(check)).toBe(true);
    for (const id of ["field", "radio"]) expect(busy(document.getElementById(id), true)).toBe(true);
  });

  it("leave the arrows to the page from elsewhere, where J goes to the list", () => {
    page(`<div class="issue-list"><ul>${row("a")}</ul></div>`);
    document.getElementById("tool")?.focus();
    expect(press("ArrowDown")).toBe(false);
    expect(press("l")).toBe(false);
    expect(press("j")).toBe(true);
    expect(at()).toBe("a");
  });

  it("go from lane to lane past an empty one", () => {
    const lane = (...cards: string[]) => `<section class="column"><ol class="cards">${cards.map((id) => `<li class="card" data-issue="${id}"><a class="card-link" id="${id}" href="#"></a><button id="${id}-button"></button></li>`).join("")}</ol></section>`;
    page(`<div class="board" tabindex="0">${lane("a", "b")}${lane()}${lane("c")}</div>`);
    document.getElementById("a-button")?.focus();
    press("ArrowDown");
    expect(at()).toBe("b");
    press("l");
    expect(at()).toBe("c");
    expect(press("ArrowRight")).toBe(false);
    press("h");
    expect(at()).toBe("a");
    document.querySelector<HTMLElement>(".board")?.focus();
    expect(press("ArrowDown")).toBe(false);
  });

  it("find the neighbour in page order and the card at the same height", () => {
    page("<p id=one></p><p id=two><b id=in></b></p><p id=three></p>");
    const [one, two, three, inner] = ["one", "two", "three", "in"].map((id) => document.getElementById(id) as HTMLElement) as [HTMLElement, HTMLElement, HTMLElement, HTMLElement];
    expect(beyond([one, two, three], inner, "down")).toBe(three);
    expect(beyond([one, two, three], inner, "up")).toBe(one);
    expect(level([{ top: 0, bottom: 100 }, { top: 100, bottom: 140 }, { top: 140, bottom: 300 }], { top: 90, bottom: 160 })).toBe(1);
    expect(level([], { top: 0, bottom: 1 })).toBe(-1);
  });
});
