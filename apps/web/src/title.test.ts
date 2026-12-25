import { expect, test } from "vitest";
import { movedOn } from "./title.ts";

test("the page a tab loaded is not said, also when its name gets more precise", () => {
  const elsewhere = movedOn();
  expect(elsewhere("", "/")).toBe(false);
  expect(elsewhere("Dashboard", "/?page=dashboards&item=1")).toBe(false);
  expect(elsewhere("Delivery", "/?page=dashboards&item=1")).toBe(false);
});

test("a page the person went to is said, and so is the first one when they come back to it", () => {
  const elsewhere = movedOn();
  elsewhere("Board", "/?project=1");
  expect(elsewhere("Inbox", "/?page=inbox")).toBe(true);
  expect(elsewhere("", "/?page=agents")).toBe(false);
  expect(elsewhere("Board", "/?project=1")).toBe(true);
});
