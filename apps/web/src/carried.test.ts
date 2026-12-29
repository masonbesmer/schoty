import { expect, test } from "vitest";
import { carryNext, carryTo, readCarried, takeCarried } from "./carried.ts";

test("a flow that ends in a page load leaves its last words in the address, and the page takes them out", () => {
  const to = carryTo("/?workspace=w1", "workspace-joined", "Night City");
  expect(to).toBe("/?workspace=w1&notice=workspace-joined&about=Night+City");
  expect(readCarried(to)).toEqual({ text: "You joined Night City as an owner. Its audit log records that you joined.", rest: "/?workspace=w1" });
  expect(readCarried(carryTo("/", "workspace-deleted", "Acme"))).toEqual({ text: "Acme is deleted for everyone. Only an instance administrator can restore it.", rest: "/" });
});

test("only known keys are said; a name that is missing reads as the workspace", () => {
  expect(readCarried("/?notice=expired&about=x")).toEqual({ text: undefined, rest: "/?notice=expired&about=x" });
  expect(readCarried("/?workspace=w1")).toEqual({ text: undefined, rest: "/?workspace=w1" });
  expect(readCarried("/?notice=workspace-left").text).toBe("You left the workspace. Coming back needs a new invitation.");
  expect(readCarried("/?notice=workspace-deleted&about=%20").text).toMatch(/^The workspace is deleted/u);
});

test("a message carried to the next page is said once", () => {
  carryNext("workspace-left", "Acme");
  expect(takeCarried()).toBe("You left Acme. Coming back needs a new invitation.");
  expect(takeCarried()).toBeUndefined();
});
