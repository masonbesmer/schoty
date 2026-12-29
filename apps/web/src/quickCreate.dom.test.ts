// @vitest-environment jsdom
import { afterEach, expect, test } from "vitest";
import { closesOnBlur, focusPlace } from "./quickCreate.ts";

afterEach(() => { document.body.replaceChildren(); });

/** A composer whose type select owns a popup drawn outside the form (as a top-layer list may be), a toggle and another control. */
function page() {
  document.body.innerHTML = `
    <button data-opens-composer><span id="plus">+</span></button>
    <form id="composer"><button id="type" aria-controls="type-pop">Task</button><input id="title"></form>
    <div id="type-pop" popover><input id="filter"><ul><li id="row">Bug</li></ul></div>
    <a id="elsewhere" href="#">A row</a>`;
  const form = document.getElementById("composer");
  if (!form) throw new Error("no form");
  const at = (id: string) => document.getElementById(id);
  return { form, at };
}

test("focus in the composer's own popup counts as inside, though the popup is not in the form", () => {
  const { form, at } = page();
  expect(focusPlace(form, at("title"))).toBe("inside");
  expect(focusPlace(form, at("filter"))).toBe("inside");
  expect(focusPlace(form, at("row"))).toBe("inside");
  expect(focusPlace(form, at("plus"))).toBe("opener");
  expect(focusPlace(form, at("elsewhere"))).toBe("outside");
  expect(focusPlace(form, null)).toBe("away");
  expect(focusPlace(form, document.body)).toBe("away");
});

test("a popup owned by something else is not the composer's", () => {
  const { form, at } = page();
  at("type")?.removeAttribute("aria-controls");
  expect(focusPlace(form, at("filter"))).toBe("outside");
});

test("an empty composer closes when focus leaves it for the page, and only then", () => {
  const idle = { holds: false, busy: false, windowFocused: true };
  expect(closesOnBlur(idle, "outside")).toBe(true);
  expect(closesOnBlur(idle, "away")).toBe(true);
  expect(closesOnBlur(idle, "inside")).toBe(false);
  expect(closesOnBlur(idle, "opener")).toBe(false);
  // It holds a title, pasted lines or a refusal; it is at work; focus went to another window.
  expect(closesOnBlur({ ...idle, holds: true }, "outside")).toBe(false);
  expect(closesOnBlur({ ...idle, busy: true }, "outside")).toBe(false);
  expect(closesOnBlur({ ...idle, windowFocused: false }, "away")).toBe(false);
});
