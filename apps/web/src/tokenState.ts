import type { components } from "@schoty/sdk";

type Token = Pick<components["schemas"]["APIToken"], "revokedAt" | "expiresAt">;

/** Whether a token still works: not revoked and not past its expiry. */
export const inUse = (token: Token, now = new Date()) => !token.revokedAt && !(token.expiresAt && new Date(token.expiresAt) <= now);

/** How many tokens no longer work, and in what way: "revoked", "expired" or both. */
export function oldTokens(tokens: readonly Token[], now = new Date()): { count: number; what: string } {
  const old = tokens.filter((token) => !inUse(token, now));
  const revoked = old.filter((token) => token.revokedAt).length;
  return { count: old.length, what: revoked === old.length ? "revoked" : revoked === 0 ? "expired" : "revoked and expired" };
}
