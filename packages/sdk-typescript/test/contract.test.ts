import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { createSchotyClient, type Issue, type IssuePatch } from "../src/index.ts";

const fixture = (name: string): unknown =>
  JSON.parse(readFileSync(new URL(`../../api-contract/fixtures/${name}`, import.meta.url), "utf8"));

describe("contract fixtures", () => {
  it("round-trips issue through the generated client unchanged", async () => {
    const body = fixture("issue.json");
    const client = createSchotyClient({
      baseUrl: "http://test/api/v4",
      fetch: async (req: Request) => {
        expect(new URL(req.url).pathname).toBe(
          "/api/v4/workspaces/7c1d2b40-0000-4000-8000-000000000001/issues/0b8f6c9e-3a51-4f7e-9d0c-2f4a1b6e8c11",
        );
        return new Response(JSON.stringify(body), { headers: { "content-type": "application/json", etag: '"17"' } });
      },
    });
    const { data, response } = await client.GET("/workspaces/{workspace}/issues/{issue}", {
      params: { path: { workspace: "7c1d2b40-0000-4000-8000-000000000001", issue: "0b8f6c9e-3a51-4f7e-9d0c-2f4a1b6e8c11" } },
    });
    const issue: Issue | undefined = data;
    expect(issue).toEqual(body);
    expect(issue?.dueDate).toBeNull();
    expect(response.headers.get("etag")).toBe('"17"');
  });

  it("sends If-Match and null-wrapper patch exactly", async () => {
    const patch: IssuePatch = { title: "Board drag keeps rank", dueDate: { value: null }, parentId: { value: null } };
    expect(patch).toEqual(fixture("issue-patch.json"));
    const client = createSchotyClient({
      baseUrl: "http://test/api/v4",
      fetch: async (req: Request) => {
        expect(req.method).toBe("PATCH");
        expect(req.headers.get("if-match")).toBe('"17"');
        expect(await req.json()).toEqual(patch);
        return new Response(JSON.stringify(fixture("issue.json")), { headers: { "content-type": "application/json" } });
      },
    });
    const { error } = await client.PATCH("/workspaces/{workspace}/issues/{issue}", {
      params: { path: { workspace: "o", issue: "i" }, header: { "If-Match": '"17"' } },
      body: patch,
    });
    expect(error).toBeUndefined();
  });

  it("moves an issue with version and retry headers and preserves an empty label replacement", async () => {
    const projectId = "d2c6092c-b7f4-4634-b431-bc8214c4aa1b";
    const client = createSchotyClient({
      baseUrl: "http://test/api/v4",
      fetch: async (req: Request) => {
        expect(new URL(req.url).pathname).toBe("/api/v4/workspaces/o/issues/i/move");
        expect(req.headers.get("if-match")).toBe('"16"');
        expect(req.headers.get("idempotency-key")).toBe("move-issue-1");
        expect(await req.json()).toEqual({ projectId, labelIds: [] });
        return Response.json(fixture("issue.json"), { headers: { etag: '"17"' } });
      },
    });
    const { data, response } = await client.POST("/workspaces/{workspace}/issues/{issue}/move", {
      params: { path: { workspace: "o", issue: "i" }, header: { "If-Match": '"16"', "Idempotency-Key": "move-issue-1" } },
      body: { projectId, labelIds: [] },
    });
    expect(data?.projectId).toBe(projectId);
    expect(response.headers.get("etag")).toBe('"17"');
  });

  it("renames a workspace with a strong ETag and returns the caller's role", async () => {
    const id = "7c1d2b40-0000-4000-8000-000000000001";
    const workspace = { id, slug: "workspace", name: "Renamed", role: "owner", version: 17 };
    const client = createSchotyClient({
      baseUrl: "http://test/api/v4",
      fetch: async (req: Request) => {
        expect(new URL(req.url).pathname).toBe(`/api/v4/workspaces/${id}`);
        expect(req.headers.get("if-match")).toBe('"16"');
        expect(await req.json()).toEqual({ name: workspace.name });
        return Response.json(workspace, { headers: { etag: '"17"' } });
      },
    });
    const { data, response } = await client.PATCH("/workspaces/{workspace}", {
      params: { path: { workspace: id }, header: { "If-Match": '"16"' } },
      body: { name: workspace.name },
    });
    expect(data).toEqual(workspace);
    expect(response.headers.get("etag")).toBe('"17"');
  });

  it("accepts a scoped invitation with a token-only body and an existing session", async () => {
    const workspaceId = "7c1d2b40-0000-4000-8000-000000000001";
    const token = "a".repeat(43);
    const client = createSchotyClient({
      baseUrl: "http://test/api/v4",
      fetch: async (req: Request) => {
        expect(new URL(req.url).pathname).toBe(`/api/v4/workspaces/${workspaceId}/invites/redeem`);
        expect(await req.json()).toEqual({ token });
        return Response.json({ workspaceId, role: "guest" }, { status: 201 });
      },
    });
    const { data, response } = await client.POST("/workspaces/{workspace}/invites/redeem", {
      params: { path: { workspace: workspaceId } },
      body: { token },
    });
    expect(data).toEqual({ workspaceId, role: "guest" });
    expect(response.headers.get("set-cookie")).toBeNull();
  });

  it("sends a versioned project grant to a person", async () => {
    const workspace = "7c1d2b40-0000-4000-8000-000000000001";
    const project = "7c1d2b40-0000-4000-8000-000000000002";
    const userId = "7c1d2b40-0000-4000-8000-000000000003";
    const grant = { id: "7c1d2b40-0000-4000-8000-000000000004", userId, role: "viewer" };
    const client = createSchotyClient({
      baseUrl: "http://test/api/v4",
      fetch: async (req: Request) => {
        expect(new URL(req.url).pathname).toBe(`/api/v4/workspaces/${workspace}/projects/${project}/grants`);
        expect(req.headers.get("if-match")).toBe('"4"');
        expect(await req.json()).toEqual({ userId, role: "viewer" });
        return Response.json(grant, { status: 201, headers: { etag: '"5"' } });
      },
    });
    const { data, response } = await client.POST("/workspaces/{workspace}/projects/{project}/grants", {
      params: { path: { workspace, project }, header: { "If-Match": '"4"' } },
      body: { userId, role: "viewer" },
    });
    expect(data).toEqual(grant);
    expect(response.headers.get("etag")).toBe('"5"');
  });
});

