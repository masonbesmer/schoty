//go:build integration

package httpserver_test

import (
	"encoding/json"
	"encoding/pem"
	"fmt"
	"net/http"
	"net/http/httptest"
	"net/url"
	"strings"
	"sync"
	"testing"
	"time"

	"schoty/internal/git"
	"schoty/internal/httpserver"
	"schoty/internal/tenancy"
)

const gitlabToken = "glpat-fixture-only"

// fakeGitLab serves the API v4 calls Schoty makes for project group/app (id 42).
type fakeGitLab struct {
	mu       sync.Mutex
	web      string
	mrs      []map[string]any
	statuses map[string][]map[string]any
	branches map[string]bool
}

func (f *fakeGitLab) handler() http.Handler {
	mux := http.NewServeMux()
	write := func(w http.ResponseWriter, v any) { _ = json.NewEncoder(w).Encode(v) }
	auth := func(h func(http.ResponseWriter, *http.Request)) http.HandlerFunc {
		return func(w http.ResponseWriter, r *http.Request) {
			if r.Header.Get("Authorization") != "Bearer "+gitlabToken {
				w.WriteHeader(401)
				return
			}
			f.mu.Lock()
			defer f.mu.Unlock()
			h(w, r)
		}
	}
	project := map[string]any{"id": 42, "path_with_namespace": "group/app", "default_branch": "main"}
	mux.HandleFunc("GET /api/v4/user", auth(func(w http.ResponseWriter, _ *http.Request) { write(w, map[string]any{"id": 1}) }))
	mux.HandleFunc("GET /api/v4/projects/{id}", auth(func(w http.ResponseWriter, r *http.Request) {
		if id := r.PathValue("id"); id != "group/app" && id != "42" {
			w.WriteHeader(404)
			return
		}
		project["web_url"] = f.web + "/group/app"
		write(w, project)
	}))
	mux.HandleFunc("GET /api/v4/projects/42/merge_requests", auth(func(w http.ResponseWriter, _ *http.Request) { write(w, f.mrs) }))
	mux.HandleFunc("GET /api/v4/projects/42/merge_requests/{iid}", auth(func(w http.ResponseWriter, r *http.Request) {
		for _, mr := range f.mrs {
			if fmt.Sprint(mr["iid"]) == r.PathValue("iid") {
				write(w, mr)
				return
			}
		}
		w.WriteHeader(404)
	}))
	mux.HandleFunc("GET /api/v4/projects/42/repository/commits", auth(func(w http.ResponseWriter, _ *http.Request) {
		write(w, []any{map[string]any{"id": otherSHA, "title": "ENG-2 polish", "message": "ENG-2 polish\n\nbody",
			"web_url": f.web + "/group/app/-/commit/" + otherSHA, "committed_date": time.Now().UTC()}})
	}))
	mux.HandleFunc("GET /api/v4/projects/42/repository/commits/{sha}/statuses", auth(func(w http.ResponseWriter, r *http.Request) {
		write(w, append([]map[string]any{}, f.statuses[r.PathValue("sha")]...))
	}))
	mux.HandleFunc("GET /api/v4/projects/42/repository/commits/{sha}", auth(func(w http.ResponseWriter, r *http.Request) {
		write(w, map[string]any{"id": r.PathValue("sha"), "title": "Manual", "message": "Manual", "web_url": f.web + "/group/app/-/commit/" + r.PathValue("sha"),
			"committed_date": time.Now().UTC()})
	}))
	mux.HandleFunc("POST /api/v4/projects/42/repository/branches", auth(func(w http.ResponseWriter, r *http.Request) {
		var in struct{ Branch, Ref string }
		_ = json.NewDecoder(r.Body).Decode(&in)
		if f.branches[in.Branch] || in.Ref != "main" {
			w.WriteHeader(400)
			return
		}
		f.branches[in.Branch] = true
		w.WriteHeader(201)
		write(w, map[string]any{"name": in.Branch, "commit": map[string]any{"id": headSHA}})
	}))
	mux.HandleFunc("GET /api/v4/projects/42/repository/branches/{name}", auth(func(w http.ResponseWriter, r *http.Request) {
		if !f.branches[r.PathValue("name")] {
			w.WriteHeader(404)
			return
		}
		write(w, map[string]any{"name": r.PathValue("name")})
	}))
	return mux
}

