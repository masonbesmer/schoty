// Package gitlab is the GitLab (gitlab.com and self-managed) adapter: REST API v4
// with a personal, group, or project access token, and token-authenticated webhooks
// (ADR 0039).
package gitlab

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"strconv"
	"strings"
	"time"

	"schoty/internal/git"
)

// DefaultAPI is gitlab.com's REST endpoint. Self-managed GitLab uses https://host/api/v4.
const DefaultAPI = "https://gitlab.com/api/v4"

// Client calls the GitLab REST API. Projects are addressed by numeric id so a rename
// or transfer does not break a mapping.
type Client struct {
	Base  *url.URL
	HTTP  *http.Client
	Token string
	Now   func() time.Time
}

const maxResponse = 8 << 20

var (
	errNotModified = errors.New("gitlab: not modified")
	errConflict    = errors.New("gitlab: conflict")
)

func (c *Client) now() time.Time {
	if c.Now != nil {
		return c.Now()
	}
	return time.Now()
}

func (c *Client) do(ctx context.Context, method, path, etag string, in, out any) (string, error) {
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
	req.Header.Set("Accept", "application/json")
	req.Header.Set("User-Agent", "schoty-self-hosted")
	req.Header.Set("Authorization", "Bearer "+c.Token)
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
		return "", fmt.Errorf("gitlab: response from %s too large", path)
	}
	switch {
	case res.StatusCode == http.StatusNotModified:
		return etag, errNotModified
	case res.StatusCode == http.StatusUnauthorized:
		return "", git.ErrUnauthorized
	case res.StatusCode == http.StatusNotFound, res.StatusCode == http.StatusForbidden:
		return "", git.ErrNotFound
	case res.StatusCode == http.StatusTooManyRequests:
		return "", &git.RateLimitError{Until: c.retryAt(res.Header)}
	case res.StatusCode == http.StatusBadRequest && method == "POST", res.StatusCode == http.StatusConflict:
		return "", errConflict
	case res.StatusCode/100 != 2:
		return "", fmt.Errorf("gitlab: %s %s: HTTP %d", method, path, res.StatusCode)
	}
	if out != nil {
		if err := json.Unmarshal(body, out); err != nil {
			return "", fmt.Errorf("gitlab: decode %s: %w", path, err)
		}
	}
	return res.Header.Get("ETag"), nil
}

// retryAt reads Retry-After, then RateLimit-Reset; a minute when neither is usable.
func (c *Client) retryAt(h http.Header) time.Time {
	if n, err := strconv.Atoi(h.Get("Retry-After")); err == nil && n >= 0 {
		return c.now().Add(time.Duration(n) * time.Second)
	}
	if n, err := strconv.ParseInt(h.Get("RateLimit-Reset"), 10, 64); err == nil {
		return time.Unix(n, 0)
	}
	return c.now().Add(time.Minute)
}

func (c *Client) get(ctx context.Context, path, etag string, out any) (string, error) {
	return c.do(ctx, "GET", path, etag, nil, out)
}

// CheckCredential reads the token's user (bot users for group and project tokens).
func (c *Client) CheckCredential(ctx context.Context) error {
	_, err := c.get(ctx, "/user", "", nil)
	if errors.Is(err, git.ErrNotFound) {
		return git.ErrUnauthorized
	}
	return err
}

type apiProject struct {
	ID                int64  `json:"id"`
	PathWithNamespace string `json:"path_with_namespace"`
	WebURL            string `json:"web_url"`
	DefaultBranch     string `json:"default_branch"`
}

func (p apiProject) repo() git.Repo {
	return git.Repo{ID: p.ID, FullName: p.PathWithNamespace, HTMLURL: p.WebURL, DefaultBranch: p.DefaultBranch}
}