it("reads a recursive workflow validator through the generated client", async () => {
  const flow = fixture("workflow.json");
  const client = createSchotyClient({
    baseUrl: "http://test/api/v4",
    fetch: async (req: Request) => {
      expect(new URL(req.url).pathname).toBe("/api/v4/workspaces/o/workflows/flow");
      return Response.json(flow, { headers: { etag: '"4"' } });
    },
  });
  const { data, response } = await client.GET("/workspaces/{workspace}/workflows/{workflow}", {
    params: { path: { workspace: "o", workflow: "flow" } },
  });
  expect(data).toEqual(flow);
  expect(data?.draft?.transitions[0]?.validator?.rules?.[1]?.value?.boolean).toBe(true);
  expect(response.headers.get("etag")).toBe('"4"');
});

it("preserves rich comment content through the generated client", async () => {
  const comment = fixture("comment.json");
  const client = createSchotyClient({
    baseUrl: "http://test/api/v4",
    fetch: async () => Response.json({ items: [comment] }),
  });
  const result = await client.GET("/workspaces/{workspace}/issues/{issue}/comments", {
    params: { path: { workspace: "o", issue: "i" } },
  });
  expect(result.data?.items).toEqual([comment]);
  expect(result.data?.items[0]?.authorName).toBe("Sam");
});

it("reads issues referencing an issue through the generated client", async () => {
  const body = fixture("referenced-by.json");
  const client = createSchotyClient({
    baseUrl: "http://test/api/v4",
    fetch: async (req: Request) => {
      const url = new URL(req.url);
      expect(url.pathname).toBe("/api/v4/workspaces/o/issues/i/referenced-by");
      expect(url.searchParams.get("limit")).toBe("2");
      return Response.json(body);
    },
  });
  const { data } = await client.GET("/workspaces/{workspace}/issues/{issue}/referenced-by", {
    params: { path: { workspace: "o", issue: "i" }, query: { limit: 2 } },
  });
  expect(data).toEqual(body);
  expect(data?.items.map((item) => item.source)).toEqual(["comment", "description"]);
  expect(data?.items[0]?.statusCategory).toBe("active");
});

it("reads checklist progress on an issue", () => {
  const issue = fixture("issue.json") as Issue;
  expect(issue.checklist).toEqual({ total: 1, done: 1 });
  expect(issue.blocked).toBe(true);
});

