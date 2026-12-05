// Package git holds what the Git host adapters (GitHub, GitLab) share: normalized
// links and checks, the provider interface, errors, issue-key parsing, and the
// SSRF-guarded HTTP client (ADRs 0032 and 0039).
package git

import (
	"context"
	"crypto/tls"
	"crypto/x509"
	"errors"
	"fmt"
	"net"
	"net/http"
	"net/netip"
	"net/url"
	"regexp"
	"strings"
	"syscall"
	"time"
)

var (
	ErrUnauthorized = errors.New("git: credential rejected")
	ErrNotFound     = errors.New("git: not found or not accessible")
	ErrBadBaseURL   = errors.New("git: base URL must be an https URL without credentials, query, or fragment")
	// ErrNonPublic: the host resolved to a private or reserved address that is not allowed.
	ErrNonPublic = errors.New("git: host resolves to a non-public address")
	// ErrExists: the object (a branch) already exists on the host.
	ErrExists = errors.New("git: already exists")
)

// RateLimitError means the host asked us to wait until Until.
type RateLimitError struct{ Until time.Time }

func (e *RateLimitError) Error() string {
	return "git: rate limited until " + e.Until.UTC().Format(time.RFC3339)
}

// Repo is the repository identity Schoty stores.
type Repo struct {
	ID            int64  `json:"id"`
	FullName      string `json:"full_name"`
	HTMLURL       string `json:"html_url"`
	DefaultBranch string `json:"default_branch"`
}

// Check is one CI job, check run, or commit status context on a commit.
type Check struct {
	Name      string
	Status    string // success | failure | pending
	URL       string // https on the host, or "" when absent or unsafe
	UpdatedAt time.Time
}

// MaxChecks bounds the checks stored per commit.
const MaxChecks = 50

// Link is a normalized reference from a repository object to issue keys.
type Link struct {
	Kind      string // "pull_request" | "commit" | "branch"; webhooks also "status" | "check_suite" | "check"
	RepoID    int64  // provider repository id (stable across renames)
	RemoteID  string // PR/MR number, commit sha, or branch name
	URL       string // provider URL, validated https by the caller's host policy
	Title     string // PR title or commit subject, truncated
	State     string // open | closed | merged | draft (PRs)
	HeadSHA   string
	IssueKeys []string // candidate keys; resolved only within the connection's mapped projects
	CIStatus  string   // combined: success | failure | pending
	Checks    []Check  // individual checks for HeadSHA (check and status events carry one)
	PRNumbers []int64  // check events: PRs whose head is HeadSHA
	UpdatedAt time.Time
}

// Provider is one Git host API, bound to a connection's credential.
type Provider interface {
	CheckCredential(ctx context.Context) error
	RepoByName(ctx context.Context, fullName string) (Repo, error)
	Repo(ctx context.Context, repoID int64) (Repo, error)
	PullRequest(ctx context.Context, repoID, number int64) (Link, error)
	Commit(ctx context.Context, repoID int64, sha string) (Link, error)
	// RecentPulls and RecentCommits return (nil, etag, nil) when nothing changed.
	RecentPulls(ctx context.Context, repoID int64, etag string) ([]Link, string, error)
	RecentCommits(ctx context.Context, repoID int64, since time.Time, etag string) ([]Link, string, error)
	Checks(ctx context.Context, repoID int64, sha string) ([]Check, error)
	// CreateBranch creates name at the head of base and returns the new head SHA.
	// An existing branch is ErrExists.
	CreateBranch(ctx context.Context, repoID int64, name, base string) (string, error)
	BranchURL(repo Repo, name string) string
}

// ParseBaseURL accepts only https URLs without credentials, query, or fragment.
func ParseBaseURL(raw string) (*url.URL, error) {
	u, err := url.Parse(strings.TrimRight(raw, "/"))
	if err != nil || u.Scheme != "https" || u.Host == "" || u.User != nil || u.RawQuery != "" || u.Fragment != "" {
		return nil, ErrBadBaseURL
	}
	return u, nil
}

// LoadRoots returns the system roots plus a PEM bundle (SCHOTY_GIT_CA_FILE) for Git
// hosts behind a private certificate authority. An empty bundle path means system roots.
func LoadRoots(pemBytes []byte) (*x509.CertPool, error) {
	pool, err := x509.SystemCertPool()
	if err != nil || pool == nil {
		pool = x509.NewCertPool()
	}
	if len(pemBytes) > 0 && !pool.AppendCertsFromPEM(pemBytes) {
		return nil, errors.New("git: CA file has no PEM certificates")
	}
	return pool, nil
}

