import { describe, expect, it } from "vitest";
import { repositoryName } from "./repositoryName.ts";

describe("a repository typed or pasted any way (Laws of UX: Postel's law)", () => {
  it("takes owner/name as it is, trimmed", () => {
    expect(repositoryName("acme/widgets")).toBe("acme/widgets");
    expect(repositoryName("  acme/widgets  ")).toBe("acme/widgets");
    expect(repositoryName("group/sub/app")).toBe("group/sub/app");
  });
  it("reads it out of an address", () => {
    expect(repositoryName("https://github.com/acme/widgets")).toBe("acme/widgets");
    expect(repositoryName("https://github.com/acme/widgets.git")).toBe("acme/widgets");
    expect(repositoryName("https://github.com/acme/widgets/tree/main/src")).toBe("acme/widgets");
    expect(repositoryName("https://github.com/acme/widgets/pull/4")).toBe("acme/widgets");
    expect(repositoryName("https://gitlab.example.com/group/sub/app/-/merge_requests/3")).toBe("group/sub/app");
    expect(repositoryName("git@github.com:acme/widgets.git")).toBe("acme/widgets");
  });
  it("refuses what names no repository", () => {
    expect(repositoryName("widgets")).toBeUndefined();
    expect(repositoryName("")).toBeUndefined();
    expect(repositoryName("acme/wid gets")).toBeUndefined();
    expect(repositoryName("https://github.com/")).toBeUndefined();
  });
});
