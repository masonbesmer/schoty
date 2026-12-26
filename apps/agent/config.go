package main

import (
	"context"
	"crypto/tls"
	"crypto/x509"
	"encoding/json"
	"errors"
	"fmt"
	"net"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"regexp"
	"strings"
	"time"
)

// defaultHarness runs Claude Code non-interactively in the worktree; {prompt} is replaced
// by the stage prompt.
var defaultHarness = []string{"claude", "-p", "{prompt}", "--permission-mode", "acceptEdits", "--output-format", "json"}

// defaultResumeHarness continues a Claude Code session with a person's answer (ADR 0077).
var defaultResumeHarness = []string{"claude", "-p", "{prompt}", "--resume", "{session}", "--permission-mode", "acceptEdits", "--output-format", "json"}

// defaultPlanHarness runs a plan stage (ADR 0078) in the default permission mode, where a
// tool outside {allowed} is refused without a prompt.
var defaultPlanHarness = []string{"claude", "-p", "{prompt}", "{resume}", "--allowedTools", "{allowed}", "--output-format", "json"}

// defaultAutonomousHarness runs a stage without a repository after an approved plan, with
// the plan's grants as {allowed} and the run's Schoty MCP server in {mcpConfig}.
var defaultAutonomousHarness = []string{"claude", "-p", "{prompt}", "{resume}", "--allowedTools", "{allowed}", "--mcp-config", "{mcpConfig}", "{permissionPrompt}", "--output-format", "json"}

// Files a plan or autonomous stage may write in its working directory.
var harnessFileRules = []string{"Edit(./" + questionFile + ")", "Write(./" + questionFile + ")"}

// Config is the adapter's JSON configuration file. Secrets are only read from files.
type Config struct {
	Server              string   `json:"server"`
	WorkspaceID         string   `json:"workspaceId"`
	TokenFile           string   `json:"tokenFile"`
	ProfileID           string   `json:"profileId,omitempty"`
	CAFile              string   `json:"caFile,omitempty"`
	PollIntervalSeconds int      `json:"pollIntervalSeconds,omitempty"`
	MaxConcurrentRuns   int      `json:"maxConcurrentRuns,omitempty"`
	Harness             []string `json:"harness,omitempty"`
	ResumeHarness       []string `json:"resumeHarness,omitempty"`
	PlanHarness         []string `json:"planHarness,omitempty"`
	AutonomousHarness   []string `json:"autonomousHarness,omitempty"`
	Autonomy            Autonomy `json:"autonomy,omitzero"`
	MaxQuestions        int      `json:"maxQuestions,omitempty"`
	// Following CI (ADR 0199): how often to read the checks, how long to wait for them after
	// each push, and how many times the agent may try to fix them.
	CIPollSeconds    int          `json:"ciPollSeconds,omitempty"`
	CITimeoutSeconds int          `json:"ciTimeoutSeconds,omitempty"`
	MaxCIFixes       int          `json:"maxCiFixes,omitempty"`
	BranchTemplate   string       `json:"branchTemplate,omitempty"`
	CommitEmail      string       `json:"commitEmail,omitempty"`
	WorkDir          string       `json:"workDir,omitempty"`
	Repositories     []RepoConfig `json:"repositories"`
	// Executor is where stages run: local (the harness on this host) or self_hosted (a
	// Claude Code self-hosted environment, ADR 0079).
	Executor   string      `json:"executor,omitempty"`
	SelfHosted *SelfHosted `json:"selfHosted,omitempty"`

	token string
	http  *http.Client
}

// Autonomy bounds plan-approved stages (ADR 0078). Allow is the ceiling, in Claude Code
// permission-rule syntax, on what any plan may grant; PlanTools are the read-only tools
// the plan stage may use besides WebSearch and WebFetch (e.g. read-only MCP tools).
// FullAccess (ADR 0200) makes the approval of the plan the only gate: the stages that need
// the plan get every built-in tool and all of Allow, whatever the plan grants.
type Autonomy struct {
	FullAccess bool `json:"fullAccess,omitempty"`

	Allow     []string `json:"allow,omitempty"`
	PlanTools []string `json:"planTools,omitempty"`
	OutOfPlan string   `json:"outOfPlan,omitempty"`
}

