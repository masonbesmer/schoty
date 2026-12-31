package main

import (
	"context"
	"crypto/ecdsa"
	"crypto/elliptic"
	"crypto/rand"
	"crypto/sha256"
	"encoding/base64"
	"encoding/json"
	"io"
	"log"
	"math/big"
	"net/http"
	"net/http/httptest"
	"os"
	"os/exec"
	"path/filepath"
	"reflect"
	"strings"
	"sync/atomic"
	"testing"
	"time"
)

const (
	testPool = "ccpool_01TestPool"
	testOrg  = "67f43fcc-1eb9-486e-9679-9eb30f084831"
)

// testIssuer signs session tokens and serves its keys like Anthropic's JWKS endpoint.
type testIssuer struct {
	key     *ecdsa.PrivateKey
	kid     string
	fetches atomic.Int32
	down    atomic.Bool // the key endpoint fails
	srv     *httptest.Server
}

func newTestIssuer(t *testing.T) *testIssuer {
	k, _ := ecdsa.GenerateKey(elliptic.P256(), rand.Reader)
	is := &testIssuer{key: k, kid: "kid-1"}
	is.srv = httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		is.fetches.Add(1)
		if is.down.Load() {
			w.WriteHeader(503)
			return
		}
		b := func(i *big.Int) string { return base64.RawURLEncoding.EncodeToString(i.FillBytes(make([]byte, 32))) }
		_ = json.NewEncoder(w).Encode(map[string]any{"keys": []any{map[string]any{"kty": "EC", "crv": "P-256", "kid": is.kid, "alg": "ES256",
			"x": b(k.X), "y": b(k.Y)}}})
	}))
	t.Cleanup(is.srv.Close)
	return is
}

func (is *testIssuer) token(claims map[string]any) string {
	enc := func(v any) string { b, _ := json.Marshal(v); return base64.RawURLEncoding.EncodeToString(b) }
	signing := enc(map[string]any{"alg": "ES256", "kid": is.kid, "typ": "JWT"}) + "." + enc(claims)
	sum := sha256.Sum256([]byte(signing))
	r, s, _ := ecdsa.Sign(rand.Reader, is.key, sum[:])
	sig := append(r.FillBytes(make([]byte, 32)), s.FillBytes(make([]byte, 32))...)
	return "sk-ant-cc-" + signing + "." + base64.RawURLEncoding.EncodeToString(sig)
}

func sessionClaims(session string) map[string]any {
	return map[string]any{"iss": "ccr", "aud": []string{"anthropic-api", testPool}, "ccr:role": "session_worker", "ccr:session_id": session,
		"organization_uuid": testOrg, "exp": time.Now().Add(time.Hour).Unix(), "act": map[string]any{"sub": "user:user_1"}}
}

func (is *testIssuer) verifier() *tokenVerifier {
	return &tokenVerifier{jwksURL: is.srv.URL, http: is.srv.Client(), pool: testPool, org: testOrg, now: time.Now}
}

