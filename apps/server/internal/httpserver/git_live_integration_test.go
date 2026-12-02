//go:build integration && live

package httpserver_test

import (
	"os"
	"strings"
	"testing"

	"atlas/internal/git/github"
	"atlas/internal/httpserver"
	"atlas/internal/tenancy"
)

// TestGitHubLive runs against real GitHub (make test-github-live). The fixture repository
// has pull request #1 titled "START-1 ..." with a successful "fixture-ci" commit status.
// It needs ATLAS_LIVE_GITHUB_TOKEN_FILE (a fine-grained read-only token for that
// repository only) and ATLAS_LIVE_GITHUB_REPO (owner/name).
func TestGitHubLive(t *testing.T) {
	raw, err := os.ReadFile(os.Getenv("ATLAS_LIVE_GITHUB_TOKEN_FILE"))
	repoName := os.Getenv("ATLAS_LIVE_GITHUB_REPO")
	if err != nil || repoName == "" {
		t.Fatal("set ATLAS_LIVE_GITHUB_TOKEN_FILE and ATLAS_LIVE_GITHUB_REPO")
	}
	token := strings.TrimSpace(string(raw))
	cfg := &tenancy.GitConfig{MasterKey: make([]byte, 32), HTTP: github.HTTPClient(nil)} // production SSRF policy
	d, owner, org, _, _ := bootServer(t, httpserver.Deps{Git: cfg})
	poller := tenancy.New(d.App)
	poller.EnableGit(*cfg)

	var start string
	for _, id := range projectIDs(t, owner, org) {
		p := org + "/projects/" + id
		if row, _ := issueRequest(t, owner, 200, "GET", p, nil, "", ""); row["key"] == "START" {
			start = p
		}
	}
	if start == "" {
		t.Fatal("starter project not found")
	}
	issue, issuePath := createGraphIssue(t, owner, org, start, "Live-fixture", nil)
	if issue["key"] != "START-1" {
		t.Fatalf("expected START-1, got %v", issue["key"])
	}

	conns := org + "/git/connections"
	if out, _ := issueRequest(t, owner, 422, "POST", conns, fieldObject{"name": "GitHub", "kind": "pat", "token": "github_pat_invalid"}, "", ""); out["code"] != "git_credential_rejected" {
		t.Fatalf("invalid token: %v", out)
	}
	created, _ := issueRequest(t, owner, 201, "POST", conns, fieldObject{"name": "GitHub", "kind": "pat", "token": token}, "", "")
	conn := created["connection"].(map[string]any)
	issueRequest(t, owner, 404, "POST", org+"/git/repositories", fieldObject{"connectionId": conn["id"], "fullName": "torvalds/linux-not-a-repo"}, "", "")
	repo, _ := issueRequest(t, owner, 201, "POST", org+"/git/repositories", fieldObject{"connectionId": conn["id"], "fullName": repoName}, "", "")
	issueRequest(t, owner, 204, "PUT", start+"/repositories/"+repo["id"].(string), nil, "", "")

	// LAN polling links the PR by the key in its title and reads its commit status.
	if err := poller.PollGitRepositories(t.Context()); err != nil {
		t.Fatal(err)
	}
	links := gitLinks(t, owner, issuePath)
	var pr map[string]any
	for _, l := range links {
		if l["kind"] == "pull_request" && l["remoteId"] == "1" {
			pr = l
		}
	}
	if pr == nil {
		t.Fatalf("PR #1 not linked by polling: %v", links)
	}
	if pr["state"] != "open" || pr["source"] != "key" || !strings.HasPrefix(pr["url"].(string), "https://github.com/"+repoName+"/pull/1") {
		t.Fatalf("PR link: %v", pr)
	}
	// The first poll links the PR; its head commit's CI is read on the next poll or a refresh.
	refreshed, _ := issueRequest(t, owner, 200, "POST", issuePath+"/git-links/refresh", nil, "", "")
	for _, raw := range refreshed["items"].([]any) {
		if l := raw.(map[string]any); l["remoteId"] == "1" && l["ciStatus"] != "success" {
			t.Fatalf("CI status after refresh: %v", l)
		}
	}
	// An explicit commit link fetched from GitHub.
	commit, _ := issueRequest(t, owner, 201, "POST", issuePath+"/git-links", fieldObject{"repositoryId": repo["id"], "commit": pr["headSha"]}, "", "")
	if commit["kind"] != "commit" || commit["source"] != "explicit" || commit["ciStatus"] != "success" {
		t.Fatalf("commit link: %v", commit)
	}
	t.Logf("linked %s PR #1 (%s) and commit %s with CI %s", repoName, pr["state"], commit["remoteId"], commit["ciStatus"])
}
