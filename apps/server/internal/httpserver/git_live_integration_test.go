//go:build integration && live

package httpserver_test

import (
	"encoding/json"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"schoty/internal/git/github"
	"schoty/internal/httpserver"
	"schoty/internal/tenancy"
)

// TestGitHubLive runs against real GitHub (task test-github-live). The fixture repository
// has pull request #1 titled "START-1 ..." with a successful "fixture-ci" commit status.
// It needs SCHOTY_LIVE_GITHUB_REPO (owner/name) and either SCHOTY_LIVE_GITHUB_TOKEN_FILE (a
// fine-grained read-only token for that repository only) or SCHOTY_LIVE_GITHUB_APP_DIR (a
// registered GitHub App installed on that repository only: app.json with appId and
// installationId, and key.pem).
func TestGitHubLive(t *testing.T) {
	t.Parallel()
	repoName := os.Getenv("SCHOTY_LIVE_GITHUB_REPO")
	if repoName == "" {
		t.Fatal("set SCHOTY_LIVE_GITHUB_REPO")
	}
	var credential, rejected fieldObject
	if dir := os.Getenv("SCHOTY_LIVE_GITHUB_APP_DIR"); dir != "" {
		var app struct{ AppID, InstallationID int64 }
		raw, err := os.ReadFile(filepath.Join(dir, "app.json"))
		if err == nil {
			err = json.Unmarshal(raw, &app)
		}
		key, kerr := os.ReadFile(filepath.Join(dir, "key.pem"))
		if err != nil || kerr != nil || app.AppID == 0 || app.InstallationID == 0 {
			t.Fatalf("read GitHub App credentials: %v %v", err, kerr)
		}
		credential = fieldObject{"name": "GitHub App", "kind": "app", "appId": app.AppID, "installationId": app.InstallationID, "privateKey": string(key)}
		// GitHub refuses a token for an installation this App does not have.
		rejected = fieldObject{"name": "GitHub App", "kind": "app", "appId": app.AppID, "installationId": 1, "privateKey": string(key)}
	} else {
		raw, err := os.ReadFile(os.Getenv("SCHOTY_LIVE_GITHUB_TOKEN_FILE"))
		if err != nil {
			t.Fatal("set SCHOTY_LIVE_GITHUB_TOKEN_FILE or SCHOTY_LIVE_GITHUB_APP_DIR")
		}
		credential = fieldObject{"name": "GitHub", "kind": "pat", "token": strings.TrimSpace(string(raw))}
		rejected = fieldObject{"name": "GitHub", "kind": "pat", "token": "github_pat_invalid"}
	}
	cfg := &tenancy.GitConfig{MasterKey: make([]byte, 32), HTTP: github.HTTPClient(nil)} // production SSRF policy
	d, owner, workspace, _, _ := bootServer(t, httpserver.Deps{Git: cfg})
	poller := tenancy.New(d.App)
	poller.EnableGit(*cfg)

	var start string
	for _, id := range projectIDs(t, owner, workspace) {
		p := workspace + "/projects/" + id
		if row, _ := issueRequest(t, owner, 200, "GET", p, nil, "", ""); row["key"] == "START" {
			start = p
		}
	}
	if start == "" {
		t.Fatal("starter project not found")
	}
	issue, issuePath := createGraphIssue(t, owner, workspace, start, "Live-fixture", nil)
	if issue["key"] != "START-1" {
		t.Fatalf("expected START-1, got %v", issue["key"])
	}

	conns := workspace + "/git/connections"
	if out, _ := issueRequest(t, owner, 422, "POST", conns, rejected, "", ""); out["code"] != "git_credential_rejected" {
		t.Fatalf("invalid credential: %v", out)
	}
	created, _ := issueRequest(t, owner, 201, "POST", conns, credential, "", "")
	conn := created["connection"].(map[string]any)
	issueRequest(t, owner, 404, "POST", workspace+"/git/repositories", fieldObject{"connectionId": conn["id"], "fullName": "torvalds/linux-not-a-repo"}, "", "")
	repo, _ := issueRequest(t, owner, 201, "POST", workspace+"/git/repositories", fieldObject{"connectionId": conn["id"], "fullName": repoName}, "", "")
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
	t.Logf("%s connection: linked %s PR #1 (%s) and commit %s with CI %s", credential["kind"], repoName, pr["state"], commit["remoteId"], commit["ciStatus"])
}
