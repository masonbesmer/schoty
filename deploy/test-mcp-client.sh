#!/usr/bin/env bash
# External MCP client gate (V4-4, C06): a disposable Schoty, an issue and an mcp-scoped
# personal API token, then Claude Code as the MCP client lists the tools and reads the
# issue. The token lives only in 0600 files under a temporary directory that is removed.
# Needs Docker and a logged-in `claude` CLI; fails (never passes) without them.
set -euo pipefail
cd "$(dirname "$0")/.."
command -v claude >/dev/null || { echo "test-mcp-client: the claude CLI is not installed (https://docs.claude.com/en/docs/claude-code)" >&2; exit 1; }
claude auth status 2>/dev/null | python3 -c 'import json,sys; sys.exit(0 if json.load(sys.stdin).get("loggedIn") else 1)' ||
    { echo "test-mcp-client: claude is not logged in; run 'claude auth login'" >&2; exit 1; }

export COMPOSE_PROJECT_NAME=schoty-mcp SCHOTY_PORT="${SCHOTY_MCP_PORT:-18082}"
export SCHOTY_BASE_URL="http://localhost:$SCHOTY_PORT" SCHOTY_IMAGE="schoty-mcp:local"
mkdir -p .build
umask 077
export SCHOTY_SECRETS_DIR="$(mktemp -d "$PWD/.build/mcp-client.XXXXXXXX")"
work="$SCHOTY_SECRETS_DIR/client"
mkdir "$work"
dc() { docker compose -p "$COMPOSE_PROJECT_NAME" "$@"; }
cleanup() { status=$?; [ $status -ne 0 ] && dc logs --no-color --tail 40 app >&2 || true; dc down -v --remove-orphans >/dev/null 2>&1 || true; rm -rf "$SCHOTY_SECRETS_DIR"; exit $status; }
trap cleanup EXIT
./deploy/init-secrets.sh "$SCHOTY_SECRETS_DIR" >/dev/null
dc up -d --build --wait --wait-timeout 180 >&2

base="$SCHOTY_BASE_URL"
jar="$work/cookies"
api() { curl -fsS -b "$jar" -c "$jar" -H "Origin: $base" -H 'Content-Type: application/json' "$@"; }
setup="$(dc exec -T app /usr/local/bin/schoty admin setup-token | sed -n '2p')"
password="$(openssl rand -hex 24)"
printf '{"setupToken":"%s","email":"mcp@example.test","displayName":"MCP Operator","password":"%s"}' "$setup" "$password" |
    api -o /dev/null --data-binary @- "$base/api/v2/setup"
unset setup password
workspace="$(api "$base/api/v2/workspaces" | python3 -c 'import json,sys; print(json.load(sys.stdin)["items"][0]["id"])')"
project="$(api "$base/api/v2/workspaces/$workspace/projects" | python3 -c 'import json,sys; print(json.load(sys.stdin)["items"][0]["id"])')"
title="MCP client check $(openssl rand -hex 4)"
key="$(printf '{"projectId":"%s","title":"%s"}' "$project" "$title" |
    api -H 'Idempotency-Key: mcp-client-1' --data-binary @- "$base/api/v2/workspaces/$workspace/issues" | python3 -c 'import json,sys; print(json.load(sys.stdin)["key"])')"
api --data-binary '{"name":"claude-code","scopes":["mcp","issues:read"]}' "$base/api/v2/workspaces/$workspace/me/api-tokens" |
    python3 -c 'import json,sys; open(sys.argv[1], "w").write(json.load(sys.stdin)["secret"])' "$work/token"
python3 - "$work/token" "$base/mcp" > "$work/mcp.json" <<'EOF'
import json, sys
token = open(sys.argv[1]).read().strip()
print(json.dumps({"mcpServers": {"schoty": {"type": "http", "url": sys.argv[2], "headers": {"Authorization": "Bearer " + token}}}}))
EOF
rm "$work/token"

echo "== claude (${SCHOTY_MCP_CLIENT_MODEL:-haiku}) reads $key through MCP" >&2
claude -p "Use the schoty MCP server's get_issue tool to fetch issue $key and reply with only its title." \
    --model "${SCHOTY_MCP_CLIENT_MODEL:-haiku}" --mcp-config "$work/mcp.json" --strict-mcp-config \
    --allowedTools "mcp__schoty__get_issue" --output-format stream-json --verbose --max-turns 4 < /dev/null > "$work/out.jsonl"
python3 - "$work/out.jsonl" "$title" <<'EOF'
import json, sys
events = [json.loads(line) for line in open(sys.argv[1]) if line.strip()]
init = next(e for e in events if e.get("type") == "system" and e.get("subtype") == "init")
servers = {s["name"]: s["status"] for s in init.get("mcp_servers", [])}
tools = sorted(t for t in init.get("tools", []) if t.startswith("mcp__schoty__"))
want = ["add_comment", "claim_agent_run", "complete_agent_run", "create_issue", "get_issue", "heartbeat_agent_run",
        "list_agent_runs", "list_projects", "report_agent_run", "search_issues", "transition_issue", "update_issue"]
assert servers.get("schoty") == "connected", f"schoty MCP server: {servers}"
assert tools == ["mcp__schoty__" + t for t in want], f"tools listed: {tools}"
used = any(c.get("type") == "tool_use" and c.get("name") == "mcp__schoty__get_issue"
           for e in events if e.get("type") == "assistant" for c in e["message"].get("content", []))
result = events[-1]
assert result.get("type") == "result" and not result.get("is_error"), f"result: {result.get('subtype')}"
assert used, "Claude Code did not call get_issue"
assert sys.argv[2] in result.get("result", ""), f"title not in reply: {result.get('result')!r}"
print(f"test-mcp-client: PASS ({len(tools)} tools listed, get_issue returned the title; cost ${result.get('total_cost_usd', 0):.4f})")
EOF