func TestSessionTokenVerify(t *testing.T) {
	is := newTestIssuer(t)
	v := is.verifier()
	if id, err := v.verify(is.token(sessionClaims("cse_01ABC"))); err != nil || id != "cse_01ABC" {
		t.Fatalf("valid token: %q %v", id, err)
	}
	bad := map[string]func(map[string]any){
		"issuer":       func(c map[string]any) { c["iss"] = "anthropic-oauth" },
		"audience":     func(c map[string]any) { c["aud"] = []string{"anthropic-api", "ccpool_other"} },
		"role":         func(c map[string]any) { c["ccr:role"] = "worker" },
		"organization": func(c map[string]any) { c["organization_uuid"] = "00000000-0000-0000-0000-000000000000" },
		"expired":      func(c map[string]any) { c["exp"] = time.Now().Add(-time.Second).Unix() },
		"session":      func(c map[string]any) { c["ccr:session_id"] = "session_01ABC" },
	}
	for name, change := range bad {
		c := sessionClaims("cse_01ABC")
		change(c)
		if _, err := v.verify(is.token(c)); err == nil {
			t.Errorf("%s: accepted", name)
		}
	}
	tok := is.token(sessionClaims("cse_01ABC"))
	parts := strings.Split(tok, ".")
	forged := parts[0] + "." + base64.RawURLEncoding.EncodeToString([]byte(`{"iss":"ccr"}`)) + "." + parts[2]
	for name, tok := range map[string]string{"no prefix": strings.TrimPrefix(tok, "sk-ant-cc-"), "forged claims": forged, "empty": ""} {
		if _, err := v.verify(tok); err == nil {
			t.Errorf("%s: accepted", name)
		}
	}
	// A single audience string is accepted too.
	c := sessionClaims("cse_01ABC")
	c["aud"] = testPool
	if _, err := v.verify(is.token(c)); err != nil {
		t.Fatalf("string audience: %v", err)
	}
	// Keys are cached; an unknown kid fetches again at most every 30 seconds.
	before := is.fetches.Load()
	is.kid = "kid-2"
	if _, err := v.verify(is.token(sessionClaims("cse_01ABC"))); err == nil || is.fetches.Load() != before {
		t.Fatalf("unknown kid within 30 s: fetches %d → %d", before, is.fetches.Load())
	}
	v.tried = v.tried.Add(-31 * time.Second)
	if _, err := v.verify(is.token(sessionClaims("cse_01ABC"))); err != nil || is.fetches.Load() != before+1 {
		t.Fatalf("rotated key: %v", err)
	}
	// When the endpoint fails, the keys already known stay in use.
	is.down.Store(true)
	v.fetched, v.tried = v.fetched.Add(-10*time.Minute), v.tried.Add(-10*time.Minute)
	if _, err := v.verify(is.token(sessionClaims("cse_01ABC"))); err != nil || is.fetches.Load() != before+2 {
		t.Fatalf("stale keys during an outage: %v", err)
	}
}

func TestCallbackServer(t *testing.T) {
	is := newTestIssuer(t)
	a := &agent{cfg: &Config{SelfHosted: &SelfHosted{Model: "claude-opus-5-5"}}, sessions: memSessions(), log: log.New(io.Discard, "", 0)}
	srv := httptest.NewServer(a.callbackHandler(is.verifier()))
	defer srv.Close()
	req := func(method, path, token, body string) *http.Response {
		r, _ := http.NewRequest(method, srv.URL+path, strings.NewReader(body))
		r.Header.Set("Authorization", "Bearer "+token)
		res, err := http.DefaultClient.Do(r)
		if err != nil {
			t.Fatal(err)
		}
		return res
	}
	tok := is.token(sessionClaims("cse_01ABC"))
	if res := req("GET", "/v1/session/settings", "sk-ant-cc-x.y.z", ""); res.StatusCode != 401 {
		t.Fatalf("bad token: %d", res.StatusCode)
	}
	if res := req("GET", "/v1/session/settings", tok, ""); res.StatusCode != 404 {
		t.Fatalf("unknown session: %d", res.StatusCode)
	}
	// While a dispatch is in flight, the runner's question waits for its session id.
	done := a.sessions.dispatching(sessionSettings{Model: "claude-opus-5-5", PermissionMode: "dontAsk", AllowedTools: []string{"Bash(gh issue list:*)"}})
	var sess *remoteSession
	go func() { time.Sleep(200 * time.Millisecond); sess = done("session_01ABC") }()
	res := req("GET", "/v1/session/settings", tok, "")
	var got sessionSettings
	_ = json.NewDecoder(res.Body).Decode(&got)
	if res.StatusCode != 200 || got.Model != "claude-opus-5-5" || got.AllowedTools[0] != "Bash(gh issue list:*)" {
		t.Fatalf("settings: %d %+v", res.StatusCode, got)
	}
	select {
	case <-sess.started:
	default:
		t.Fatal("asking for the settings starts the session")
	}
	req("GET", "/v1/session/settings", tok, "") // a second process of the same session
	if res := req("POST", "/v1/session/stop", tok, `{"lastAssistantMessage":"done","branch":"claude/x","head":"a","upstream":"a","extra":1}`); res.StatusCode != 400 {
		t.Fatalf("unknown field: %d", res.StatusCode)
	}
	for range 2 { // a retried post is taken once
		if res := req("POST", "/v1/session/stop", tok, `{"lastAssistantMessage":"done","branch":"claude/x","head":"a","upstream":"a","id":"s1"}`); res.StatusCode != 204 {
			t.Fatalf("stop: %d", res.StatusCode)
		}
	}
	if stop := <-sess.stops; stop.Branch != "claude/x" || stop.Message != "done" || len(sess.stops) != 0 {
		t.Fatalf("stop result: %+v, %d more", stop, len(sess.stops))
	}
	a.sessions.end("session_01ABC", false)
	for _, path := range []string{"/v1/session/settings", "/v1/session/stop"} {
		method := map[bool]string{true: "GET", false: "POST"}[strings.HasSuffix(path, "settings")]
		if res := req(method, path, tok, `{}`); res.StatusCode != 410 {
			t.Fatalf("abandoned session %s: %d", path, res.StatusCode)
		}
	}
	// A session that had stopped, and an abandoned one after goneFor, open read-only; their
	// stops are still refused.
	readOnly := func(name string) {
		t.Helper()
		res := req("GET", "/v1/session/settings", tok, "")
		var got sessionSettings
		_ = json.NewDecoder(res.Body).Decode(&got)
		if want := endedSettings("claude-opus-5-5"); res.StatusCode != 200 || !reflect.DeepEqual(got, want) {
			t.Fatalf("%s: %d %+v", name, res.StatusCode, got)
		}
		if res := req("POST", "/v1/session/stop", tok, `{}`); res.StatusCode != 410 {
			t.Fatalf("%s: stop %d", name, res.StatusCode)
		}
	}
	a.sessions.ended["01ABC"] = endedSession{at: time.Now().Add(-goneFor - time.Minute)}
	readOnly("abandoned long ago")
	a.sessions.dispatching(sessionSettings{})("session_01ABC")
	a.sessions.end("session_01ABC", true)
	readOnly("stopped")
}

