import { describe, expect, it } from "vitest";
import { fileName } from "./IssueLinks.tsx";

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
