package main

import (
	"bytes"
	"context"
	"crypto/rand"
	"crypto/tls"
	"crypto/x509"
	"encoding/hex"
	"encoding/json"
	"errors"
	"flag"
	"fmt"
	"io"
	"net/http"
	"os"
	"os/exec"
	"os/signal"
	"path/filepath"
	"strings"
	"syscall"
	"time"
)

// The runner side of the self-hosted executor (ADR 0079), run on the runner hosts:
//
//	schoty-agent exec-wrapper -callback URL [-ca FILE] [-claude PATH] [-strict] -- <claude args>
//	schoty-agent hook stop -callback URL [-ca FILE]
//
// The wrapper is the runner's --exec-path (through a small script): for a session the
// adapter dispatched it adds the stage's model, permission mode, allowed tools and MCP
// servers, and marks the session so the Stop hook reports it. A session whose stage is over
// opens read-only and unmarked (ADR 0213). Other sessions run unchanged.

const sessionMark = "SCHOTY_SESSION"

type callbackClient struct {
	base, token string
	http        *http.Client
}

func newCallbackClient(base, caFile string) (*callbackClient, error) {
	base = strings.TrimSuffix(base, "/")
	if err := checkURL(base); err != nil {
		return nil, fmt.Errorf("-callback: %w", err)
	}
	roots, err := x509.SystemCertPool()
	if err != nil {
		roots = x509.NewCertPool()
	}
	if caFile != "" {
		pem, err := os.ReadFile(caFile)
		if err != nil || !roots.AppendCertsFromPEM(pem) {
			return nil, errors.New("-ca: cannot read a PEM certificate")
		}
	}
	return &callbackClient{base: base, token: os.Getenv("CLAUDE_CODE_SESSION_ACCESS_TOKEN"), http: &http.Client{Timeout: 15 * time.Second,
		Transport:     &http.Transport{TLSClientConfig: &tls.Config{RootCAs: roots, MinVersion: tls.VersionTLS12}},
		CheckRedirect: refuseRedirect}}, nil
}

func (c *callbackClient) do(method, path string, in, out any) (int, error) {
	var body io.Reader
	if in != nil {
		b, _ := json.Marshal(in)
		body = bytes.NewReader(b)
	}
	req, err := http.NewRequest(method, c.base+path, body)
	if err != nil {
		return 0, err
	}
	req.Header.Set("Authorization", "Bearer "+c.token)
	req.Header.Set("Content-Type", "application/json")
	res, err := c.http.Do(req)
	if err != nil {
		return 0, err
	}
	defer res.Body.Close()
	if res.StatusCode/100 != 2 {
		return res.StatusCode, fmt.Errorf("callback %s: HTTP %d", path, res.StatusCode)
	}
	if out != nil {
		return res.StatusCode, json.NewDecoder(io.LimitReader(res.Body, 1<<20)).Decode(out)
	}
	return res.StatusCode, nil
}