it("reads saved view permissions and a recursive query through the generated client", async () => {
  const view = fixture("saved-view.json");
  const client = createSchotyClient({
    baseUrl: "http://test/api/v4",
    fetch: async (req: Request) => {
      expect(new URL(req.url).pathname).toBe("/api/v4/workspaces/o/views/v");
      return Response.json(view, { headers: { etag: '"4"' } });
    },
  });
  const { data, response } = await client.GET("/workspaces/{workspace}/views/{view}", {
    params: { path: { workspace: "o", view: "v" } },
  });
  expect(data).toEqual(view);
  expect(data?.query?.filter?.children?.[1]?.value).toBe("2.5");
  expect(data?.display.background).toBe("dawn");
  expect(data?.display.grouping).toBe("field");
  expect(data?.display.groupFieldId).toBe("00000000-0000-7000-8000-000000000005");
  expect(data?.display.cardFields).toEqual(["labels", "blocked"]);
  expect(response.headers.get("etag")).toBe('"4"');
});

it("uploads a board background image and reads the view through the generated client", async () => {
  const view = fixture("saved-view-background-image.json");
  const client = createSchotyClient({
    baseUrl: "http://test/api/v4",
    fetch: async (req: Request) => {
      expect(req.method).toBe("POST");
      expect(new URL(req.url).pathname).toBe("/api/v4/workspaces/o/views/v/background-image");
      expect(req.headers.get("if-match")).toBe('"4"');
      expect(req.headers.get("content-type")).toMatch(/^multipart\/form-data; boundary=/);
      const file = (await req.formData()).get("file");
      expect(file instanceof Blob && file.size).toBe(3);
      return Response.json(view, { headers: { etag: '"5"' } });
    },
  });
  const form = new FormData();
  form.append("file", new Blob([new Uint8Array([1, 2, 3])]), "board.png");
  const { data, response } = await client.POST("/workspaces/{workspace}/views/{view}/background-image", {
    params: { path: { workspace: "o", view: "v" }, header: { "If-Match": '"4"' } }, body: { file: "" }, bodySerializer: () => form,
  });
  expect(data).toEqual(view);
  expect(data?.display.backgroundImage).toBe("00000000-0000-7000-8000-000000000006");
  expect(data?.display.background).toBeUndefined();
  expect(response.headers.get("etag")).toBe('"5"');
});

it("sends accent and time zone changes and reads preferences through the generated client", async () => {
  const body = fixture("preferences.json");
  const client = createSchotyClient({
    baseUrl: "http://test/api/v4",
    fetch: async (req: Request) => {
      expect(req.method).toBe("PATCH");
      expect(new URL(req.url).pathname).toBe("/api/v4/me/preferences");
      expect(await req.json()).toEqual(body);
      return Response.json(body);
    },
  });
  const { data } = await client.PATCH("/me/preferences", { body: { accent: "graphite", timeZone: "Europe/Berlin" } });
  expect(data).toEqual(body);
  expect(data?.timeZone).toBe("Europe/Berlin");
});

it("reads assignable users through the generated client", async () => {
  const body = fixture("assignable-users.json");
  const client = createSchotyClient({
    baseUrl: "http://test/api/v4",
    fetch: async (req: Request) => {
      expect(new URL(req.url).pathname).toBe("/api/v4/workspaces/o/projects/p/assignable-users");
      return Response.json(body);
    },
  });
  const { data } = await client.GET("/workspaces/{workspace}/projects/{project}/assignable-users", { params: { path: { workspace: "o", project: "p" } } });
  expect(data).toEqual(body);
  expect(data?.items[1]?.displayName).toBe("Kim Ode");
});

it("reads board columns and mappings through the generated client", async () => {
  const board = fixture("board-columns.json");
  const client = createSchotyClient({
    baseUrl: "http://test/api/v4",
    fetch: async (req: Request) => {
      expect(new URL(req.url).pathname).toBe("/api/v4/workspaces/o/views/v/columns");
      return Response.json(board, { headers: { etag: '"3"' } });
    },
  });
  const { data } = await client.GET("/workspaces/{workspace}/views/{view}/columns", {
    params: { path: { workspace: "o", view: "v" } },
  });
  expect(data).toEqual(board);
  expect(data?.columns[0]?.mappings[0]?.default).toBe(true);
});