// SelfHosted runs stages in a Claude Code self-hosted environment (ADR 0079). The adapter
// dispatches sessions with the claude CLI, logged in on this host, from a clone; the
// runners' Stop hook and exec wrapper (schoty-agent hook stop, schoty-agent exec-wrapper)
// call back to CallbackListen with the session's identity token.
type SelfHosted struct {
	Environment  string `json:"environment"`  // ccpool_…
	Organization string `json:"organization"` // orgId of `claude auth status` on this host
	Model        string `json:"model"`        // pinned by the exec wrapper
	// Claude is the claude CLI that dispatches (default "claude").
	Claude string `json:"claude,omitempty"`
	// WorkspaceRepository is a clone to dispatch stages without a repository from.
	WorkspaceRepository string `json:"workspaceRepository,omitempty"`
	// PermissionMode is the mode of code stages: acceptEdits (default) or auto. Allow adds
	// rules to their allow list, which always has the git commands to commit and push.
	PermissionMode   string   `json:"permissionMode,omitempty"`
	Allow            []string `json:"allow,omitempty"`
	CallbackListen   string   `json:"callbackListen"`
	CallbackCertFile string   `json:"callbackCertFile,omitempty"`
	CallbackKeyFile  string   `json:"callbackKeyFile,omitempty"`
	JWKSURL          string   `json:"jwksUrl,omitempty"`
	// StartTimeoutSeconds is how long a dispatched session may take to start (its exec
	// wrapper asks for the settings) before the stage fails: a session whose runner setup
	// fails, such as cloning the repository, never reports back (default 900, the runner's
	// own startup timeout).
	StartTimeoutSeconds int `json:"startTimeoutSeconds,omitempty"`

	tls *tls.Config // the callback certificate, loaded at start
}

// minStartTimeoutSeconds is the lowest selfHosted.startTimeoutSeconds a config may set.
// Only an adapter built with the test-only tag schoty_test_short_timeouts lowers it
// (testfloor_schotytest.go), so its integration tests need not wait a minute; release
// builds never pass that tag (ADR 0202, checked by task lint).
var minStartTimeoutSeconds = 60

var (
	poolPattern  = regexp.MustCompile(`^ccpool_[A-Za-z0-9]{1,100}$`)
	modelPattern = regexp.MustCompile(`^[a-z0-9][a-z0-9.\[\]-]{0,99}$`)
	orgPattern   = regexp.MustCompile(`^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$`)
)