// execWrapper runs claude with the session's settings and returns its exit code.
func execWrapper(args []string, stderr io.Writer) int {
	fs := flag.NewFlagSet("exec-wrapper", flag.ContinueOnError)
	callback := fs.String("callback", "", "the adapter's callback URL")
	ca := fs.String("ca", "", "PEM file of the CA that signed the callback's certificate")
	claude := fs.String("claude", "claude", "the Claude Code binary")
	strict := fs.Bool("strict", false, "fail when the adapter cannot be asked, instead of running the session unchanged")
	if fs.Parse(args) != nil {
		return 2
	}
	argv := fs.Args()
	env := os.Environ()
	c, err := newCallbackClient(*callback, *ca)
	if err != nil {
		fmt.Fprintln(stderr, "schoty-agent exec-wrapper:", err)
		return 2
	}
	var mcpFile string
	if c.token != "" {
		var s sessionSettings
		status, err := c.do("GET", "/v1/session/settings", nil, &s)
		for try := 0; try < 3 && status == http.StatusServiceUnavailable; try++ { // a dispatch is still returning
			status, err = c.do("GET", "/v1/session/settings", nil, &s)
		}
		switch {
		case err == nil:
			extra := []string{"--model", s.Model, "--permission-mode", s.PermissionMode}
			if len(s.MCPServers) > 0 {
				if mcpFile, err = writeMCPConfig(s.MCPServers); err != nil {
					fmt.Fprintln(stderr, "schoty-agent exec-wrapper:", err)
					return 1
				}
				defer os.RemoveAll(filepath.Dir(mcpFile))
				extra = append(extra, "--mcp-config", mcpFile)
			}
			if len(s.AllowedTools) > 0 {
				extra = append(append(extra, "--allowedTools"), s.AllowedTools...)
			}
			argv = append(stripRunnerPermissions(argv), extra...)
			if !s.Ended {
				env = append(env, sessionMark+"=1")
			}
		case status == http.StatusNotFound: // not a session of the adapter
		case status == http.StatusGone: // its stage ended while it was at work; running it would act on its own
			fmt.Fprintln(stderr, "This session's Schoty stage was canceled, timed out or failed before the session finished, so it is not started again. Continue in Schoty: queue the run again or request changes there.")
			return 1
		case *strict:
			fmt.Fprintln(stderr, "schoty-agent exec-wrapper:", err)
			return 1
		default:
			fmt.Fprintln(stderr, "schoty-agent exec-wrapper: running the session unchanged:", err)
		}
	}
	sig := make(chan os.Signal, 4)
	signal.Notify(sig, syscall.SIGTERM, syscall.SIGINT, syscall.SIGHUP)
	cmd := exec.Command(*claude, argv...)
	cmd.Env, cmd.Stdin, cmd.Stdout, cmd.Stderr = env, os.Stdin, os.Stdout, stderr
	if err := cmd.Start(); err != nil {
		signal.Stop(sig)
		fmt.Fprintln(stderr, "schoty-agent exec-wrapper:", err)
		return 127
	}
	go func() {
		for s := range sig {
			_ = cmd.Process.Signal(s)
		}
	}()
	err = cmd.Wait()
	signal.Stop(sig)
	if ee, ok := errors.AsType[*exec.ExitError](err); ok {
		return ee.ExitCode()
	} else if err != nil {
		return 1
	}
	return 0
}

// runnerPermissionFlags are the runner's own flags that would widen or replace the stage's
// settings: the runner passes a broad --allowed-tools (Bash, Edit, Write, …) to every
// session, and allow lists add up, so the stage's list must replace it, not join it. The
// value says how many arguments follow (-1: every argument up to the next flag).
var runnerPermissionFlags = map[string]int{
	"--allowed-tools": -1, "--allowedTools": -1, "--permission-mode": 1, "--model": 1,
	"--dangerously-skip-permissions": 0, "--allow-dangerously-skip-permissions": 0,
}

// stripRunnerPermissions removes runnerPermissionFlags from the runner's arguments.
func stripRunnerPermissions(argv []string) []string {
	out := make([]string, 0, len(argv))
	for i := 0; i < len(argv); i++ {
		name, _, inline := strings.Cut(argv[i], "=")
		n, ok := runnerPermissionFlags[name]
		switch {
		case !ok:
			out = append(out, argv[i])
		case inline:
		case n >= 0:
			i += n
		default:
			for i+1 < len(argv) && !strings.HasPrefix(argv[i+1], "-") {
				i++
			}
		}
	}
	return out
}