it("sends a JSON filter to the schedule and reads a reschedule preview through the generated client", async () => {
  const filter = { kind: "project", id: "d2c6092c-b7f4-4634-b431-bc8214c4aa1b" } as const;
  const plan = fixture("reschedule-preview.json");
  const client = createSchotyClient({
    baseUrl: "http://test/api/v4",
    fetch: async (req: Request) => {
      const url = new URL(req.url);
      if (url.pathname.endsWith("/schedule")) {
        expect(url.searchParams.get("from")).toBe("2027-01-01");
        expect(JSON.parse(url.searchParams.get("filter") ?? "")).toEqual(filter);
        return Response.json({ from: "2027-01-01", to: "2027-01-31", issues: [], milestones: [], dependencies: [], truncated: false, milestonesTruncated: false, filterRedacted: false });
      }
      expect(url.pathname).toBe("/api/v4/workspaces/o/issues/i/reschedule-preview");
      expect(await req.json()).toEqual({ dueDate: "2027-01-10" });
      return Response.json(plan);
    },
  });
  const schedule = await client.GET("/workspaces/{workspace}/schedule", {
    params: { path: { workspace: "o" }, query: { from: "2027-01-01", to: "2027-01-31", filter: JSON.stringify(filter) } },
  });
  expect(schedule.data?.truncated).toBe(false);
  const { data } = await client.POST("/workspaces/{workspace}/issues/{issue}/reschedule-preview", {
    params: { path: { workspace: "o", issue: "i" } },
    body: { dueDate: "2027-01-10" },
  });
  expect(data).toEqual(plan);
  expect(data?.conflicts[0]?.reason).toBe("other_project");
});

it("reads dashboard data with a forbidden widget through the generated client", async () => {
  const body = fixture("dashboard-data.json");
  const client = createSchotyClient({
    baseUrl: "http://test/api/v4",
    fetch: async (req: Request) => {
      const url = new URL(req.url);
      expect(url.pathname).toBe("/api/v4/workspaces/o/dashboards/d/data");
      expect(url.searchParams.get("timeZone")).toBe("Europe/Berlin");
      return Response.json(body);
    },
  });
  const { data } = await client.GET("/workspaces/{workspace}/dashboards/{dashboard}/data", {
    params: { path: { workspace: "o", dashboard: "d" }, query: { timeZone: "Europe/Berlin" } },
  });
  expect(data).toEqual(body);
  expect(data?.widgets[0]).toEqual({ kind: "view_list", status: "forbidden" });
  expect(data?.widgets[1]?.count?.groups?.[0]).toEqual({ key: "high", count: 2 });
  expect(data?.widgets[5]).toEqual({ kind: "view_count", status: "error", reason: "invalid_filter" });
});

it("registers and removes a push device with the token in the body, not the URL", async () => {
  const body = fixture("push-token.json") as { token: string; environment: "sandbox" | "production"; topic: string };
  const seen: string[] = [];
  const client = createSchotyClient({
    baseUrl: "http://test/api/v4",
    fetch: async (req: Request) => {
      expect(new URL(req.url).pathname).toBe("/api/v4/workspaces/o/me/push-devices");
      seen.push(req.method);
      expect(await req.json()).toEqual(req.method === "POST" ? body : { token: body.token });
      return new Response(null, { status: 204 });
    },
  });
  await client.POST("/workspaces/{workspace}/me/push-devices", { params: { path: { workspace: "o" } }, body });
  await client.DELETE("/workspaces/{workspace}/me/push-devices", { params: { path: { workspace: "o" } }, body: { token: body.token } });
  expect(seen).toEqual(["POST", "DELETE"]);
});

it("reads a public board through the generated client", async () => {
  const body = fixture("public-board.json");
  const client = createSchotyClient({
    baseUrl: "http://test/api/v4",
    fetch: async (req: Request) => {
      expect(new URL(req.url).pathname).toBe("/api/v4/public/boards/t0k");
      return Response.json(body);
    },
  });
  const { data } = await client.GET("/public/boards/{token}", { params: { path: { token: "t0k" } } });
  expect(data).toEqual(body);
  expect(data?.issues[0]?.status?.name).toBe("In progress");
  expect(data?.issues[1]?.dueDate).toBeUndefined();
});

it("reads a plugin install's own view through the generated client", async () => {
  const body = fixture("plugin-self.json");
  const client = createSchotyClient({
    baseUrl: "http://test/api/v4",
    fetch: async (req: Request) => {
      expect(new URL(req.url).pathname).toBe("/api/v4/workspaces/0193a1b2-0000-7000-8000-00000000000a/plugins/self");
      return Response.json(body);
    },
  });
  const { data } = await client.GET("/workspaces/{workspace}/plugins/self", { params: { path: { workspace: "0193a1b2-0000-7000-8000-00000000000a" } } });
  expect(data).toEqual(body);
  expect(data?.manifest.configSchema.properties.tone?.enum).toEqual(["formal", "casual"]);
  expect(data?.manifest.links[0]?.url).toContain("{issue}");
  expect(data?.grant).toBe("contributor");
});
