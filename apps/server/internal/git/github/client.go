package github

import (
	"context"
	"crypto"
	"crypto/rand"
	"crypto/rsa"
	"crypto/sha256"
	"crypto/x509"
	"encoding/base64"
	"encoding/json"
	"encoding/pem"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/netip"
	"net/url"
	"strconv"
	"strings"
	"sync"
	"syscall"
	"time"
)

var (
	ErrUnauthorized = errors.New("github: credential rejected")
	ErrNotFound     = errors.New("github: not found or not accessible")
	ErrBadBaseURL   = errors.New("github: base URL must be https://host[/api/v3]")
	// ErrNonPublic: the host resolved to a private or reserved address that is not allowed.
	ErrNonPublic = errors.New("github: host resolves to a non-public address")
)

// RateLimitError means GitHub asked us to wait until Until.
type RateLimitError struct{ Until time.Time }

func (e *RateLimitError) Error() string {
	return "github: rate limited until " + e.Until.UTC().Format(time.RFC3339)
}

// DefaultAPI is github.com's REST endpoint. GitHub Enterprise Server uses https://host/api/v3.
const DefaultAPI = "https://api.github.com"

// ParseBaseURL accepts only https URLs without credentials, query, or fragment.
func ParseBaseURL(raw string) (*url.URL, error) {
	u, err := url.Parse(strings.TrimRight(raw, "/"))
	if err != nil || u.Scheme != "https" || u.Host == "" || u.User != nil || u.RawQuery != "" || u.Fragment != "" {
		return nil, ErrBadBaseURL
	}
	return u, nil
}

// HTTPClient returns a client that refuses loopback, private, link-local, and other
// non-public addresses unless the host is in allowPrivate (instance configuration,
// SCHOTY_GIT_PRIVATE_HOSTS), and never follows a redirect to another host. TLS
// verification uses system trust and is never disabled.
func HTTPClient(allowPrivate []string) *http.Client {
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
					if err != nil || !publicAddr(ap.Addr()) {
						return fmt.Errorf("%w (%s)", ErrNonPublic, host)
					}
					return nil
				}
			}
			return d.DialContext(ctx, network, addr)
		},
	}
	return &http.Client{Transport: transport, Timeout: 30 * time.Second,
		CheckRedirect: func(req *http.Request, via []*http.Request) error {
			if len(via) >= 3 || req.URL.Host != via[0].URL.Host || req.URL.Scheme != "https" {
				return errors.New("github: redirect refused")
			}
			return nil
		}}
}

// nonPublic lists ranges that are global unicast by syntax but reach private networks:
// CGNAT, IETF protocol assignments, benchmarking, unique-local, and the IPv6 transition
// prefixes that embed an IPv4 address (NAT64, 6to4, Teredo).
var nonPublic = []netip.Prefix{
	netip.MustParsePrefix("100.64.0.0/10"), netip.MustParsePrefix("192.0.0.0/24"), netip.MustParsePrefix("198.18.0.0/15"),
	netip.MustParsePrefix("fc00::/7"), netip.MustParsePrefix("64:ff9b::/96"), netip.MustParsePrefix("64:ff9b:1::/48"),
	netip.MustParsePrefix("2002::/16"), netip.MustParsePrefix("2001::/32"),
}