// HTTPClient returns a client that refuses loopback, private, link-local, and other
// non-public addresses unless the host is in allowPrivate (instance configuration,
// SCHOTY_GIT_PRIVATE_HOSTS), and never follows a redirect to another host. TLS
// verification is never disabled; roots nil means system trust.
func HTTPClient(allowPrivate []string, roots ...*x509.CertPool) *http.Client {
	allowed := map[string]bool{}
	for _, h := range allowPrivate {
		allowed[strings.ToLower(strings.TrimSpace(h))] = true
	}
	dialer := &net.Dialer{Timeout: 10 * time.Second}
	transport := &http.Transport{
		Proxy:               nil,
		TLSHandshakeTimeout: 10 * time.Second,
		MaxIdleConnsPerHost: 4,
		DialContext: func(ctx context.Context, network, addr string) (net.Conn, error) {
			host, _, err := net.SplitHostPort(addr)
			if err != nil {
				return nil, err
			}
			d := *dialer
			if !allowed[strings.ToLower(host)] {
				d.Control = func(_, address string, _ syscall.RawConn) error {
					ap, err := netip.ParseAddrPort(address)
					if err != nil || !PublicAddr(ap.Addr()) {
						return fmt.Errorf("%w (%s)", ErrNonPublic, host)
					}
					return nil
				}
			}
			return d.DialContext(ctx, network, addr)
		},
	}
	if len(roots) > 0 && roots[0] != nil {
		transport.TLSClientConfig = &tls.Config{RootCAs: roots[0], MinVersion: tls.VersionTLS12}
	}
	return &http.Client{Transport: transport, Timeout: 30 * time.Second,
		CheckRedirect: func(req *http.Request, via []*http.Request) error {
			if len(via) >= 3 || req.URL.Host != via[0].URL.Host || req.URL.Scheme != "https" {
				return errors.New("git: redirect refused")
			}
			return nil
		}}
}

// nonPublic lists ranges that are global unicast by syntax but reach private networks or
// no one: "this network", CGNAT, IETF protocol assignments, the 6to4 relay anycast,
// benchmarking, reserved (with broadcast), IPv4-compatible IPv6, discard-only,
// documentation, unique-local and deprecated site-local, and the IPv6 transition prefixes
// that embed an IPv4 address (NAT64, 6to4, Teredo).
var nonPublic = []netip.Prefix{
	netip.MustParsePrefix("0.0.0.0/8"), netip.MustParsePrefix("100.64.0.0/10"), netip.MustParsePrefix("192.0.0.0/24"), netip.MustParsePrefix("192.0.2.0/24"),
	netip.MustParsePrefix("192.88.99.0/24"), netip.MustParsePrefix("198.18.0.0/15"), netip.MustParsePrefix("198.51.100.0/24"),
	netip.MustParsePrefix("203.0.113.0/24"), netip.MustParsePrefix("240.0.0.0/4"),
	netip.MustParsePrefix("::/96"), netip.MustParsePrefix("100::/64"), netip.MustParsePrefix("2001:db8::/32"),
	netip.MustParsePrefix("fc00::/7"), netip.MustParsePrefix("fec0::/10"), netip.MustParsePrefix("64:ff9b::/96"),
	netip.MustParsePrefix("64:ff9b:1::/48"), netip.MustParsePrefix("2002::/16"), netip.MustParsePrefix("2001::/32"),
}

// PublicAddr reports whether a is a public unicast address.
func PublicAddr(a netip.Addr) bool {
	a = a.Unmap()
	if !a.IsGlobalUnicast() || a.IsPrivate() || a.IsLoopback() || a.IsLinkLocalUnicast() {
		return false
	}
	for _, p := range nonPublic {
		if p.Contains(a) {
			return false
		}
	}
	return true
}

var issueKey = regexp.MustCompile(`\b[A-Z][A-Z0-9]{1,9}-[1-9][0-9]{0,15}\b`)

// MaxIssueKeys bounds keys taken from one object; each costs a database lookup.
const MaxIssueKeys = 50

// IssueKeys returns up to MaxIssueKeys unique issue-key candidates in order of appearance.
func IssueKeys(texts ...string) []string {
	var keys []string
	seen := map[string]bool{}
	for _, t := range texts {
		for _, k := range issueKey.FindAllString(t, -1) {
			if seen[k] {
				continue
			}
			seen[k] = true
			if keys = append(keys, k); len(keys) == MaxIssueKeys {
				return keys
			}
		}
	}
	return keys
}

// CombineCI reduces CI states to success, failure, pending, or "".
func CombineCI(states ...string) string {
	out := ""
	for _, s := range states {
		switch s {
		case "failure", "error", "timed_out", "cancelled", "canceled", "action_required", "startup_failure", "failed":
			return "failure"
		case "pending", "queued", "in_progress", "waiting", "requested", "running", "created", "preparing", "waiting_for_resource", "scheduled":
			out = "pending"
		case "success", "neutral", "skipped":
			if out == "" {
				out = "success"
			}
		}
	}
	return out
}

// CombineChecks is the combined status of individual checks.
func CombineChecks(checks []Check) string {
	states := make([]string, len(checks))
	for i, c := range checks {
		states[i] = c.Status
	}
	return CombineCI(states...)
}

// Truncate cuts s to n runes.
func Truncate(s string, n int) string {
	if r := []rune(s); len(r) > n {
		return string(r[:n])
	}
	return s
}
