import { describe, expect, it } from "vitest";
import { binarySize, share } from "./Export.tsx";

describe("storage in words (QA P24-012)", () => {
  it("uses the largest unit that fits, without a needless decimal", () => {
    expect([0, 512, 1536, 4.3 * 1048576, 25 * 1048576, 1023.99 * 1048576, 2 * 1073741824].map(binarySize))
      .toEqual(["0 B", "512 B", "1.5 KiB", "4.3 MiB", "25 MiB", "1 GiB", "2 GiB"]);
  });
  it("never calls a used quota 0%", () => {
    expect([share(0, 100), share(4, 2000), share(1, 2), share(3, 2), share(0, 0)]).toEqual(["0%", "less than 1%", "50%", "150%", "0%"]);
  });
});