func publicAddr(a netip.Addr) bool {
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

// TokenSource returns a bearer token for API calls.
type TokenSource interface {
	Token(ctx context.Context) (string, error)
}

// StaticToken is a fine-grained personal access token.
type StaticToken string

func (t StaticToken) Token(context.Context) (string, error) { return string(t), nil }

// AppInstallation mints and caches GitHub App installation tokens.
type AppInstallation struct {
	Base           *url.URL
	HTTP           *http.Client
	AppID          int64
	InstallationID int64
	Key            *rsa.PrivateKey
	Now            func() time.Time

	mu      sync.Mutex
	token   string
	expires time.Time
}

// ParseAppKey reads a GitHub App private key (PKCS#1 or PKCS#8 PEM).
func ParseAppKey(pemBytes []byte) (*rsa.PrivateKey, error) {
	block, _ := pem.Decode(pemBytes)
	if block == nil {
		return nil, errors.New("github: app private key is not PEM")
	}
	if k, err := x509.ParsePKCS1PrivateKey(block.Bytes); err == nil {
		return k, nil
	}
	k, err := x509.ParsePKCS8PrivateKey(block.Bytes)
	if rk, ok := k.(*rsa.PrivateKey); err == nil && ok {
		return rk, nil
	}
	return nil, errors.New("github: app private key must be RSA")
}

func (a *AppInstallation) now() time.Time {
	if a.Now != nil {
		return a.Now()
	}
	return time.Now()
}

// JWT returns the short-lived app assertion (RS256, 9 minutes, backdated 60 s for skew).
func (a *AppInstallation) JWT() (string, error) {
	now := a.now()
	enc := base64.RawURLEncoding
	header := enc.EncodeToString([]byte(`{"alg":"RS256","typ":"JWT"}`))
	claims, _ := json.Marshal(map[string]any{"iat": now.Add(-time.Minute).Unix(), "exp": now.Add(9 * time.Minute).Unix(), "iss": strconv.FormatInt(a.AppID, 10)})
	signing := header + "." + enc.EncodeToString(claims)
	sum := sha256.Sum256([]byte(signing))
	sig, err := rsa.SignPKCS1v15(rand.Reader, a.Key, crypto.SHA256, sum[:])
	if err != nil {
		return "", err
	}
	return signing + "." + enc.EncodeToString(sig), nil
}

func (a *AppInstallation) Token(ctx context.Context) (string, error) {
	a.mu.Lock()
	defer a.mu.Unlock()
	if a.token != "" && a.now().Before(a.expires.Add(-time.Minute)) {
		return a.token, nil
	}
	jwt, err := a.JWT()
	if err != nil {
		return "", err
	}
	c := &Client{Base: a.Base, HTTP: a.HTTP}
	var out struct {
		Token     string    `json:"token"`
		ExpiresAt time.Time `json:"expires_at"`
	}
	if _, err := c.do(ctx, "POST", fmt.Sprintf("/app/installations/%d/access_tokens", a.InstallationID), jwt, "", &out); err != nil {
		if errors.Is(err, ErrNotFound) { // GitHub answers 404 for an installation this App does not have
			return "", ErrUnauthorized
		}
		return "", err
	}
	a.token, a.expires = out.Token, out.ExpiresAt
	return a.token, nil
}

// Client calls the GitHub REST API. Repositories are addressed by numeric id so a
// rename or transfer does not break a mapping.
type Client struct {
	Base   *url.URL
	HTTP   *http.Client
	Tokens TokenSource
}

const maxResponse = 8 << 20

// do performs a request. It returns the response ETag; notModified responses return ("", nil) with etag unchanged.
func (c *Client) do(ctx context.Context, method, path, token, etag string, out any) (string, error) {
	req, err := http.NewRequestWithContext(ctx, method, c.Base.String()+path, nil)
	if err != nil {
		return "", err
	}
	req.Header.Set("Accept", "application/vnd.github+json")
	req.Header.Set("X-GitHub-Api-Version", "2022-11-28")
	req.Header.Set("User-Agent", "schoty-self-hosted")
	if token != "" {
		req.Header.Set("Authorization", "Bearer "+token)
	}
	if etag != "" {
		req.Header.Set("If-None-Match", etag)
	}
	res, err := c.HTTP.Do(req)
	if err != nil {
		return "", err
	}
	defer res.Body.Close()
	body, err := io.ReadAll(io.LimitReader(res.Body, maxResponse+1))
	if err != nil {
		return "", err
	}
	if len(body) > maxResponse {
		return "", fmt.Errorf("github: response from %s too large", path)
	}
	switch {
	case res.StatusCode == http.StatusNotModified:
		return etag, errNotModified
	case res.StatusCode == http.StatusUnauthorized:
		return "", ErrUnauthorized
	case res.StatusCode == http.StatusNotFound:
		return "", ErrNotFound
	case res.StatusCode == http.StatusForbidden || res.StatusCode == http.StatusTooManyRequests:
		if until, ok := rateLimited(res.Header, c.now()); ok {
			return "", &RateLimitError{Until: until}
		}
		return "", ErrNotFound // permission missing for this resource
	case res.StatusCode/100 != 2:
		return "", fmt.Errorf("github: %s %s: HTTP %d", method, path, res.StatusCode)
	}
	if out != nil {
		if err := json.Unmarshal(body, out); err != nil {
			return "", fmt.Errorf("github: decode %s: %w", path, err)
		}
	}
	return res.Header.Get("ETag"), nil
}

var errNotModified = errors.New("github: not modified")

func (c *Client) now() time.Time { return time.Now() }

func rateLimited(h http.Header, now time.Time) (time.Time, bool) {
	if s := h.Get("Retry-After"); s != "" {
		if n, err := strconv.Atoi(s); err == nil {
			return now.Add(time.Duration(n) * time.Second), true
		}
	}
	if h.Get("X-RateLimit-Remaining") == "0" {
		if n, err := strconv.ParseInt(h.Get("X-RateLimit-Reset"), 10, 64); err == nil {
			return time.Unix(n, 0), true
		}
		return now.Add(time.Minute), true
	}
	return time.Time{}, false
}

func (c *Client) get(ctx context.Context, path, etag string, out any) (string, error) {
	token, err := c.Tokens.Token(ctx)
	if err != nil {
		return "", err
	}
	return c.do(ctx, "GET", path, token, etag, out)
}

// RateLimitCheck reads the credential's rate limit; it fails for a rejected credential.
func (c *Client) RateLimitCheck(ctx context.Context) error {
	_, err := c.get(ctx, "/rate_limit", "", nil)
	return err
}

// Repo is the repository identity Schoty stores.
type Repo struct {
	ID       int64  `json:"id"`
	FullName string `json:"full_name"`
	HTMLURL  string `json:"html_url"`
}

// RepoByName resolves owner/name to its stable id.
func (c *Client) RepoByName(ctx context.Context, fullName string) (Repo, error) {
	owner, name, ok := strings.Cut(fullName, "/")
	if !ok || owner == "" || name == "" || strings.ContainsAny(name, "/?#") {
		return Repo{}, ErrNotFound
	}
	var r Repo
	_, err := c.get(ctx, "/repos/"+url.PathEscape(owner)+"/"+url.PathEscape(name), "", &r)
	return r, err
}

type apiPull struct {
	Number    int64     `json:"number"`
	State     string    `json:"state"`
	Draft     bool      `json:"draft"`
	MergedAt  *string   `json:"merged_at"`
	Title     string    `json:"title"`
	Body      *string   `json:"body"`
	HTMLURL   string    `json:"html_url"`
	UpdatedAt time.Time `json:"updated_at"`
	Head      struct {
		Ref string `json:"ref"`
		SHA string `json:"sha"`
	} `json:"head"`
}

func (p apiPull) link(repoID int64) Link {
	state := p.State
	switch {
	case p.MergedAt != nil:
		state = "merged"
	case p.Draft && state == "open":
		state = "draft"
	}
	body := ""
	if p.Body != nil {
		body = *p.Body
	}
	return Link{Kind: "pull_request", RepoID: repoID, RemoteID: strconv.FormatInt(p.Number, 10), URL: p.HTMLURL,
		Title: truncate(p.Title, 300), State: state, HeadSHA: p.Head.SHA, IssueKeys: IssueKeys(p.Head.Ref, p.Title, body), UpdatedAt: p.UpdatedAt}
}

// PullRequest fetches one pull request.
func (c *Client) PullRequest(ctx context.Context, repoID, number int64) (Link, error) {
	var p apiPull
	if _, err := c.get(ctx, fmt.Sprintf("/repositories/%d/pulls/%d", repoID, number), "", &p); err != nil {
		return Link{}, err
	}
	return p.link(repoID), nil
}

// RecentPulls lists the 50 most recently updated pull requests. A matching etag
// returns (nil, etag, nil) without spending rate limit.
func (c *Client) RecentPulls(ctx context.Context, repoID int64, etag string) ([]Link, string, error) {
	var ps []apiPull
	next, err := c.get(ctx, fmt.Sprintf("/repositories/%d/pulls?state=all&sort=updated&direction=desc&per_page=50", repoID), etag, &ps)
	if errors.Is(err, errNotModified) {
		return nil, etag, nil
	} else if err != nil {
		return nil, "", err
	}
	links := make([]Link, len(ps))
	for i, p := range ps {
		links[i] = p.link(repoID)
	}
	return links, next, nil
}

type apiCommit struct {
	SHA     string `json:"sha"`
	HTMLURL string `json:"html_url"`
	Commit  struct {
		Message   string `json:"message"`
		Committer struct {
			Date time.Time `json:"date"`
		} `json:"committer"`
	} `json:"commit"`
}

func (c apiCommit) link(repoID int64) Link {
	subject, _, _ := strings.Cut(c.Commit.Message, "\n")
	return Link{Kind: "commit", RepoID: repoID, RemoteID: c.SHA, URL: c.HTMLURL, Title: truncate(subject, 300), HeadSHA: c.SHA,
		IssueKeys: IssueKeys(c.Commit.Message), UpdatedAt: c.Commit.Committer.Date}
}

// Commit fetches one commit by full or abbreviated SHA.
func (c *Client) Commit(ctx context.Context, repoID int64, sha string) (Link, error) {
	var co apiCommit
	if _, err := c.get(ctx, fmt.Sprintf("/repositories/%d/commits/%s", repoID, url.PathEscape(sha)), "", &co); err != nil {
		return Link{}, err
	}
	return co.link(repoID), nil
}

// RecentCommits lists up to 50 commits on the default branch since the given time.
func (c *Client) RecentCommits(ctx context.Context, repoID int64, since time.Time, etag string) ([]Link, string, error) {
	var cs []apiCommit
	path := fmt.Sprintf("/repositories/%d/commits?per_page=50&since=%s", repoID, url.QueryEscape(since.UTC().Format(time.RFC3339)))
	next, err := c.get(ctx, path, etag, &cs)
	if errors.Is(err, errNotModified) {
		return nil, etag, nil
	} else if err != nil {
		return nil, "", err
	}
	links := make([]Link, len(cs))
	for i, co := range cs {
		links[i] = co.link(repoID)
	}
	return links, next, nil
}

// CIStatus combines commit statuses and, where the credential may read them, check
// runs: failure beats pending beats success; "" means no CI reported.
func (c *Client) CIStatus(ctx context.Context, repoID int64, sha string) (string, error) {
	var combined struct {
		State    string `json:"state"`
		Statuses []any  `json:"statuses"`
	}
	if _, err := c.get(ctx, fmt.Sprintf("/repositories/%d/commits/%s/status", repoID, url.PathEscape(sha)), "", &combined); err != nil {
		return "", err
	}
	states := []string{}
	if len(combined.Statuses) > 0 {
		states = append(states, combined.State)
	}
	var runs struct {
		CheckRuns []struct {
			Status     string  `json:"status"`
			Conclusion *string `json:"conclusion"`
		} `json:"check_runs"`
	}
	_, err := c.get(ctx, fmt.Sprintf("/repositories/%d/commits/%s/check-runs?per_page=100", repoID, url.PathEscape(sha)), "", &runs)
	switch {
	case errors.Is(err, ErrNotFound): // fine-grained tokens cannot read checks
	case err != nil:
		return "", err
	default:
		for _, r := range runs.CheckRuns {
			if r.Status != "completed" || r.Conclusion == nil {
				states = append(states, "pending")
			} else {
				states = append(states, *r.Conclusion)
			}
		}
	}
	return CombineCI(states...), nil
}

// CombineCI reduces CI states to success, failure, pending, or "".
func CombineCI(states ...string) string {
	out := ""
	for _, s := range states {
		switch s {
		case "failure", "error", "timed_out", "cancelled", "action_required", "startup_failure":
			return "failure"
		case "pending", "queued", "in_progress", "waiting", "requested":
			out = "pending"
		case "success", "neutral", "skipped":
			if out == "" {
				out = "success"
			}
		}
	}
	return out
}