func (c *Config) checkSelfHosted(bad func(string, error)) {
	switch c.Executor {
	case "", "local":
		c.Executor = "local"
		if c.SelfHosted != nil {
			bad("selfHosted", errors.New(`only with executor "self_hosted"`))
		}
		return
	case "self_hosted":
	default:
		bad("executor", errors.New(`"local" or "self_hosted"`))
		return
	}
	sh := c.SelfHosted
	if sh == nil {
		bad("selfHosted", errors.New("required with executor self_hosted"))
		return
	}
	if !poolPattern.MatchString(sh.Environment) {
		bad("selfHosted.environment", errors.New("a ccpool_… id"))
	}
	if !orgPattern.MatchString(sh.Organization) {
		bad("selfHosted.organization", errors.New("the orgId that `claude auth status` prints"))
	}
	if !modelPattern.MatchString(sh.Model) {
		bad("selfHosted.model", errors.New("a model id such as claude-opus-5-5"))
	}
	if sh.Claude == "" {
		sh.Claude = "claude"
	}
	if sh.PermissionMode == "" {
		sh.PermissionMode = "acceptEdits"
	}
	if sh.PermissionMode != "acceptEdits" && sh.PermissionMode != "auto" {
		bad("selfHosted.permissionMode", errors.New(`"acceptEdits" or "auto"`))
	}
	for _, r := range sh.Allow {
		if strings.TrimSpace(r) == "" || strings.ContainsAny(r, "\x00\n") || strings.HasPrefix(r, "-") {
			bad("selfHosted.allow", fmt.Errorf("invalid permission rule %q", r))
		}
	}
	if c.Autonomy.OutOfPlan == "ask" {
		bad("autonomy.outOfPlan", errors.New(`"ask" needs the local executor: the permission tool runs on this host`))
	}
	if sh.WorkspaceRepository != "" {
		if abs, err := filepath.Abs(sh.WorkspaceRepository); err != nil || !isDir(filepath.Join(abs, ".git")) {
			bad("selfHosted.workspaceRepository", errors.New("must be a git clone"))
		} else {
			sh.WorkspaceRepository = abs
		}
	}
	host, _, err := net.SplitHostPort(sh.CallbackListen)
	if err != nil {
		bad("selfHosted.callbackListen", errors.New("host:port"))
	}
	ip := net.ParseIP(host)
	if (sh.CallbackCertFile == "") != (sh.CallbackKeyFile == "") || sh.CallbackCertFile == "" && (ip == nil || !ip.IsLoopback()) {
		// The callbacks carry session tokens: plain http only on loopback.
		bad("selfHosted.callbackCertFile", errors.New("callbackCertFile and callbackKeyFile are required unless callbackListen is a loopback address"))
	}
	if sh.CallbackCertFile != "" {
		if cert, err := tls.LoadX509KeyPair(sh.CallbackCertFile, sh.CallbackKeyFile); err != nil {
			bad("selfHosted.callbackCertFile", err)
		} else {
			sh.tls = &tls.Config{Certificates: []tls.Certificate{cert}, MinVersion: tls.VersionTLS12}
		}
	}
	if sh.StartTimeoutSeconds == 0 {
		sh.StartTimeoutSeconds = 900
	}
	if sh.StartTimeoutSeconds < minStartTimeoutSeconds || sh.StartTimeoutSeconds > maxRemoteTimeout {
		bad("selfHosted.startTimeoutSeconds", fmt.Errorf("between %d and %d", minStartTimeoutSeconds, maxRemoteTimeout))
	}
	if sh.JWKSURL == "" {
		sh.JWKSURL = defaultJWKSURL
	}
	if err := checkURL(sh.JWKSURL); err != nil {
		bad("selfHosted.jwksUrl", err)
	}
}

func isDir(p string) bool {
	st, err := os.Stat(p)
	return err == nil && st.IsDir()
}

// AutoMerge is the merge method the provider uses: squash, merge or rebase (GitHub only).
type AutoMerge struct {
	Method string `json:"method"`
}

// RepoConfig maps a Schoty repository (fullName from the run's pipeline snapshot: one the
// profile may use in the issue's project) to a local clone.
type RepoConfig struct {
	Repository   string `json:"repository"`
	Path         string `json:"path"`
	Remote       string `json:"remote,omitempty"`
	Provider     string `json:"provider"`
	APIBase      string `json:"apiBase,omitempty"`
	ProviderRepo string `json:"providerRepo,omitempty"`
	TokenFile    string `json:"tokenFile"`
	// AutoMerge, with the agent profile's mergePolicy auto, requests the provider's
	// auto-merge for pull requests of runs with an approved plan (ADR 0080).
	AutoMerge *AutoMerge `json:"autoMerge,omitempty"`

	token       string
	gitDir      string // Path/.git, a directory
	fingerprint string // gitFingerprint at startup
}

func readSecret(path string) (string, error) {
	b, err := os.ReadFile(path)
	if err != nil {
		return "", err
	}
	v := strings.TrimSpace(string(b))
	if v == "" {
		return "", errors.New("file is empty")
	}
	return v, nil
}

