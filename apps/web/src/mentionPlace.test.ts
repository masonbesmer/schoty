import { describe, expect, it } from "vitest";
import { besideLine } from "./mentionPlace.ts";

describe("besideLine", () => {
  const window = { top: 0, bottom: 900 };
  it("opens under the line when the list fits there, also with more room above", () => {
    expect(besideLine({ top: 600, bottom: 620 }, 231, window)).toEqual({ under: true, room: 268 });
  });
  it("opens above the line when it fits only there", () => {
    expect(besideLine({ top: 800, bottom: 820 }, 231, window)).toEqual({ under: false, room: 788 });
  });
  it("takes the larger side, with its height, where the list fits neither (R03b-10)", () => {
    expect(besideLine({ top: 184, bottom: 203 }, 231, { top: 0, bottom: 390 })).toEqual({ under: true, room: 175 });
    expect(besideLine({ top: 200, bottom: 220 }, 231, { top: 0, bottom: 390 })).toEqual({ under: false, room: 188 });
    expect(besideLine({ top: 2, bottom: 40 }, 231, { top: 0, bottom: 40 }).room).toBe(0);
  });
});
