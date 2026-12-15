import { describe, expect, it } from "vitest";
import { fileName, imageSource, inlineImage } from "./IssueLinks.tsx";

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