func TestExecWrapperAndStopHook(t *testing.T) {
	is := newTestIssuer(t)
	a := &agent{cfg: &Config{SelfHosted: &SelfHosted{Model: "claude-opus-5-5"}}, sessions: memSessions(), log: log.New(io.Discard, "", 0)}
	srv := httptest.NewServer(a.callbackHandler(is.verifier()))
	defer srv.Close()
	dir := t.TempDir()
	claude := filepath.Join(dir, "claude")
	if err := os.WriteFile(claude, []byte("#!/bin/sh\nprintf '%s\\n' \"$@\" > \""+dir+"/args\"\necho \"$SCHOTY_SESSION\" > \""+dir+"/mark\"\nexit 3\n"), 0o755); err != nil {
		t.Fatal(err)
	}
	// Not a session of the adapter: unchanged, unmarked.
	t.Setenv("CLAUDE_CODE_SESSION_ACCESS_TOKEN", is.token(sessionClaims("cse_01OTHER")))
	if code := execWrapper([]string{"-callback", srv.URL, "-claude", claude, "--", "-p", "hi"}, io.Discard); code != 3 {
		t.Fatalf("exit code: %d", code)
	}
	if args, _ := os.ReadFile(filepath.Join(dir, "args")); string(args) != "-p\nhi\n" {
		t.Fatalf("other session args: %q", args)
	}
	sess := a.sessions.dispatching(sessionSettings{Model: "claude-opus-5-5", PermissionMode: "acceptEdits",
		AllowedTools: []string{"Bash(git push:*)"}, MCPServers: map[string]any{"schoty": map[string]any{"type": "http"}}})("session_01ABC")
	t.Setenv("CLAUDE_CODE_SESSION_ACCESS_TOKEN", is.token(sessionClaims("cse_01ABC")))
	execWrapper([]string{"-callback", srv.URL, "-claude", claude, "--", "-p", "hi", "--allowed-tools", "Bash,Write", "--model", "x"}, io.Discard)
	args, _ := os.ReadFile(filepath.Join(dir, "args"))
	mark, _ := os.ReadFile(filepath.Join(dir, "mark"))
	lines := strings.Split(strings.TrimSpace(string(args)), "\n")
	if strings.Join(lines[:6], " ") != "-p hi --model claude-opus-5-5 --permission-mode acceptEdits" || lines[6] != "--mcp-config" ||
		strings.Join(lines[8:], " ") != "--allowedTools Bash(git push:*)" || string(mark) != "1\n" {
		t.Fatalf("wrapped args %q, mark %q", lines, mark)
	}
	if _, err := os.Stat(lines[7]); !os.IsNotExist(err) {
		t.Fatal("the MCP config holding the run token is removed after the session")
	}
	// A session that had stopped when its stage ended opens read-only and is not reported.
	a.sessions.dispatching(sessionSettings{Model: "claude-opus-5-5", PermissionMode: "auto"})("session_01DONE")
	a.sessions.end("session_01DONE", true)
	t.Setenv("CLAUDE_CODE_SESSION_ACCESS_TOKEN", is.token(sessionClaims("cse_01DONE")))
	if code := execWrapper([]string{"-callback", srv.URL, "-claude", claude, "--", "-p", "hi", "--allowed-tools", "Bash,Write"}, io.Discard); code != 3 {
		t.Fatalf("ended session: %d", code)
	}
	args, _ = os.ReadFile(filepath.Join(dir, "args"))
	mark, _ = os.ReadFile(filepath.Join(dir, "mark"))
	if got := strings.Join(strings.Fields(string(args)), " "); got != "-p hi --model claude-opus-5-5 --permission-mode dontAsk --allowedTools Read Glob Grep" || string(mark) != "\n" {
		t.Fatalf("ended session args %q, mark %q", got, mark)
	}
	// One whose stage ended while it was at work is refused, not run unchanged.
	a.sessions.dispatching(sessionSettings{Model: "claude-opus-5-5"})("session_01LATE")
	a.sessions.end("session_01LATE", false)
	_ = os.Remove(filepath.Join(dir, "args"))
	var refusal strings.Builder
	t.Setenv("CLAUDE_CODE_SESSION_ACCESS_TOKEN", is.token(sessionClaims("cse_01LATE")))
	if code := execWrapper([]string{"-callback", srv.URL, "-claude", claude, "--", "-p", "hi"}, &refusal); code != 1 || !strings.Contains(refusal.String(), "Continue in Schoty") {
		t.Fatalf("late session: %d %s", code, refusal.String())
	}
	if _, err := os.Stat(filepath.Join(dir, "args")); !os.IsNotExist(err) {
		t.Fatal("a late session must not run")
	}
	t.Setenv("CLAUDE_CODE_SESSION_ACCESS_TOKEN", is.token(sessionClaims("cse_01ABC")))
	// Unreachable adapter: strict fails, otherwise the session runs unchanged.
	if code := execWrapper([]string{"-callback", "http://127.0.0.1:1", "-claude", claude, "-strict", "--", "-p"}, io.Discard); code != 1 {
		t.Fatalf("strict: %d", code)
	}

	// The Stop hook of a marked session reports the question and the branch.
	work := filepath.Join(dir, "work")
	for _, c := range [][]string{{"init", "-q", "-b", "claude/fix-it", work}, {"-C", work, "-c", "user.name=t", "-c", "user.email=t@example.test", "commit", "-q", "--allow-empty", "-m", "x"}} {
		if out, err := exec.Command("git", c...).CombinedOutput(); err != nil {
			t.Fatalf("git %v: %s", c, out)
		}
	}
	_ = os.MkdirAll(filepath.Join(work, ".schoty"), 0o755)
	_ = os.WriteFile(filepath.Join(work, questionFile), []byte("Which colour?"), 0o644)
	in, _ := json.Marshal(map[string]any{"cwd": work, "last_assistant_message": "I need to know.", "session_id": "local"})
	hookStop([]string{"-callback", srv.URL}, strings.NewReader(string(in)), io.Discard)
	if len(sess.stops) != 0 {
		t.Fatal("an unmarked session is not reported")
	}
	t.Setenv(sessionMark, "1")
	t.Setenv("CLAUDE_PROJECT_DIR", "")
	hookStop([]string{"-callback", srv.URL}, strings.NewReader(string(in)), io.Discard)
	stop := <-sess.stops
	if stop.Question != "Which colour?" || stop.Branch != "claude/fix-it" || stop.Head == "" || stop.Upstream != "" || !stop.Unpushed || stop.ID == "" || stop.Error != "" {
		t.Fatalf("stop: %+v", stop)
	}
	if _, err := os.Stat(filepath.Join(work, ".schoty")); !os.IsNotExist(err) {
		t.Fatal("the question file is removed")
	}
	_ = os.MkdirAll(filepath.Join(work, ".schoty"), 0o755)
	_ = os.WriteFile(filepath.Join(work, planFile), []byte("{not json"), 0o644)
	hookStop([]string{"-callback", srv.URL}, strings.NewReader(string(in)), io.Discard)
	if stop := <-sess.stops; stop.Error == "" || stop.Plan != nil {
		t.Fatalf("invalid plan: %+v", stop)
	}
}

