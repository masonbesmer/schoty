# ADR 0002 — OpenAPI 3.1 portable subset
Status: accepted (2026-11-29). Evidence: P0-3 contract tests (`task test-contract`).

## Context
One OpenAPI document must generate Go (oapi-codegen v2.9.0, strict chi server + models), TypeScript (openapi-typescript 7.13.0 + openapi-fetch 0.17.0) and Swift (swift-openapi-generator 1.14.4) clients without hand edits.

## Findings (proved by shared fixtures `packages/api-contract/fixtures`)
| Construct | Go | TS | Swift |
|---|---|---|---|
| `type: [T, "null"]` | `nullable.Nullable[T]` (with `nullable-type: true`) | `T \| null` | `T?` |
| `format: uuid` / `date` | string / `openapi_types.Date` | string | String / String |
| `format: date-time` | `time.Time` | string | `Foundation.Date` |
| Recursive `$ref` (RichTextNode) | ok | ok | ok |
| `additionalProperties: true` | `map[string]any` | `Record<string, unknown>` | `OpenAPIObjectContainer` (round-trips nested unknown data) |
| Header params | ok | ok | **value is percent-encoded** (`"17"` → `%2217%22`) |

## Decision
- Stay on OpenAPI 3.1.0; no 3.0.3 fallback needed.
- **Absent vs null in PATCH**: Swift synthesized Codable omits `nil`, so a bare nullable property cannot express "set null". Nullable PATCH fields use a wrapper object (`NullableDateUpdate {value?}`): wrapper present = set; missing or null `value` = clear. Go/TS/Swift tests assert this.
- Response nullable fields stay `required` + nullable. Swift re-encoding drops explicit nulls; contract equivalence treats `null` ≡ absent for Swift re-encoding only. Servers never accept Swift-encoded responses.
- Swift clients must be built with `Client.schoty(...)`, which installs `EntityTagHeaderMiddleware` to restore literal `If-Match`/`If-None-Match` values. Generated code is not edited.
- Rich-text documents travel as typed `RichTextDoc`/`RichTextNode` with open `attrs`, so unknown node types survive all three clients.

## Consequences
Every new nullable PATCH field uses the wrapper pattern. Every new header parameter carrying quotes or reserved characters needs a Swift contract test.
