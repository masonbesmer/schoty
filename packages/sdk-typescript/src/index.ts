import createClient, { type ClientOptions } from "openapi-fetch";
import type { components, paths } from "./schema.gen.ts";

export type { components, paths };
export type Issue = components["schemas"]["Issue"];
export type IssuePatch = components["schemas"]["IssuePatch"];
export type Problem = components["schemas"]["Problem"];
export type RichTextDoc = components["schemas"]["RichTextDoc"];

/** Typed API client. Browser auth is cookie-based; callers never pass bearer tokens from storage. */
export function createSchotyClient(options: ClientOptions = {}) {
  return createClient<paths>({ baseUrl: "/api/v1", credentials: "same-origin", ...options });
}
