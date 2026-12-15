import { describe, expect, it } from "vitest";
import { describeClient, signInMethod } from "./sessions.ts";

describe("describeClient", () => {
  it("names common browsers and systems (A01-8)", () => {
    expect(describeClient("Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0.0.0 Safari/537.36")).toBe("Chrome on Windows");
    expect(describeClient("Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0.0.0 Safari/537.36 Edg/143.0.0.0")).toBe("Edge on Windows");
    expect(describeClient("Mozilla/5.0 (X11; Linux x86_64; rv:146.0) Gecko/20100101 Firefox/146.0")).toBe("Firefox on Linux");
    expect(describeClient("Mozilla/5.0 (Macintosh; Intel Mac OS X 15_6) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.1 Safari/605.1.15")).toBe("Safari on macOS");
    expect(describeClient("Mozilla/5.0 (iPhone; CPU iPhone OS 26_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.1 Mobile/15E148 Safari/604.1")).toBe("Safari on iOS");
    expect(describeClient("Mozilla/5.0 (Linux; Android 16) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0 Mobile Safari/537.36")).toBe("Chrome on Android");
  });

  it("falls back to a tool's own name, or Browser", () => {
    expect(describeClient("curl/8.11.1")).toBe("curl");
    expect(describeClient("python-requests/2.32")).toBe("python-requests");
    expect(describeClient("")).toBe("Browser");
  });
});

describe("signInMethod", () => {
  it("names every method the server records (A02-9)", () => {
    for (const method of ["password", "passkey", "totp", "recovery_code", "oidc", "invite", "setup"]) expect(signInMethod[method]).toBeTruthy();
    expect(signInMethod["recovery_code"]).toBe("recovery code");
  });
});