// checkURL accepts https, or http only for loopback hosts (local development).
func checkURL(raw string) error {
	u, err := url.Parse(raw)
	if err != nil || u.Host == "" || u.User != nil || u.RawQuery != "" {
		return errors.New("must be an absolute URL without credentials or query")
	}
	if u.Scheme == "https" {
		return nil
	}
	host := u.Hostname()
	if ip := net.ParseIP(host); u.Scheme == "http" && (host == "localhost" || ip != nil && ip.IsLoopback()) {
		return nil
	}
	return errors.New("must be https (http only for loopback)")
}

func loadConfig(path string) (*Config, error) {
	raw, err := os.ReadFile(path)
	if err != nil {
		return nil, err
	}
	c := &Config{}
	dec := json.NewDecoder(strings.NewReader(string(raw)))
	dec.DisallowUnknownFields()
	if err := dec.Decode(c); err != nil {
		return nil, fmt.Errorf("config: %w", err)
	}
	var errs []error
	bad := func(field string, err error) { errs = append(errs, fmt.Errorf("%s: %w", field, err)) }
	c.Server = strings.TrimSuffix(c.Server, "/")
	if err := checkURL(c.Server); err != nil {
		bad("server", err)
	}
	if c.WorkspaceID == "" {
		bad("workspaceId", errors.New("required"))
	}
	if c.token, err = readSecret(c.TokenFile); err != nil {
		bad("tokenFile", err)
	}
	if c.PollIntervalSeconds == 0 {
		c.PollIntervalSeconds = 30
	}
	if c.MaxConcurrentRuns == 0 {
		c.MaxConcurrentRuns = 1
	}
	if c.PollIntervalSeconds < 1 || c.MaxConcurrentRuns < 1 {
		bad("pollIntervalSeconds/maxConcurrentRuns", errors.New("must be positive"))
	}
	if len(c.Harness) == 0 {
		// The other harnesses run the same way only when this one is the default: a custom
		// or containerized harness needs its own.
		c.Harness = defaultHarness
		if len(c.ResumeHarness) == 0 {
			c.ResumeHarness = defaultResumeHarness
		}
		if len(c.PlanHarness) == 0 {
			c.PlanHarness = defaultPlanHarness
		}
		if len(c.AutonomousHarness) == 0 {
			c.AutonomousHarness = defaultAutonomousHarness
		}
	}
	if c.Autonomy.OutOfPlan == "" {
		c.Autonomy.OutOfPlan = "deny"
	}
	if c.Autonomy.OutOfPlan != "deny" && c.Autonomy.OutOfPlan != "ask" {
		bad("autonomy.outOfPlan", errors.New(`must be "deny" or "ask"`))
	}
	for _, r := range append(c.Autonomy.Allow, c.Autonomy.PlanTools...) {
		if strings.TrimSpace(r) == "" || strings.ContainsAny(r, "\x00\n") || strings.HasPrefix(r, "-") {
			bad("autonomy", fmt.Errorf("invalid permission rule %q", r))
		}
	}
	c.checkSelfHosted(bad)
	if c.Autonomy.FullAccess && c.Executor != "self_hosted" {
		bad("autonomy.fullAccess", errors.New(`only with executor "self_hosted"`))
	}
	if c.MaxQuestions == 0 {
		c.MaxQuestions = 3
	}
	if c.MaxQuestions < 1 || c.MaxQuestions > 10 {
		bad("maxQuestions", errors.New("must be 1 to 10"))
	}
	for _, v := range []struct {
		field             string
		value             *int
		def, least, limit int
	}{
		{"ciPollSeconds", &c.CIPollSeconds, 60, 1, 600},
		{"ciTimeoutSeconds", &c.CITimeoutSeconds, 3600, 60, 6 * 3600},
		{"maxCiFixes", &c.MaxCIFixes, 3, 1, 10},
	} {
		if *v.value == 0 {
			*v.value = v.def
		}
		if *v.value < v.least || *v.value > v.limit {
			bad(v.field, fmt.Errorf("must be %d to %d", v.least, v.limit))
		}
	}
	if c.BranchTemplate == "" {
		c.BranchTemplate = "{key}-{title}"
	}
	if err := validateBranchTemplate(c.BranchTemplate); err != nil {
		bad("branchTemplate", err)
	}
	if c.CommitEmail == "" {
		c.CommitEmail = "schoty-agent@users.noreply.invalid"
	}
	if c.WorkDir == "" {
		c.WorkDir = filepath.Join(os.TempDir(), "schoty-agent")
	}
	for i := range c.Repositories {
		r := &c.Repositories[i]
		field := fmt.Sprintf("repositories[%d]", i)
		if r.Repository == "" {
			bad(field+".repository", errors.New("required"))
		}
		if r.Remote == "" {
			r.Remote = "origin"
		}
		if r.ProviderRepo == "" {
			r.ProviderRepo = r.Repository
		}
		switch r.Provider {
		case "github":
			if r.APIBase == "" {
				r.APIBase = "https://api.github.com"
			}
		case "gitlab":
			if r.APIBase == "" {
				r.APIBase = "https://gitlab.com/api/v4"
			}
		default:
			bad(field+".provider", errors.New("github or gitlab"))
		}
		r.APIBase = strings.TrimSuffix(r.APIBase, "/")
		if m := r.AutoMerge; m != nil && m.Method != "squash" && m.Method != "merge" && (m.Method != "rebase" || r.Provider != "github") {
			bad(field+".autoMerge.method", errors.New("squash or merge (or rebase on GitHub)"))
		}
		if err := checkURL(r.APIBase); err != nil {
			bad(field+".apiBase", err)
		}
		if strings.Count(r.ProviderRepo, "/") < 1 {
			bad(field+".providerRepo", errors.New("owner/name is required"))
		}
		if r.Path, err = filepath.Abs(r.Path); err == nil {
			r.gitDir = filepath.Join(r.Path, ".git")
		}
		if st, err := os.Stat(r.gitDir); err != nil || !st.IsDir() {
			bad(field+".path", errors.New("must be a git clone with a .git directory"))
		} else if r.fingerprint, err = gitFingerprint(context.Background(), r.gitDir); err != nil {
			bad(field+".path", err)
		}
		if r.token, err = readSecret(r.TokenFile); err != nil {
			bad(field+".tokenFile", err)
		}
	}
	roots, err := x509.SystemCertPool()
	if err != nil {
		roots = x509.NewCertPool()
	}
	if c.CAFile != "" {
		pem, err := os.ReadFile(c.CAFile)
		if err != nil || !roots.AppendCertsFromPEM(pem) {
			bad("caFile", errors.New("cannot read a PEM certificate"))
		}
	}
	if len(errs) > 0 {
		return nil, errors.Join(errs...)
	}
	// TLS verification is always on; a private CA is added, never a skip. Redirects are
	// refused so no token header is ever replayed to another host or over http.
	c.http = &http.Client{Timeout: 60 * time.Second, Transport: &http.Transport{
		Proxy: http.ProxyFromEnvironment, TLSClientConfig: &tls.Config{RootCAs: roots, MinVersion: tls.VersionTLS12},
	}, CheckRedirect: refuseRedirect}
	return c, nil
}

// secrets lists every credential the adapter holds, for log redaction and env scrubbing.
func (c *Config) secrets() []string {
	s := []string{c.token}
	for _, r := range c.Repositories {
		s = append(s, r.token)
	}
	return s
}

func refuseRedirect(*http.Request, []*http.Request) error { return errors.New("redirect refused") }

// selectRepo picks the clone for a run: a configured repository the profile may use in the
// issue's project, as the server lists them in the pipeline snapshot.
func (c *Config) selectRepo(snap *snapshot) (*RepoConfig, error) {
	for _, allowed := range snap.Repositories {
		for i := range c.Repositories {
			if c.Repositories[i].Repository == allowed.FullName {
				return &c.Repositories[i], nil
			}
		}
	}
	return nil, errors.New("no configured repository matches the repositories the profile may use in the issue's project")
}
