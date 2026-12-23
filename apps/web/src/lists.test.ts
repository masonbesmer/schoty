import { describe, expect, it } from "vitest";
import { childrenFirst, readPages } from "./lists.ts";

/** A sorted list served two at a time, the cursor being the last item read. */
const server = (items: number[]) => async (cursor: string | undefined) => {
  const rest = items.filter((item) => cursor === undefined || item > Number(cursor));
  return Promise.resolve({ items: rest.slice(0, 2), ...(rest.length > 2 && { nextCursor: String(rest[1]) }) });
};
const read = async (items: number[], wanted: () => number) => (await readPages(wanted, server(items))).map((page) => page.items);

describe("pages read again", () => {
  it("leave nothing out between two pages when an item comes in before them", async () => {
    expect(await read([2, 3, 4, 5], () => 2)).toEqual([[2, 3], [4, 5]]);
    expect(await read([1, 2, 3, 4, 5], () => 2)).toEqual([[1, 2], [3, 4]]);
    expect(await read([2], () => 3)).toEqual([[2]]);
  });
  it("take in a page asked for while they are read", async () => {
    let wanted = 1;
    const pages = readPages(() => wanted, server([1, 2, 3, 4, 5]));
    wanted = 2;
    expect((await pages).map((page) => page.items)).toEqual([[1, 2], [3, 4]]);
  });
});

it("puts every sub-issue before its parent, whatever the order they were picked in", () => {
  const issues = [{ id: "epic" }, { id: "task", parentId: "epic" }, { id: "alone", parentId: "elsewhere" }, { id: "sub", parentId: "task" }];
  expect(childrenFirst(issues).map((issue) => issue.id)).toEqual(["sub", "task", "epic", "alone"]);
});
