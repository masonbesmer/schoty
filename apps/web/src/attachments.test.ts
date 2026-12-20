import { describe, expect, it } from "vitest";
import { fileName, imageSource, inlineImage, settledVersion, tooLarge, trackSave } from "./IssueLinks.tsx";

describe("too large (A05-8)", () => {
  it("gives exact bytes where both sizes round alike", () => {
    expect(tooLarge("big.bin", 1_048_577, 1_048_576)).toBe("big.bin is 1,048,577 bytes; files can be at most 1,048,576 bytes (1 MB).");
    expect(tooLarge("big.bin", 3 << 20, 1 << 20)).toBe("big.bin is 3 MB; files can be at most 1 MB.");
  });
});

describe("attachment names as shown (A05-6)", () => {
  it("drops text-direction controls so a name reads in its real order", () => {
    expect(fileName("‮gnp.exe")).toBe("gnp.exe");
    expect(fileName("a⁦b⁩‎c‏؜.txt")).toBe("abc.txt");
  });
  it("keeps other names as they are", () => {
    expect(fileName("отчёт 📄 (v2).pdf")).toBe("отчёт 📄 (v2).pdf");
    expect(fileName("שלום.txt")).toBe("שלום.txt");
  });
});

describe("images in the issue's text (ADR 0108)", () => {
  const source = imageSource("w1", "i1");
  it("loads an attachment image inline from this origin", () => {
    expect(source("schoty-attachment:0b8f6c9e-3a51-4f7e-9d0c-2f4a1b6e8c11"))
      .toBe("/api/v2/workspaces/w1/issues/i1/attachments/0b8f6c9e-3a51-4f7e-9d0c-2f4a1b6e8c11/content?inline=true");
  });
  it("fetches nothing else (A05-11)", () => {
    expect(source("https://example.test/a.png")).toBeUndefined();
    expect(source("schoty-attachment:../../x")).toBeUndefined();
  });
  it("shows thumbnails for the types the server serves inline only (A17-20)", () => {
    expect(["image/png", "image/jpeg", "image/gif"].every(inlineImage)).toBe(true);
    expect(inlineImage("image/svg+xml")).toBe(false);
    expect(inlineImage(undefined)).toBe(false);
  });
});

describe("an upload while the description saves (A05-15)", () => {
  it("waits for this tab's save and sends the version it made", async () => {
    let done: (value: unknown) => void = () => undefined;
    trackSave("issue-a", new Promise((resolve) => { done = resolve; }));
    const version = settledVersion({ id: "issue-a", version: 2 });
    done({ saved: { version: 3 } });
    expect(await version).toBe(3);
  });
  it("keeps a newer version it was given, and a failed save changes nothing", async () => {
    trackSave("issue-b", Promise.resolve({ saved: { version: 3 } }));
    expect(await settledVersion({ id: "issue-b", version: 5 })).toBe(5);
    trackSave("issue-c", Promise.reject(new Error("refused")));
    expect(await settledVersion({ id: "issue-c", version: 2 })).toBe(2);
    expect(await settledVersion({ id: "issue-d", version: 7 })).toBe(7);
  });
});
