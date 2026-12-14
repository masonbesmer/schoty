import { describe, expect, it } from "vitest";
import { spent } from "./durations.ts";

describe("spent", () => {
  it("counts whole days, hours or minutes", () => {
    expect(spent(21 * 86_400_000 + 5_000)).toBe("21 days");
    expect(spent(86_400_000)).toBe("1 day");
    expect(spent(3 * 3_600_000 + 59 * 60_000)).toBe("3 hours");
    expect(spent(57 * 60_000 + 30_000)).toBe("57 minutes");
    expect(spent(60_000)).toBe("1 minute");
    expect(spent(59_999)).toBe("less than a minute");
  });
});
