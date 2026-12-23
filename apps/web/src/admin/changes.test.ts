import { describe, expect, it } from "vitest";
import { changesOf, takeIn, type Draft } from "./changes.ts";

type Person = { name: string; status: string; admin: boolean };
const opened: Person = { name: "Ann", status: "active", admin: true };

describe("changes of a form without a version", () => {
  it("are only what the person changed", () => {
    expect(changesOf({ opened, value: opened })).toEqual({});
    expect(changesOf({ opened, value: { ...opened, name: "Anne" } })).toEqual({ name: "Anne" });
    expect(changesOf({ opened, value: { ...opened, admin: false } })).toEqual({ admin: false });
  });
  it("leave newer values of other fields alone", () => {
    const draft: Draft<Person> = { opened, value: { ...opened, name: "Anne" } };
    const next = takeIn(draft, { name: "Ann B", status: "disabled", admin: false });
    expect(next.value).toEqual({ name: "Anne", status: "disabled", admin: false });
    expect(changesOf(next)).toEqual({ name: "Anne" });
  });
  it("are gone once the stored value is the same", () => {
    expect(changesOf(takeIn({ opened, value: { ...opened, name: "Anne" } }, { ...opened, name: "Anne" }))).toEqual({});
  });
});