// The runner passes its own broad allow list and model to every session (seen live on
// 2026-12-09); for a session of the adapter they are replaced, not joined.
func TestStripRunnerPermissions(t *testing.T) {
	runner := []string{"--print", "--sdk-url", "https://api.anthropic.com/v1/code/sessions/cse_01", "--mcp-config", "/r/mcp.json",
		"--allowed-tools", "preset:default,Bash,Edit,Write", "--model", "claude-opus-5-5", "--prompt-suggestions", "true",
		"--tools", "preset:default,Bash", "--allowedTools", "Bash", "Edit", "--permission-mode=auto", "--dangerously-skip-permissions", "-p", "hi"}
	got := strings.Join(stripRunnerPermissions(runner), " ")
	want := "--print --sdk-url https://api.anthropic.com/v1/code/sessions/cse_01 --mcp-config /r/mcp.json --prompt-suggestions true --tools preset:default,Bash -p hi"
	if got != want {
		t.Fatalf("stripped:\n%s\nwant:\n%s", got, want)
	}
}

func memSessions() *sessions {
	s, _ := newSessions("", nil)
	return s
}

// A restarted adapter knows every session an earlier run dispatched: it refuses those whose
// stage ended while they were at work or was still running, and opens the others read-only (seen live on 2026-12-09: an adapter
// restart let a retried session run unchanged).
func TestSessionsSurviveRestart(t *testing.T) {
	file := filepath.Join(t.TempDir(), "work", "self-hosted-sessions.json")
	s1, err := newSessions(file, nil)
	if err != nil {
		t.Fatal(err)
	}
	s1.dispatching(sessionSettings{})("session_01RUNNING")
	s1.dispatching(sessionSettings{})("session_01ENDED")
	s1.end("session_01ENDED", false)
	s1.dispatching(sessionSettings{})("session_01STOPPED")
	s1.end("session_01STOPPED", true)
	if st, err := os.Stat(file); err != nil || st.Mode().Perm() != 0o600 {
		t.Fatalf("sessions file: %v %v", st, err)
	}
	old, _ := json.Marshal(map[string]time.Time{"01OLD": time.Now().Add(-endedFor - time.Minute)})
	var all map[string]time.Time
	b, _ := os.ReadFile(file)
	_ = json.Unmarshal(b, &all)
	_ = json.Unmarshal(old, &all)
	b, _ = json.Marshal(all)
	_ = os.WriteFile(file, b, 0o600)

	s2, err := newSessions(file, nil)
	if err != nil {
		t.Fatal(err)
	}
	ctx := context.Background()
	for id, readOnly := range map[string]bool{"cse_01RUNNING": false, "cse_01ENDED": false, "cse_01STOPPED": true} {
		if r, busy, ended := s2.lookup(ctx, id); r != nil || busy || ended == nil || ended.readOnly() != readOnly {
			t.Fatalf("%s after restart: %v %v %v", id, r, busy, ended)
		}
	}
	for _, id := range []string{"cse_01OLD", "cse_01OTHER"} {
		if _, _, ended := s2.lookup(ctx, id); ended != nil {
			t.Fatalf("%s runs unchanged", id)
		}
	}
	if b, _ := os.ReadFile(file); strings.Contains(string(b), "01OLD") {
		t.Fatal("expired sessions are pruned from the file")
	}
	_ = os.WriteFile(file, []byte("{not json"), 0o600)
	if _, err := newSessions(file, nil); err == nil {
		t.Fatal("a corrupt sessions file stops the adapter")
	}
	if _, err := newSessions(filepath.Join(t.TempDir(), "missing.json"), nil); err != nil {
		t.Fatalf("no file yet: %v", err)
	}
}
