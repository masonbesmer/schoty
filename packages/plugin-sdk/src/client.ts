import { createSchotyClient } from "@schoty/sdk";

export interface PluginClientOptions {
  /** The Schoty instance's base URL, e.g. https://schoty.example.com. */
  baseUrl: string;
  /** The install's API token (schoty_pat_…), shown once at install. */
  token: string;
}

/**
 * A typed API client (the generated @schoty/sdk) that authenticates with the install's
 * token. It reaches only the granted projects, through the manifest's scopes; no cookies.
 */
export function createPluginClient({ baseUrl, token }: PluginClientOptions) {
  return createSchotyClient({
    baseUrl: baseUrl.replace(/\/+$/, "") + "/api/v2",
    credentials: "omit",
    headers: { Authorization: `Bearer ${token}` },
  });
}
