import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { DRAWER_QUERY } from "./drawer.ts";

describe("navigator drawer range", () => {
  it("is the same in the script and in both style sheets", () => {
    for (const file of ["./css/navigator.css", "./styles.css"]) {
      expect(readFileSync(new URL(file, import.meta.url), "utf8")).toContain(`@media ${DRAWER_QUERY} {`);
    }
  });
});
