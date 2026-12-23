package github

import (
	"bytes"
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
	"net/http"
	"net/url"
	"schoty/internal/git"
	"strconv"
	"strings"
	"sync"
	"time"
)

// Shared errors and helpers live in package git; these names keep the adapter's API.
var (
	ErrUnauthorized = git.ErrUnauthorized
	ErrNotFound     = git.ErrNotFound
	ErrBadBaseURL   = git.ErrBadBaseURL
	ErrNonPublic    = git.ErrNonPublic
)

type (
	RateLimitError = git.RateLimitError
	Repo           = git.Repo
	Link           = git.Link
)

var (
	ParseBaseURL = git.ParseBaseURL
	HTTPClient   = git.HTTPClient
	CombineCI    = git.CombineCI
	IssueKeys    = git.IssueKeys
	publicAddr   = git.PublicAddr
	truncate     = git.Truncate
)

// DefaultAPI is github.com's REST endpoint. GitHub Enterprise Server uses https://host/api/v3.
const DefaultAPI = "https://api.github.com"

// TokenSource returns a bearer token for API calls.
type TokenSource interface {
	Token(ctx context.Context) (string, error)
}

// StaticToken is a fine-grained personal access token.
type StaticToken string

// Token refuses an empty token: without one GitHub answers public requests anonymously, and the connection would look healthy.
func (t StaticToken) Token(context.Context) (string, error) {
	if t == "" {
		return "", ErrUnauthorized
	}
	return string(t), nil
}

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
	if _, err := c.do(ctx, "POST", fmt.Sprintf("/app/installations/%d/access_tokens", a.InstallationID), jwt, "", nil, &out); err != nil {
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
func (c *Client) do(ctx context.Context, method, path, token, etag string, in, out any) (string, error) {
	var payload io.Reader
	if in != nil {
		raw, err := json.Marshal(in)
		if err != nil {
			return "", err
		}
		payload = bytes.NewReader(raw)
	}
	req, err := http.NewRequestWithContext(ctx, method, c.Base.String()+path, payload)
	if err != nil {
		return "", err
	}
	if in != nil {
		req.Header.Set("Content-Type", "application/json")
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
	case res.StatusCode == http.StatusUnprocessableEntity:
		return "", errUnprocessable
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

var (
	errNotModified   = errors.New("github: not modified")
	errUnprocessable = errors.New("github: unprocessable")
)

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
	return c.do(ctx, "GET", path, token, etag, nil, out)
}

// RateLimitCheck reads the credential's rate limit; it fails for a rejected credential.
func (c *Client) RateLimitCheck(ctx context.Context) error {
	_, err := c.get(ctx, "/rate_limit", "", nil)
	return err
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

// Checks lists commit statuses (latest per context) and, where the credential may read
// them, check runs, at most git.MaxChecks.
func (c *Client) Checks(ctx context.Context, repoID int64, sha string) ([]git.Check, error) {
	var combined struct {
		Statuses []struct {
			Context   string    `json:"context"`
			State     string    `json:"state"`
			TargetURL *string   `json:"target_url"`
			UpdatedAt time.Time `json:"updated_at"`
		} `json:"statuses"`
	}
	if _, err := c.get(ctx, fmt.Sprintf("/repositories/%d/commits/%s/status?per_page=100", repoID, url.PathEscape(sha)), "", &combined); err != nil {
		return nil, err
	}
	var checks []git.Check
	for _, st := range combined.Statuses {
		checks = append(checks, git.Check{Name: truncate(st.Context, 200), Status: CombineCI(st.State), URL: deref(st.TargetURL), UpdatedAt: st.UpdatedAt})
	}
	var runs struct {
		CheckRuns []struct {
			Name        string     `json:"name"`
			Status      string     `json:"status"`
			Conclusion  *string    `json:"conclusion"`
			HTMLURL     string     `json:"html_url"`
			StartedAt   *time.Time `json:"started_at"`
			CompletedAt *time.Time `json:"completed_at"`
		} `json:"check_runs"`
	}
	_, err := c.get(ctx, fmt.Sprintf("/repositories/%d/commits/%s/check-runs?per_page=100", repoID, url.PathEscape(sha)), "", &runs)
	switch {
	case errors.Is(err, ErrNotFound): // fine-grained tokens cannot read checks
	case err != nil:
		return nil, err
	default:
		for _, r := range runs.CheckRuns {
			ch := git.Check{Name: truncate(r.Name, 200), Status: "pending", URL: r.HTMLURL}
			if r.Status == "completed" && r.Conclusion != nil {
				ch.Status = CombineCI(*r.Conclusion)
			}
			if r.CompletedAt != nil {
				ch.UpdatedAt = *r.CompletedAt
			} else if r.StartedAt != nil {
				ch.UpdatedAt = *r.StartedAt
			}
			checks = append(checks, ch)
		}
	}
	if len(checks) > git.MaxChecks {
		checks = checks[:git.MaxChecks]
	}
	return checks, nil
}

func deref(p *string) string {
	if p == nil {
		return ""
	}
	return *p
}

// CheckCredential proves the credential works: an installation token can be minted (GitHub refuses that without the
// App's key), or a personal token can read its own user, which needs a valid token unlike the rate limit. An
// installation token has no user, so it is not asked for one.
func (c *Client) CheckCredential(ctx context.Context) error {
	if _, ok := c.Tokens.(StaticToken); ok {
		_, err := c.get(ctx, "/user", "", nil)
		if errors.Is(err, ErrNotFound) {
			return ErrUnauthorized
		}
		return err
	}
	if _, err := c.RepoByName(ctx, "-/-"); err != nil && !errors.Is(err, ErrNotFound) {
		return err
	}
	return c.RateLimitCheck(ctx)
}

// Repo reads a repository by id.
func (c *Client) Repo(ctx context.Context, repoID int64) (Repo, error) {
	var r Repo
	_, err := c.get(ctx, fmt.Sprintf("/repositories/%d", repoID), "", &r)
	return r, err
}

// CreateBranch creates refs/heads/name at the head of base (Contents: write).
func (c *Client) CreateBranch(ctx context.Context, repoID int64, name, base string) (string, error) {
	var ref struct {
		Object struct {
			SHA string `json:"sha"`
		} `json:"object"`
	}
	if _, err := c.get(ctx, fmt.Sprintf("/repositories/%d/git/ref/heads/%s", repoID, escapeRef(base)), "", &ref); err != nil {
		return "", err
	}
	token, err := c.Tokens.Token(ctx)
	if err != nil {
		return "", err
	}
	_, err = c.do(ctx, "POST", fmt.Sprintf("/repositories/%d/git/refs", repoID), token, "",
		map[string]string{"ref": "refs/heads/" + name, "sha": ref.Object.SHA}, nil)
	if errors.Is(err, errUnprocessable) {
		return "", git.ErrExists
	}
	return ref.Object.SHA, err
}

// BranchURL is the branch's page on the host.
func (c *Client) BranchURL(r Repo, name string) string {
	return r.HTMLURL + "/tree/" + escapeRef(name)
}

// escapeRef escapes each path segment of a ref name.
func escapeRef(name string) string {
	parts := strings.Split(name, "/")
	for i, p := range parts {
		parts[i] = url.PathEscape(p)
	}
	return strings.Join(parts, "/")
}