// writeMCPConfig writes the session's MCP config, which holds the run token, in a 0700
// directory of its own; directories a killed wrapper left more than a day ago are removed.
func writeMCPConfig(servers map[string]any) (string, error) {
	old, _ := filepath.Glob(filepath.Join(os.TempDir(), "schoty-session-*"))
	for _, d := range old {
		if st, err := os.Lstat(d); err == nil && st.IsDir() && time.Since(st.ModTime()) > 24*time.Hour {
			_ = os.RemoveAll(d)
		}
	}
	dir, err := os.MkdirTemp("", "schoty-session-")
	if err != nil {
		return "", err
	}
	name := filepath.Join(dir, "mcp.json")
	b, _ := json.Marshal(map[string]any{"mcpServers": servers})
	if err := os.WriteFile(name, b, 0o600); err != nil {
		_ = os.RemoveAll(dir)
		return "", err
	}
	return name, nil
}

// hookStop reports a stop of a session the wrapper marked: the last message, the branch,
// and the question or plan the session wrote (read and removed under the ADR 0077 rules).
// It never blocks the session: problems are printed and it exits 0.
func hookStop(args []string, stdin io.Reader, stderr io.Writer) int {
	fs := flag.NewFlagSet("hook stop", flag.ContinueOnError)
	callback := fs.String("callback", "", "the adapter's callback URL")
	ca := fs.String("ca", "", "PEM file of the CA that signed the callback's certificate")
	if fs.Parse(args) != nil {
		return 0
	}
	if os.Getenv(sessionMark) != "1" {
		return 0
	}
	c, err := newCallbackClient(*callback, *ca)
	if err != nil || c.token == "" {
		fmt.Fprintln(stderr, "schoty-agent hook stop: no callback or session token:", err)
		return 0
	}
	var in struct {
		Cwd     string `json:"cwd"`
		Message string `json:"last_assistant_message"`
	}
	if err := json.NewDecoder(io.LimitReader(stdin, 4<<20)).Decode(&in); err != nil {
		fmt.Fprintln(stderr, "schoty-agent hook stop: unreadable hook input")
		return 0
	}
	// The session's project directory, not where its shell last changed to.
	if dir := os.Getenv("CLAUDE_PROJECT_DIR"); dir != "" {
		in.Cwd = dir
	}
	if in.Cwd == "" {
		fmt.Fprintln(stderr, "schoty-agent hook stop: no project directory")
		return 0
	}
	id := make([]byte, 12)
	_, _ = rand.Read(id)
	res := stopResult{Message: truncate(in.Message, 16<<10), ID: hex.EncodeToString(id)}
	var errs []error
	q, err := takeQuestion(in.Cwd)
	res.Question, errs = q, append(errs, err)
	if b, err := takeFile(in.Cwd, planFile, planLimit); errors.Is(err, errFileSize) || b != nil && !json.Valid(b) {
		errs = append(errs, errPlanFile)
	} else {
		res.Plan, errs = b, append(errs, err)
	}
	if err := errors.Join(errs...); err != nil {
		res.Error = err.Error()
	}
	git := func(arg ...string) string {
		ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
		defer cancel()
		out, err := exec.CommandContext(ctx, "git", append([]string{"-C", in.Cwd}, arg...)...).Output()
		if err != nil {
			return ""
		}
		return strings.TrimSpace(string(out))
	}
	// A push updates the remote-tracking branch, with or without -u.
	res.Branch, res.Head = git("rev-parse", "--abbrev-ref", "HEAD"), git("rev-parse", "HEAD")
	if res.Branch != "" && res.Branch != "HEAD" {
		res.Upstream = git("rev-parse", "--verify", "--quiet", "refs/remotes/origin/"+res.Branch)
	}
	res.Unpushed = res.Head != "" && (git("status", "--porcelain") != "" || git("rev-list", "--count", "HEAD", "--not", "--remotes") != "0")
	// Three tries of at most 15 s stay within Claude Code's 60-second hook timeout.
	for try := 0; try < 3; try++ {
		if _, err = c.do("POST", "/v1/session/stop", res, nil); err == nil {
			return 0
		}
		time.Sleep(time.Second)
	}
	fmt.Fprintln(stderr, "schoty-agent hook stop:", err)
	return 0
}