// RepoByName resolves group/subgroup/project to its stable id.
func (c *Client) RepoByName(ctx context.Context, fullName string) (git.Repo, error) {
	parts := strings.Split(fullName, "/")
	if len(parts) < 2 || len(fullName) > 255 || strings.ContainsAny(fullName, "?#%\\ ") {
		return git.Repo{}, git.ErrNotFound
	}
	for _, p := range parts {
		if p == "" || p == "." || p == ".." {
			return git.Repo{}, git.ErrNotFound
		}
	}
	var p apiProject
	if _, err := c.get(ctx, "/projects/"+url.PathEscape(fullName), "", &p); err != nil {
		return git.Repo{}, err
	}
	return p.repo(), nil
}

// Repo reads a project by id.
func (c *Client) Repo(ctx context.Context, repoID int64) (git.Repo, error) {
	var p apiProject
	if _, err := c.get(ctx, fmt.Sprintf("/projects/%d", repoID), "", &p); err != nil {
		return git.Repo{}, err
	}
	return p.repo(), nil
}

type apiMR struct {
	IID          int64     `json:"iid"`
	State        string    `json:"state"` // opened, closed, merged, locked
	Draft        bool      `json:"draft"`
	WIP          bool      `json:"work_in_progress"`
	Title        string    `json:"title"`
	Description  *string   `json:"description"`
	WebURL       string    `json:"web_url"`
	UpdatedAt    time.Time `json:"updated_at"`
	SourceBranch string    `json:"source_branch"`
	SHA          string    `json:"sha"`
}

func mrState(state string, draft bool) string {
	switch state {
	case "merged":
		return "merged"
	case "closed", "locked":
		return "closed"
	}
	if draft {
		return "draft"
	}
	return "open"
}

func (m apiMR) link(repoID int64) git.Link {
	desc := ""
	if m.Description != nil {
		desc = *m.Description
	}
	return git.Link{Kind: "pull_request", RepoID: repoID, RemoteID: strconv.FormatInt(m.IID, 10), URL: m.WebURL,
		Title: git.Truncate(m.Title, 300), State: mrState(m.State, m.Draft || m.WIP), HeadSHA: m.SHA,
		IssueKeys: git.IssueKeys(m.SourceBranch, m.Title, desc), UpdatedAt: m.UpdatedAt}
}

// PullRequest fetches one merge request by its project-scoped iid.
func (c *Client) PullRequest(ctx context.Context, repoID, iid int64) (git.Link, error) {
	var m apiMR
	if _, err := c.get(ctx, fmt.Sprintf("/projects/%d/merge_requests/%d", repoID, iid), "", &m); err != nil {
		return git.Link{}, err
	}
	return m.link(repoID), nil
}

// RecentPulls lists the 50 most recently updated merge requests.
func (c *Client) RecentPulls(ctx context.Context, repoID int64, etag string) ([]git.Link, string, error) {
	var ms []apiMR
	next, err := c.get(ctx, fmt.Sprintf("/projects/%d/merge_requests?state=all&order_by=updated_at&sort=desc&per_page=50", repoID), etag, &ms)
	if errors.Is(err, errNotModified) {
		return nil, etag, nil
	} else if err != nil {
		return nil, "", err
	}
	links := make([]git.Link, len(ms))
	for i, m := range ms {
		links[i] = m.link(repoID)
	}
	return links, next, nil
}

type apiCommit struct {
	ID            string    `json:"id"`
	Title         string    `json:"title"`
	Message       string    `json:"message"`
	WebURL        string    `json:"web_url"`
	CommittedDate time.Time `json:"committed_date"`
}

func (co apiCommit) link(repoID int64) git.Link {
	subject := co.Title
	if subject == "" {
		subject, _, _ = strings.Cut(co.Message, "\n")
	}
	return git.Link{Kind: "commit", RepoID: repoID, RemoteID: co.ID, URL: co.WebURL, Title: git.Truncate(subject, 300), HeadSHA: co.ID,
		IssueKeys: git.IssueKeys(co.Message), UpdatedAt: co.CommittedDate}
}

