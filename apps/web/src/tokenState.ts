import type { components } from "@schoty/sdk";

type Token = Pick<components["schemas"]["APIToken"], "revokedAt" | "expiresAt">;
type Scope = components["schemas"]["APITokenScope"];

/** Whether a token still works: not revoked and not past its expiry. */
export const inUse = (token: Token, now = new Date()) => !token.revokedAt && !(token.expiresAt && new Date(token.expiresAt) <= now);

/** How many tokens no longer work, and in what way: "revoked", "expired" or both. */
export function oldTokens(tokens: readonly Token[], now = new Date()): { count: number; what: string } {
  const old = tokens.filter((token) => !inUse(token, now));
  const revoked = old.filter((token) => token.revokedAt).length;
  return { count: old.length, what: revoked === old.length ? "revoked" : revoked === 0 ? "expired" : "revoked and expired" };
}

/**
 * What a token is usually for, and the scopes that needs (Laws of UX: Hick's law, choice overload, Tesler's law): picking the
 * purpose sets the scopes, which can then still be changed one by one. Read only is the safe default and the recommended one.
 */
export const tokenPresets: readonly { id: string; title: string; summary: string; scopes: readonly Scope[] }[] = [
  { id: "read", title: "Read only", summary: "Reports, dashboards and exports that only look.", scopes: ["issues:read"] },
  { id: "write", title: "Read and write", summary: "Scripts that create or update issues.", scopes: ["issues:read", "issues:write"] },
  { id: "mcp", title: "AI assistant (MCP)", summary: "Claude Code or another MCP client.", scopes: ["mcp", "issues:read", "issues:write"] },
  { id: "agent", title: "Agent adapter", summary: "Runs coding agents for the workspace.", scopes: ["agent"] },
];

/** The purpose these scopes are exactly, or "custom". */
export function presetOf(scopes: readonly Scope[]): string {
  const picked = new Set(scopes);
  return tokenPresets.find((preset) => preset.scopes.length === picked.size && preset.scopes.every((scope) => picked.has(scope)))?.id ?? "custom";
}
