import { describe, expect, it } from "vitest";
import { withCard, withoutCard } from "./boardMoves.ts";

const card = (id: string) => ({ id });
const column = (...pages: string[][]) => ({ pages: pages.map((items) => ({ items: items.map(card), total: pages.flat().length })), pageParams: pages.map(() => undefined) });
const ids = (data: { pages: { items: { id: string }[] }[] }) => data.pages.map((page) => page.items.map((item) => item.id).join(""));
const totals = (data: { pages: { total: number }[] }) => data.pages.map((page) => page.total);

describe("withoutCard", () => {
  it("takes the card out of its page and counts one less on every page", () => {
    const next = withoutCard(column(["a", "b"], ["c"]), "b");
    expect(ids(next)).toEqual(["a", "c"]);
    expect(totals(next)).toEqual([2, 2]);
  });
  it("leaves a column that does not hold the card as it is", () => {
    const old = column(["a"]);
    expect(withoutCard(old, "x")).toBe(old);
  });
});

describe("withCard", () => {
  it("puts the card after the named previous card", () => {
    const next = withCard(column(["a", "b"], ["c"]), card("x"), { previousId: "a", nextId: "b" });
    expect(ids(next)).toEqual(["axb", "c"]);
    expect(totals(next)).toEqual([4, 4]);
  });
  it("puts it after a previous card that ends a page, not at the start of every page", () => {
    expect(ids(withCard(column(["a", "b"], ["c"]), card("x"), { previousId: "b" }))).toEqual(["abx", "c"]);
  });
  it("puts it before the next card when the previous one is not named or not loaded", () => {
    expect(ids(withCard(column(["a", "b"]), card("x"), { nextId: "a" }))).toEqual(["xab"]);
    expect(ids(withCard(column(["a"], ["b", "c"]), card("x"), { previousId: "gone", nextId: "c" }))).toEqual(["a", "bxc"]);
  });
  it("puts it at the end of what is loaded without a neighbour, also in an empty column", () => {
    expect(ids(withCard(column(["a"], ["b"]), card("x")))).toEqual(["a", "bx"]);
    const empty = withCard(column([]), card("x"));
    expect(ids(empty)).toEqual(["x"]);
    expect(totals(empty)).toEqual([1]);
  });
  it("moves a card the column already holds (a reorder) and keeps the count", () => {
    const next = withCard(column(["a", "b", "c"]), card("a"), { previousId: "c" });
    expect(ids(next)).toEqual(["bca"]);
    expect(totals(next)).toEqual([3]);
  });
  it("replaces the old copy with the answered one", () => {
    const renamed: { id: string } = { id: "a" };
    const next = withCard(column(["a", "b"]), renamed, { nextId: "b" });
    expect(next.pages[0]?.items[0]).toBe(renamed);
  });
});