func (f *fakeGitLab) mr(iid int, title, branch, sha, state string, updated time.Time) map[string]any {
	return map[string]any{"iid": iid, "state": state, "title": title, "description": "", "source_branch": branch, "sha": sha,
		"web_url": fmt.Sprintf("%s/group/app/-/merge_requests/%d", f.web, iid), "updated_at": updated}
}

func gitlabDelivery(t *testing.T, c *client, path, token, event, id string, payload any) int {
	t.Helper()
	body, _ := json.Marshal(payload)
	req, _ := http.NewRequest("POST", c.srv.URL+path, strings.NewReader(string(body)))
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("X-Gitlab-Event", event)
	req.Header.Set("X-Gitlab-Event-UUID", id)
	req.Header.Set("X-Gitlab-Token", token)
	res, err := c.srv.Client().Do(req)
	if err != nil {
		t.Fatal(err)
	}
	res.Body.Close()
	return res.StatusCode
}

// GitLab on a private address behind a private CA: allowed only through the operator's
// allowlist and CA bundle (B01, B02).
func TestGitLabIntegration(t *testing.T) {
	fake := &fakeGitLab{statuses: map[string][]map[string]any{}, branches: map[string]bool{}}
	gl := httptest.NewTLSServer(fake.handler())
	defer gl.Close()
	fake.web = gl.URL
	host, _ := url.Parse(gl.URL)
	roots, err := git.LoadRoots(pem.EncodeToMemory(&pem.Block{Type: "CERTIFICATE", Bytes: gl.Certificate().Raw}))
	if err != nil {
		t.Fatal(err)
	}
	cfg := &tenancy.GitConfig{MasterKey: make([]byte, 32), HTTP: git.HTTPClient([]string{host.Hostname()}, roots)}
	d, owner, workspace, _, _ := bootServer(t, httpserver.Deps{Git: cfg})
	poller := tenancy.New(d.App)
	poller.EnableGit(*cfg)

	team := createTeamFixture(t, owner, workspace, "eng", "Engineering")
	eng := createProjectFixture(t, owner, workspace, team, "eng", "ENG", "Engineering")
	_, eng1Path := createGraphIssue(t, owner, workspace, eng, "Engine-one", nil)
	_, eng2Path := createGraphIssue(t, owner, workspace, eng, "Engine-two", nil)

	conns := workspace + "/git/connections"
	api := gl.URL + "/api/v4"
	issueRequest(t, owner, 422, "POST", conns, fieldObject{"name": "GitLab", "provider": "gitlab", "kind": "app", "appId": 1, "installationId": 1,
		"privateKey": "x", "baseUrl": api}, "", "")
	if out, _ := issueRequest(t, owner, 422, "POST", conns, fieldObject{"name": "GitLab", "provider": "gitlab", "kind": "pat", "token": "wrong", "baseUrl": api}, "", ""); out["code"] != "git_credential_rejected" {
		t.Fatalf("bad token: %v", out)
	}
	created, _ := issueRequest(t, owner, 201, "POST", conns, fieldObject{"name": "GitLab", "provider": "gitlab", "kind": "pat", "token": gitlabToken, "baseUrl": api}, "", "")
	conn := created["connection"].(map[string]any)
	secret, hook := created["webhookSecret"].(string), conn["webhookPath"].(string)
	if conn["provider"] != "gitlab" {
		t.Fatalf("connection: %v", conn)
	}
	repo, _ := issueRequest(t, owner, 201, "POST", workspace+"/git/repositories", fieldObject{"connectionId": conn["id"], "fullName": "group/app"}, "", "")
	if repo["providerRepoId"] != 42.0 || repo["htmlUrl"] != gl.URL+"/group/app" {
		t.Fatalf("repository: %v", repo)
	}
	repoID := repo["id"].(string)
	issueRequest(t, owner, 204, "PUT", eng+"/repositories/"+repoID, nil, "", "")

	now := time.Now().UTC().Truncate(time.Second)
	mrHook := func(title, state string, at time.Time) map[string]any {
		return map[string]any{"object_kind": "merge_request", "project": map[string]any{"id": 42}, "object_attributes": map[string]any{
			"iid": 3, "state": state, "title": title, "url": gl.URL + "/group/app/-/merge_requests/3", "source_branch": "ENG-1-login",
			"updated_at": at.Format("2006-01-02 15:04:05 UTC"), "last_commit": map[string]any{"id": headSHA}}}
	}
	if code := gitlabDelivery(t, owner, hook, "wrong", "Merge Request Hook", "cccccccc-0001", mrHook("Login", "opened", now)); code != 401 {
		t.Fatalf("wrong token: %d", code)
	}
	if code := gitlabDelivery(t, owner, hook, secret, "Merge Request Hook", "cccccccc-0002", mrHook("Login", "opened", now)); code != 202 {
		t.Fatalf("delivery: %d", code)
	}
	links := gitLinks(t, owner, eng1Path)
	if len(links) != 1 || links[0]["state"] != "open" || links[0]["remoteId"] != "3" || links[0]["repositoryName"] != "group/app" {
		t.Fatalf("ENG-1 links: %v", links)
	}
	gitlabDelivery(t, owner, hook, secret, "Merge Request Hook", "cccccccc-0002", mrHook("Replayed", "merged", now.Add(time.Hour)))
	if l := gitLinks(t, owner, eng1Path); l[0]["state"] != "open" {
		t.Fatalf("replay applied: %v", l[0])
	}
	gitlabDelivery(t, owner, hook, secret, "Merge Request Hook", "cccccccc-0003", mrHook("Login", "merged", now.Add(time.Minute)))
	if l := gitLinks(t, owner, eng1Path); l[0]["state"] != "merged" {
		t.Fatalf("merge: %v", l[0])
	}
	job := map[string]any{"object_kind": "build", "project_id": 42, "sha": headSHA, "build_name": "test", "build_status": "failed", "build_id": 5,
		"build_created_at": now.Format("2006-01-02 15:04:05 UTC"), "build_finished_at": now.Add(time.Minute).Format(time.RFC3339),
		"repository": map[string]any{"homepage": gl.URL + "/group/app"}}
	gitlabDelivery(t, owner, hook, secret, "Job Hook", "cccccccc-0004", job)
	if l := gitLinks(t, owner, eng1Path); l[0]["ciStatus"] != "failure" {
		t.Fatalf("job hook: %v", l[0])
	}
	if code := gitlabDelivery(t, owner, hook, secret, "Issue Hook", "cccccccc-0005", map[string]any{}); code != 202 {
		t.Fatalf("unsupported event: %d", code)
	}

	// Explicit merge request link and polling (MRs, commits, job statuses).
	fake.mu.Lock()
	fake.mrs = []map[string]any{fake.mr(9, "Refactor", "refactor", otherSHA, "opened", now)}
	fake.statuses[otherSHA] = []map[string]any{{"name": "test", "status": "success", "created_at": now}}
	fake.mu.Unlock()
	explicit, _ := issueRequest(t, owner, 201, "POST", eng2Path+"/git-links", fieldObject{"repositoryId": repoID, "pullRequest": 9}, "", "")
	if explicit["ciStatus"] != "success" || explicit["url"] != gl.URL+"/group/app/-/merge_requests/9" {
		t.Fatalf("explicit: %v", explicit)
	}
	if err := poller.PollGitRepositories(t.Context()); err != nil {
		t.Fatal(err)
	}
	if l := gitLinks(t, owner, eng2Path); len(l) != 2 {
		t.Fatalf("ENG-2 should have the MR and the polled commit: %v", l)
	}

	// Branch creation through GitLab (B03).
	issueRequest(t, owner, 200, "PATCH", conns+"/"+conn["id"].(string), fieldObject{"branchCreation": true}, "", "")
	branch, _ := issueRequest(t, owner, 201, "POST", eng2Path+"/git-branches", fieldObject{"repositoryId": repoID}, "", "")
	if branch["remoteId"] != "ENG-2-engine-two" || branch["url"] != gl.URL+"/group/app/-/tree/ENG-2-engine-two" || branch["headSha"] != headSHA {
		t.Fatalf("branch: %v", branch)
	}
	if out, _ := issueRequest(t, owner, 409, "POST", eng2Path+"/git-branches", fieldObject{"repositoryId": repoID}, "", ""); out["code"] != "git_branch_exists" {
		t.Fatalf("existing: %v", out)
	}
}