// Commit fetches one commit by SHA.
func (c *Client) Commit(ctx context.Context, repoID int64, sha string) (git.Link, error) {
	var co apiCommit
	if _, err := c.get(ctx, fmt.Sprintf("/projects/%d/repository/commits/%s", repoID, url.PathEscape(sha)), "", &co); err != nil {
		return git.Link{}, err
	}
	return co.link(repoID), nil
}

// RecentCommits lists up to 50 commits on the default branch since the given time.
func (c *Client) RecentCommits(ctx context.Context, repoID int64, since time.Time, etag string) ([]git.Link, string, error) {
	var cs []apiCommit
	path := fmt.Sprintf("/projects/%d/repository/commits?per_page=50&since=%s", repoID, url.QueryEscape(since.UTC().Format(time.RFC3339)))
	next, err := c.get(ctx, path, etag, &cs)
	if errors.Is(err, errNotModified) {
		return nil, etag, nil
	} else if err != nil {
		return nil, "", err
	}
	links := make([]git.Link, len(cs))
	for i, co := range cs {
		links[i] = co.link(repoID)
	}
	return links, next, nil
}

// Checks lists the commit's statuses: pipeline jobs and external statuses, latest per
// name, at most git.MaxChecks. Manual jobs that never ran are left out.
func (c *Client) Checks(ctx context.Context, repoID int64, sha string) ([]git.Check, error) {
	var sts []struct {
		Name       string     `json:"name"`
		Status     string     `json:"status"`
		TargetURL  *string    `json:"target_url"`
		CreatedAt  time.Time  `json:"created_at"`
		FinishedAt *time.Time `json:"finished_at"`
		StartedAt  *time.Time `json:"started_at"`
	}
	if _, err := c.get(ctx, fmt.Sprintf("/projects/%d/repository/commits/%s/statuses?all=false&per_page=100", repoID, url.PathEscape(sha)), "", &sts); err != nil {
		return nil, err
	}
	latest := map[string]int{}
	var checks []git.Check
	for _, st := range sts {
		status := git.CombineCI(st.Status)
		if status == "" {
			continue
		}
		at := st.CreatedAt
		if st.FinishedAt != nil {
			at = *st.FinishedAt
		} else if st.StartedAt != nil {
			at = *st.StartedAt
		}
		ch := git.Check{Name: git.Truncate(st.Name, 200), Status: status, UpdatedAt: at}
		if st.TargetURL != nil {
			ch.URL = *st.TargetURL
		}
		if i, ok := latest[ch.Name]; ok {
			if at.After(checks[i].UpdatedAt) {
				checks[i] = ch
			}
			continue
		}
		if len(checks) == git.MaxChecks {
			continue
		}
		latest[ch.Name] = len(checks)
		checks = append(checks, ch)
	}
	return checks, nil
}

// CreateBranch creates name from base (api scope, Developer role or higher).
func (c *Client) CreateBranch(ctx context.Context, repoID int64, name, base string) (string, error) {
	var out struct {
		Commit struct {
			ID string `json:"id"`
		} `json:"commit"`
	}
	_, err := c.do(ctx, "POST", fmt.Sprintf("/projects/%d/repository/branches", repoID), "", map[string]string{"branch": name, "ref": base}, &out)
	if errors.Is(err, errConflict) {
		// GitLab answers 400 both for an existing branch and an unknown ref.
		if _, gerr := c.get(ctx, fmt.Sprintf("/projects/%d/repository/branches/%s", repoID, url.PathEscape(name)), "", nil); gerr == nil {
			return "", git.ErrExists
		}
		return "", git.ErrNotFound
	}
	return out.Commit.ID, err
}

// BranchURL is the branch's page on the host.
func (c *Client) BranchURL(r git.Repo, name string) string {
	parts := strings.Split(name, "/")
	for i, p := range parts {
		parts[i] = url.PathEscape(p)
	}
	return r.HTMLURL + "/-/tree/" + strings.Join(parts, "/")
}
