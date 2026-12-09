package main

import (
	"bufio"
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"time"
)

// Out-of-plan permission prompts (ADR 0078, autonomy.outOfPlan "ask"). Claude Code calls
// the MCP tool permissionTool for a tool call outside the allow list; the adapter serves it
// as `schoty-agent permission-prompt <socket>`, a stdio MCP server that forwards each call
// over a Unix socket to the execution, which asks people through a permission approval.
const (
	permissionServer = "schoty_agent"
	permissionTool   = "mcp__" + permissionServer + "__permission"
)

type permissionRequest struct {
	ToolName string         `json:"tool_name"`
	Input    map[string]any `json:"input"`
}

// permissions listens on a Unix socket in a private directory for the execution's prompts.
type permissions struct {
	dir string
	srv *http.Server
	mu  sync.Mutex // one pending approval per run
}

func (x *execution) startPermissions(ctx context.Context) (string, error) {
	// A short path: Unix socket paths are limited to about 100 bytes.
	dir, err := os.MkdirTemp("", "schoty-perm-") // mode 0700
	if err != nil {
		return "", err
	}
	sock := filepath.Join(dir, "s")
	l, err := net.Listen("unix", sock)
	if err != nil {
		_ = os.RemoveAll(dir)
		return "", err
	}
	p := &permissions{dir: dir}
	p.srv = &http.Server{Handler: http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) { x.decidePermission(ctx, p, w, r) }),
		ReadHeaderTimeout: 10 * time.Second}
	go func() { _ = p.srv.Serve(l) }()
	x.perms = p
	return sock, nil
}

func (p *permissions) close() {
	_ = p.srv.Close()
	_ = os.RemoveAll(p.dir)
}

// decidePermission asks people whether the running stage may make one tool call; any
// outcome but approval denies the call and the stage goes on.
func (x *execution) decidePermission(runCtx context.Context, p *permissions, w http.ResponseWriter, r *http.Request) {
	var in permissionRequest
	if err := json.NewDecoder(io.LimitReader(r.Body, 1<<20)).Decode(&in); err != nil || in.ToolName == "" {
		http.Error(w, "bad request", http.StatusBadRequest)
		return
	}
	if in.Input == nil {
		in.Input = map[string]any{}
	}
	ctx, cancel := context.WithCancel(r.Context())
	defer cancel()
	defer context.AfterFunc(runCtx, cancel)()
	p.mu.Lock()
	defer p.mu.Unlock()
	res := map[string]any{"behavior": "allow", "updatedInput": in.Input}
	if err := x.askPermission(ctx, in); err != nil {
		res = map[string]any{"behavior": "deny", "message": "Not allowed: " + x.red.redact(err.Error()) + ". This call is outside the approved plan."}
	}
	_ = json.NewEncoder(w).Encode(res)
}

func (x *execution) askPermission(ctx context.Context, in permissionRequest) error {
	st := x.stage
	raw, _ := json.Marshal(in.Input)
	raw = []byte(x.red.redact(string(raw)))
	input := map[string]any{}
	if err := json.Unmarshal(raw, &input); err != nil {
		return err
	}
	tool := x.red.redact(in.ToolName)
	if err := x.event(ctx, event{Message: fmt.Sprintf("Stage %s asks to use %s outside the plan.", st, tool)}); err != nil {
		return err
	}
	req := x.proof()
	req["kind"], req["stageId"] = "permission", st
	req["summary"] = truncate(fmt.Sprintf("Allow %s outside the plan: %s", tool, raw), 1000)
	req["payload"] = map[string]any{"tool": tool, "input": input}
	x.log.Printf("run %s: stage %s waits for permission to use %s", x.run.ID, st, tool)
	_, err := x.awaitDecision(ctx, req, "permission to use "+tool)
	return err
}

// permissionPrompt is the stdio MCP server Claude Code starts from the run's MCP config:
// newline-delimited JSON-RPC with one tool, each call forwarded to the socket.
func permissionPrompt(sock string, stdin io.Reader, stdout io.Writer) error {
	hc := &http.Client{Transport: &http.Transport{DialContext: func(ctx context.Context, _, _ string) (net.Conn, error) {
		return (&net.Dialer{}).DialContext(ctx, "unix", sock)
	}}}
	enc := json.NewEncoder(stdout)
	in := bufio.NewScanner(stdin)
	in.Buffer(make([]byte, 64<<10), 4<<20)
	for in.Scan() {
		var msg struct {
			ID     json.RawMessage `json:"id"`
			Method string          `json:"method"`
			Params json.RawMessage `json:"params"`
		}
		if json.Unmarshal(in.Bytes(), &msg) != nil || msg.ID == nil {
			continue // notifications and responses need no reply
		}
		reply := map[string]any{"jsonrpc": "2.0", "id": msg.ID}
		switch msg.Method {
		case "initialize":
			var p struct {
				ProtocolVersion string `json:"protocolVersion"`
			}
			_ = json.Unmarshal(msg.Params, &p)
			reply["result"] = map[string]any{"protocolVersion": p.ProtocolVersion, "capabilities": map[string]any{"tools": map[string]any{}},
				"serverInfo": map[string]any{"name": permissionServer, "version": "1"}}
		case "ping":
			reply["result"] = map[string]any{}
		case "tools/list":
			reply["result"] = map[string]any{"tools": []any{map[string]any{"name": "permission",
				"description": "Asks people in Schoty whether a tool call outside the approved plan may run.",
				"inputSchema": map[string]any{"type": "object", "required": []string{"tool_name", "input"},
					"properties": map[string]any{"tool_name": map[string]any{"type": "string"}, "input": map[string]any{"type": "object"}}}}}}
		case "tools/call":
			var p struct {
				Name      string            `json:"name"`
				Arguments permissionRequest `json:"arguments"`
			}
			_ = json.Unmarshal(msg.Params, &p)
			text := `{"behavior":"deny","message":"The permission prompt failed."}`
			if body, err := json.Marshal(p.Arguments); err == nil && p.Name == "permission" {
				if res, err := hc.Post("http://adapter/permission", "application/json", bytes.NewReader(body)); err == nil {
					b, _ := io.ReadAll(io.LimitReader(res.Body, 4<<20))
					res.Body.Close()
					if res.StatusCode == http.StatusOK {
						text = strings.TrimSpace(string(b))
					}
				}
			}
			reply["result"] = map[string]any{"content": []any{map[string]any{"type": "text", "text": text}}}
		default:
			reply["error"] = map[string]any{"code": -32601, "message": "method not found"}
		}
		if err := enc.Encode(reply); err != nil {
			return err
		}
	}
	return in.Err()
}
