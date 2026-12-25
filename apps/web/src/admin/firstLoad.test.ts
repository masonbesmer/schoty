import { expect, test } from "vitest";
import { stillLoading } from "./firstLoad.ts";

const loading = { isLoading: true, failureCount: 0 }, loaded = { isLoading: false, failureCount: 0 }, retrying = { isLoading: true, failureCount: 1 };

test("a page waits for every first answer, but not for a request that failed and is tried again", () => {
  expect(stillLoading([loaded, loading])).toBe(true);
  expect(stillLoading([loaded, loaded])).toBe(false);
  expect(stillLoading([loaded, retrying])).toBe(false);
  expect(stillLoading([])).toBe(false);
});
