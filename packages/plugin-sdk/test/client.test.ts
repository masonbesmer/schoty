import { readFileSync } from "node:fs";
import { afterEach, expect, it, vi } from "vitest";
import { createPluginClient } from "../src/index.ts";

afterEach(() => vi.unstubAllGlobals());

it("calls the API with the install token, without cookies", async () => {
  const self = readFileSync(new URL("../../api-contract/fixtures/plugin-self.json", import.meta.url), "utf8");
  const requests: Request[] = [];
  vi.stubGlobal("fetch", (request: Request) => {
    requests.push(request);
    return Promise.resolve(new Response(self, { headers: { "Content-Type": "application/json" } }));
  });
  const client = createPluginClient({ baseUrl: "https://schoty.example/", token: "schoty_pat_test" });
  const { data } = await client.GET("/workspaces/{workspace}/plugins/self", { params: { path: { workspace: "0193a1b2-0000-7000-8000-00000000000a" } } });
  expect(data?.manifest.id).toBe("dev.schoty.hello");
  expect(requests[0]?.url).toBe("https://schoty.example/api/v2/workspaces/0193a1b2-0000-7000-8000-00000000000a/plugins/self");
  expect(requests[0]?.headers.get("Authorization")).toBe("Bearer schoty_pat_test");
  expect(requests[0]?.credentials).toBe("omit");
});
