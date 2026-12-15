/** A short name for the client that opened a browser session, from its user agent (A01-8): "Firefox on Windows". */
export function describeClient(userAgent: string): string {
  const agent = userAgent.trim();
  if (!agent) return "Browser";
  const browser = /Edg(e|A|iOS)?\//u.test(agent) ? "Edge"
    : /OPR\/|Opera/u.test(agent) ? "Opera"
    : /Firefox\/|FxiOS\//u.test(agent) ? "Firefox"
    : /Chrome\/|CriOS\/|Chromium\//u.test(agent) ? "Chrome"
    : /Safari\//u.test(agent) && /Version\//u.test(agent) ? "Safari"
    : /^curl\//u.test(agent) ? "curl"
    : undefined;
  const system = /iPhone|iPad|iPod/u.test(agent) ? "iOS"
    : /Android/u.test(agent) ? "Android"
    : /Windows/u.test(agent) ? "Windows"
    : /Mac OS X|Macintosh/u.test(agent) ? "macOS"
    : /CrOS/u.test(agent) ? "ChromeOS"
    : /Linux/u.test(agent) ? "Linux"
    : undefined;
  if (browser && system) return `${browser} on ${system}`;
  if (browser ?? system) return browser ?? `Browser on ${system ?? ""}`;
  // Not a known browser (a script or tool): its own product name, shortened.
  return agent.split(/[\s/;(]/u)[0]?.slice(0, 40) || "Browser";
}

/** How the session signed in, in words. */
export const signInMethod: Record<string, string> = {
  password: "password", passkey: "passkey", totp: "password and authenticator code", recovery_code: "recovery code", oidc: "single sign-on",
  invite: "an invitation", setup: "the setup token",
};
