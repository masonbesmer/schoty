//go:build integration

package httpserver_test

import (
	"crypto/hmac"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"
	"time"

	"schoty/internal/httpserver"
	"schoty/internal/tenancy"
)

const (
	fakeToken = "github_pat_fixture_only"
	headSHA   = "1111111111111111111111111111111111111111"
	otherSHA  = "2222222222222222222222222222222222222222"
)

// fakeGitHub serves the REST calls Schoty makes, for repository acme/widgets (id 42).
type fakeGitHub struct {
	mu          sync.Mutex
	pulls       []map[string]any
	ci          map[string]string
	calls       map[string]int
	rateLimited bool
	sawETag     bool
	web         string // the server's own https origin, like GitHub Enterprise Server
	branches    map[string]string
}

func (f *fakeGitHub) pull(n int, title, ref, sha string, updated time.Time) map[string]any {
	return map[string]any{"number": n, "state": "open", "draft": false, "merged_at": nil, "title": title, "body": "",
		"html_url": fmt.Sprintf("%s/acme/widgets/pull/%d", f.web, n), "updated_at": updated, "head": map[string]any{"ref": ref, "sha": sha}}
}

func (f *fakeGitHub) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.calls[r.URL.Path]++
	if r.Header.Get("Authorization") != "Bearer "+fakeToken {
		w.WriteHeader(401)
		return
	}
	if f.rateLimited {
		w.Header().Set("X-RateLimit-Remaining", "0")
		w.Header().Set("X-RateLimit-Reset", fmt.Sprint(time.Now().Add(time.Hour).Unix()))
		w.WriteHeader(403)
		return
	}
	write := func(v any) { _ = json.NewEncoder(w).Encode(v) }
	switch p := r.URL.Path; {
	case p == "/repositories/42":
		write(map[string]any{"id": 42, "full_name": "acme/widgets", "html_url": f.web + "/acme/widgets", "default_branch": "main"})
	case strings.HasPrefix(p, "/repositories/42/git/ref/heads/"):
		name := strings.TrimPrefix(p, "/repositories/42/git/ref/heads/")
		if name == "main" {
			write(map[string]any{"object": map[string]any{"sha": headSHA}})
			return
		}
		if sha, ok := f.branches[name]; ok {
			write(map[string]any{"object": map[string]any{"sha": sha}})
			return
		}
		w.WriteHeader(404)
	case p == "/repositories/42/git/refs" && r.Method == "POST":
		var in struct{ Ref, SHA string }
		_ = json.NewDecoder(r.Body).Decode(&in)
		name := strings.TrimPrefix(in.Ref, "refs/heads/")
		if _, ok := f.branches[name]; ok || in.SHA != headSHA {
			w.WriteHeader(422)
			return
		}
		if f.branches == nil {
			f.branches = map[string]string{}
		}
		f.branches[name] = in.SHA
		w.WriteHeader(201)
		write(map[string]any{"ref": in.Ref, "object": map[string]any{"sha": in.SHA}})
	case p == "/rate_limit":
		write(map[string]any{})
	case p == "/user":
		write(map[string]any{"id": 7, "login": "octo"})
	case p == "/repos/acme/widgets":
		write(map[string]any{"id": 42, "full_name": "acme/widgets", "html_url": f.web + "/acme/widgets"})
	case p == "/repositories/42/pulls":
		etag := fmt.Sprintf(`"pulls-%d"`, len(f.pulls))
		if r.Header.Get("If-None-Match") == etag {
			f.sawETag = true
			w.WriteHeader(304)
			return
		}
		w.Header().Set("ETag", etag)
		write(f.pulls)
	case strings.HasPrefix(p, "/repositories/42/pulls/"):
		for _, pr := range f.pulls {
			if fmt.Sprint("/repositories/42/pulls/", pr["number"]) == p {
				write(pr)
				return
			}
		}
		w.WriteHeader(404)
	case p == "/repositories/42/commits":
		write([]any{map[string]any{"sha": otherSHA, "html_url": f.web + "/acme/widgets/commit/" + otherSHA,
			"commit": map[string]any{"message": "ENG-2 polish\n\nbody", "committer": map[string]any{"date": time.Now().UTC()}}}})
	case strings.HasSuffix(p, "/status"):
		sha := strings.Split(p, "/")[4]
		state, ok := f.ci[sha]
		if !ok {
			write(map[string]any{"state": "pending", "statuses": []any{}})
			return
		}
		write(map[string]any{"state": state, "statuses": []any{map[string]any{"state": state, "context": "ci", "updated_at": time.Now().UTC()}}})
	case strings.HasSuffix(p, "/check-runs"):
		w.WriteHeader(403) // fine-grained tokens cannot read checks
	case strings.HasPrefix(p, "/repositories/42/commits/"):
		sha := strings.TrimPrefix(p, "/repositories/42/commits/")
		write(map[string]any{"sha": sha, "html_url": f.web + "/acme/widgets/commit/" + sha,
			"commit": map[string]any{"message": "Manual commit", "committer": map[string]any{"date": time.Now().UTC()}}})
	default:
		w.WriteHeader(404)
	}
}

func signedDelivery(t *testing.T, c *client, path, secret, event, id string, payload any) int {
	t.Helper()
	body, _ := json.Marshal(payload)
	mac := hmac.New(sha256.New, []byte(secret))
	mac.Write(body)
	req, _ := http.NewRequest("POST", c.srv.URL+path, strings.NewReader(string(body)))
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("X-GitHub-Event", event)
	req.Header.Set("X-GitHub-Delivery", id)
	req.Header.Set("X-Hub-Signature-256", "sha256="+hex.EncodeToString(mac.Sum(nil)))
	res, err := c.srv.Client().Do(req)
	if err != nil {
		t.Fatal(err)
	}
	res.Body.Close()
	return res.StatusCode
}

func gitLinks(t *testing.T, c *client, issuePath string) []map[string]any {
	t.Helper()
	out, _ := issueRequest(t, c, 200, "GET", issuePath+"/git-links", nil, "", "")
	var links []map[string]any
	for _, l := range out["items"].([]any) {
		links = append(links, l.(map[string]any))
	}
	return links
}

func TestGitHubIntegration(t *testing.T) {
	t.Parallel()
	fake := &fakeGitHub{ci: map[string]string{}, calls: map[string]int{}}
	gh := httptest.NewTLSServer(fake)
	defer gh.Close()
	fake.web = gh.URL
	key := make([]byte, 32)
	cfg := &tenancy.GitConfig{MasterKey: key, HTTP: gh.Client()}
	d, owner, workspace, workspaceB, _ := bootServer(t, httpserver.Deps{Git: cfg})
	poller := tenancy.New(d.App)
	poller.EnableGit(*cfg)

	eng := createProjectFixture(t, owner, workspace, "eng", "ENG", "Engineering")
	sec := createProjectFixture(t, owner, workspace, "sec", "SEC", "Security")
	eng1, eng1Path := createGraphIssue(t, owner, workspace, eng, "Engine-one", nil)
	_, eng2Path := createGraphIssue(t, owner, workspace, eng, "Engine-two", nil)
	_, sec1Path := createGraphIssue(t, owner, workspace, sec, "Secret-one", nil)
	viewer, viewerID := registerWorkspaceMember(t, owner, workspace, "viewer@example.com", "member")
	grantFixture(t, owner, eng, viewerID, "viewer")

	// Connections: workspace owners and admins only; credentials are checked and never returned.
	conns := workspace + "/git/connections"
	issueRequest(t, viewer, 403, "POST", conns, fieldObject{"name": "GitHub", "kind": "pat", "token": fakeToken, "baseUrl": gh.URL}, "", "")
	if out, _ := issueRequest(t, owner, 422, "POST", conns, fieldObject{"name": "GitHub", "kind": "pat", "token": "wrong", "baseUrl": gh.URL}, "", ""); out["code"] != "git_credential_rejected" {
		t.Fatalf("bad token: %v", out)
	}
	issueRequest(t, owner, 422, "POST", conns, fieldObject{"name": "GitHub", "kind": "pat", "token": fakeToken, "baseUrl": strings.Replace(gh.URL, "https", "http", 1)}, "", "")
	// Without a value the host would answer public requests anonymously, so nothing is sent; a refusal names the field.
	calls := len(fake.calls)
	for _, c := range []struct {
		body  fieldObject
		field string
	}{
		{fieldObject{"kind": "pat", "token": "  \t "}, "token"},
		{fieldObject{"kind": "app", "appId": 1, "installationId": 2, "privateKey": " \n"}, "privateKey"},
		{fieldObject{"kind": "app", "appId": 1, "installationId": 2, "privateKey": "not a key"}, "privateKey"},
	} {
		c.body["name"], c.body["baseUrl"] = "GitHub", gh.URL
		if out, _ := issueRequest(t, owner, 422, "POST", conns, c.body, "", ""); out["fieldErrors"].([]any)[0].(map[string]any)["field"] != c.field {
			t.Fatalf("%v: %v", c.body, out)
		}
	}
	if len(fake.calls) != calls {
		t.Fatal("a credential without a value reached the host")
	}
	// A host that cannot be found, or does not answer, is about the address and not about Schoty.
	for _, host := range []string{"https://git.invalid/api", "https://127.0.0.1:1"} {
		out, _ := issueRequest(t, owner, 422, "POST", conns, fieldObject{"name": "GitHub", "kind": "pat", "token": fakeToken, "baseUrl": host}, "", "")
		if out["code"] != "git_host_unreachable" || out["fieldErrors"].([]any)[0].(map[string]any)["field"] != "baseUrl" || strings.Contains(fmt.Sprint(out), "lookup") {
			t.Fatalf("%s: %v", host, out)
		}
	}
	created, _ := issueRequest(t, owner, 201, "POST", conns, fieldObject{"name": "GitHub", "kind": "pat", "token": fakeToken, "baseUrl": gh.URL}, "", "")
	secret := created["webhookSecret"].(string)
	conn := created["connection"].(map[string]any)
	hook := conn["webhookPath"].(string)
	listed, res := issueRequest(t, owner, 200, "GET", conns, nil, "", "")
	if raw := fmt.Sprint(listed); strings.Contains(raw, fakeToken) || strings.Contains(raw, secret) || res == nil {
		t.Fatal("connection list leaked a credential or webhook secret")
	}
	if other, _ := issueRequest(t, owner, 200, "GET", workspaceB+"/git/connections", nil, "", ""); len(other["items"].([]any)) != 0 {
		t.Fatal("another workspace sees the connection")
	}

	// Repositories resolve through the connection; mapping scopes key resolution.
	repos := workspace + "/git/repositories"
	issueRequest(t, owner, 404, "POST", repos, fieldObject{"connectionId": conn["id"], "fullName": "acme/missing"}, "", "")
	repo, _ := issueRequest(t, owner, 201, "POST", repos, fieldObject{"connectionId": conn["id"], "fullName": "acme/widgets"}, "", "")
	issueRequest(t, owner, 409, "POST", repos, fieldObject{"connectionId": conn["id"], "fullName": "acme/widgets"}, "", "")
	if repo["providerRepoId"] != 42.0 {
		t.Fatalf("repository: %v", repo)
	}
	repoID := repo["id"].(string)
	issueRequest(t, viewer, 403, "PUT", eng+"/repositories/"+repoID, nil, "", "")
	issueRequest(t, owner, 204, "PUT", eng+"/repositories/"+repoID, nil, "", "")
	if mapped, _ := issueRequest(t, viewer, 200, "GET", eng+"/repositories", nil, "", ""); len(mapped["items"].([]any)) != 1 {
		t.Fatalf("project repositories: %v", mapped)
	}

	// Automation on CI failures and merged pull requests (V3-5): runs start in the webhook's transaction.
	ciRule, _ := issueRequest(t, owner, 201, "POST", eng+"/automations", fieldObject{"name": "CI", "draft": definition(map[string]any{"type": "git.ci", "statuses": []string{"failure"}},
		[]map[string]any{{"id": "note", "type": "action", "action": map[string]any{"type": "issue.comment", "text": "CI failed"}}}, [3]string{"trigger", "note", ""})}, "", "")
	publish(t, owner, eng+"/automations/"+ciRule["id"].(string), ciRule["version"])
	// Webhook: bad signature and unknown connection are 401; ENG-1 links, SEC-1 (unmapped project) does not.
	now := time.Now().UTC().Truncate(time.Second)
	pr := map[string]any{"repository": map[string]any{"id": 42}, "pull_request": fake.pull(7, "ENG-1 Fix login, see SEC-1", "eng-1-login", headSHA, now)}
	if code := signedDelivery(t, owner, hook, "wrong-secret", "pull_request", "aaaaaaaa-0001", pr); code != 401 {
		t.Fatalf("bad signature: %d", code)
	}
	// The webhook URLs of Schoty 1 and of Schoty 2 and 3, which providers already store, still reach the same
	// handler (ADR 0083, ADR 0182).
	for _, legacy := range []string{strings.Replace(hook, "/api/v4/workspaces/", "/api/v1/orgs/", 1), strings.Replace(hook, "/api/v4/", "/api/v2/", 1)} {
		if code := signedDelivery(t, owner, legacy, "wrong-secret", "pull_request", "aaaaaaaa-0001", pr); legacy == hook || code != 401 {
			t.Fatalf("legacy webhook URL %s: %d", legacy, code)
		}
	}
	if code := signedDelivery(t, owner, strings.Replace(hook, conn["id"].(string), "01a20000-0000-7000-8000-000000000000", 1), secret, "pull_request", "aaaaaaaa-0002", pr); code != 401 {
		t.Fatalf("unknown connection: %d", code)
	}
	if code := signedDelivery(t, owner, hook, secret, "pull_request", "aaaaaaaa-0003", pr); code != 202 {
		t.Fatalf("delivery: %d", code)
	}
	links := gitLinks(t, owner, eng1Path)
	if len(links) != 1 || links[0]["title"] != "ENG-1 Fix login, see SEC-1" || links[0]["state"] != "open" || links[0]["source"] != "key" {
		t.Fatalf("ENG-1 links: %v", links)
	}
	if l := gitLinks(t, owner, sec1Path); len(l) != 0 {
		t.Fatalf("key linked an issue in an unmapped project: %v", l)
	}
	if l := gitLinks(t, viewer, eng1Path); len(l) != 1 {
		t.Fatal("project reader cannot see links")
	}
	// Replayed delivery id with altered content is ignored; an older payload never overwrites newer state.
	replay := map[string]any{"repository": map[string]any{"id": 42}, "pull_request": fake.pull(7, "ENG-1 Replayed", "eng-1-login", headSHA, now.Add(time.Hour))}
	signedDelivery(t, owner, hook, secret, "pull_request", "aaaaaaaa-0003", replay)
	stale := map[string]any{"repository": map[string]any{"id": 42}, "pull_request": fake.pull(7, "ENG-1 Old title", "eng-1-login", headSHA, now.Add(-time.Hour))}
	signedDelivery(t, owner, hook, secret, "pull_request", "aaaaaaaa-0004", stale)
	if l := gitLinks(t, owner, eng1Path); l[0]["title"] != "ENG-1 Fix login, see SEC-1" {
		t.Fatalf("replay or stale delivery changed the link: %v", l[0]["title"])
	}
	status := map[string]any{"repository": map[string]any{"id": 42}, "sha": headSHA, "context": "ci", "state": "failure", "updated_at": now}
	signedDelivery(t, owner, hook, secret, "status", "aaaaaaaa-0005", status)
	if l := gitLinks(t, owner, eng1Path); l[0]["ciStatus"] != "failure" {
		t.Fatalf("status event: %v", l[0])
	}
	if n := count(t, d, `SELECT count(*) FROM automation_runs WHERE rule_id = $1 AND issue_id = $2`, ciRule["id"], eng1["id"]); n != 1 {
		t.Fatalf("CI failure started %d automation runs, want 1", n)
	}
	// A replayed older status (new delivery id, old payload) does not turn CI green.
	replayed := map[string]any{"repository": map[string]any{"id": 42}, "sha": headSHA, "context": "ci", "state": "success", "updated_at": now.Add(-time.Hour)}
	signedDelivery(t, owner, hook, secret, "status", "aaaaaaaa-0015", replayed)
	if l := gitLinks(t, owner, eng1Path); l[0]["ciStatus"] != "failure" {
		t.Fatalf("stale status replaced newer CI: %v", l[0])
	}
	// Checks combine per context regardless of delivery order (V3-2): another context's
	// success keeps the failure; the failing context turning green makes CI green.
	check := func(id, context, state string, at time.Time) {
		signedDelivery(t, owner, hook, secret, "status", id, map[string]any{"repository": map[string]any{"id": 42}, "sha": headSHA,
			"context": context, "state": state, "updated_at": at, "target_url": "https://ci.example/" + context})
	}
	check("aaaaaaaa-0020", "lint", "success", now.Add(time.Minute))
	if l := gitLinks(t, owner, eng1Path); l[0]["ciStatus"] != "failure" || len(l[0]["checks"].([]any)) != 2 {
		t.Fatalf("lint success must not hide ci failure: %v", l[0])
	}
	check("aaaaaaaa-0021", "ci", "success", now.Add(2*time.Minute))
	check("aaaaaaaa-0022", "ci", "failure", now.Add(-time.Hour))
	l0 := gitLinks(t, owner, eng1Path)[0]
	if l0["ciStatus"] != "success" || l0["ciUpdatedAt"] == nil || l0["ciStale"] != false {
		t.Fatalf("fixed ci context: %v", l0)
	}
	if c := l0["checks"].([]any)[0].(map[string]any); c["name"] != "ci" || c["status"] != "success" || c["url"] != "https://ci.example/ci" {
		t.Fatalf("check: %v", c)
	}
	for i := range 52 {
		check(fmt.Sprintf("aaaaaaaa-1%03d", i), fmt.Sprintf("job-%02d", i), "success", now)
	}
	if n := len(gitLinks(t, owner, eng1Path)[0]["checks"].([]any)); n != 50 {
		t.Fatalf("checks per commit are bounded: %d", n)
	}
	if _, err := d.Owner.Exec(t.Context(), `UPDATE git_links SET ci_updated_at = now() - interval '1 hour' WHERE head_sha = $1`, headSHA); err != nil {
		t.Fatal(err)
	}
	if l := gitLinks(t, owner, eng1Path); l[0]["ciStale"] != true {
		t.Fatalf("CI older than two poll intervals on an open PR is stale: %v", l[0])
	}
	check("aaaaaaaa-0023", "ci", "failure", now.Add(3*time.Minute))
	// A delivery whose URL points off the GitHub host is not linked.
	forged := map[string]any{"repository": map[string]any{"id": 42}, "pull_request": fake.pull(8, "ENG-2 Phish", "eng-2", otherSHA, now)}
	forged["pull_request"].(map[string]any)["html_url"] = "https://evil.example/acme/widgets/pull/8"
	signedDelivery(t, owner, hook, secret, "pull_request", "aaaaaaaa-0016", forged)
	if l := gitLinks(t, owner, eng2Path); len(l) != 0 {
		t.Fatalf("off-host URL was linked: %v", l)
	}
	if code := signedDelivery(t, owner, hook, secret, "issues", "aaaaaaaa-0006", map[string]any{}); code != 202 {
		t.Fatalf("unsupported event: %d", code)
	}
	var outbox int
	if err := d.Owner.QueryRow(t.Context(), `SELECT count(*) FROM outbox_events WHERE type = 'issue.git_links_changed' AND resource_id = $1`, eng1["id"]).Scan(&outbox); err != nil || outbox < 2 {
		t.Fatalf("link change events: %d %v", outbox, err)
	}

	// Explicit links: editors only, repository must be mapped to the issue's project.
	fake.mu.Lock()
	fake.pulls = []map[string]any{fake.pull(7, "ENG-1 Fix login, see SEC-1", "eng-1-login", headSHA, now), fake.pull(9, "Refactor", "refactor", otherSHA, now)}
	fake.ci[otherSHA] = "success"
	fake.mu.Unlock()
	issueRequest(t, viewer, 403, "POST", eng2Path+"/git-links", fieldObject{"repositoryId": repoID, "pullRequest": 9}, "", "")
	issueRequest(t, owner, 422, "POST", sec1Path+"/git-links", fieldObject{"repositoryId": repoID, "pullRequest": 9}, "", "")
	// Both or neither: the problem names the link fields, not the connection settings (QA A11-4).
	for _, body := range []fieldObject{{"repositoryId": repoID, "pullRequest": 9, "commit": otherSHA}, {"repositoryId": repoID}} {
		out, _ := issueRequest(t, owner, 422, "POST", eng2Path+"/git-links", body, "", "")
		if fields, _ := out["fieldErrors"].([]any); out["title"] != "Give exactly one of pullRequest and commit." || len(fields) != 2 {
			t.Fatalf("link with %v: %v", body, out)
		}
	}
	explicit, _ := issueRequest(t, owner, 201, "POST", eng2Path+"/git-links", fieldObject{"repositoryId": repoID, "pullRequest": 9}, "", "")
	if explicit["source"] != "explicit" || explicit["ciStatus"] != "success" || explicit["repositoryName"] != "acme/widgets" {
		t.Fatalf("explicit link: %v", explicit)
	}
	issueRequest(t, owner, 404, "POST", eng2Path+"/git-links", fieldObject{"repositoryId": repoID, "pullRequest": 404}, "", "")

	// Polling: links commit keys, refreshes CI, and uses the ETag on the next poll.
	fake.mu.Lock()
	fake.ci[headSHA] = "success"
	fake.mu.Unlock()
	if err := poller.PollGitRepositories(t.Context()); err != nil {
		t.Fatal(err)
	}
	if l := gitLinks(t, owner, eng1Path); l[0]["ciStatus"] != "success" {
		t.Fatalf("poll did not refresh CI: %v", l[0])
	}
	if l := gitLinks(t, owner, eng2Path); len(l) != 2 {
		t.Fatalf("ENG-2 should have the explicit PR and the polled commit: %v", l)
	}
	if _, err := d.Owner.Exec(t.Context(), `UPDATE git_repositories SET next_poll_at = now()`); err != nil {
		t.Fatal(err)
	}
	if err := poller.PollGitRepositories(t.Context()); err != nil || !fake.sawETag {
		t.Fatalf("second poll did not send If-None-Match: %v", err)
	}

	// A key link someone removed stays removed: a later delivery for the same pull request does not
	// link it again, while linking it explicitly does (QA A11-2).
	keyLink := gitLinks(t, owner, eng1Path)[0]["id"].(string)
	issueRequest(t, owner, 204, "DELETE", eng1Path+"/git-links/"+keyLink, nil, "", "")
	again := map[string]any{"repository": map[string]any{"id": 42}, "pull_request": fake.pull(7, "ENG-1 Fix login, see SEC-1", "eng-1-login", headSHA, now.Add(2*time.Hour))}
	if code := signedDelivery(t, owner, hook, secret, "pull_request", "aaaaaaaa-0010", again); code != 202 {
		t.Fatalf("delivery after unlink: %d", code)
	}
	if l := gitLinks(t, owner, eng1Path); len(l) != 0 {
		t.Fatalf("an unlinked pull request was linked again by its key: %v", l)
	}
	if relinked, _ := issueRequest(t, owner, 201, "POST", eng1Path+"/git-links", fieldObject{"repositoryId": repoID, "pullRequest": 7}, "", ""); relinked["source"] != "explicit" {
		t.Fatalf("explicit link after unlink: %v", relinked)
	}
	if n := count(t, d, `SELECT count(*) FROM git_link_dismissals`); n != 0 {
		t.Fatalf("explicit link kept the dismissal: %d", n)
	}

	// Rate limit: recorded, and the repository is not polled until it passes.
	fake.mu.Lock()
	fake.rateLimited = true
	fake.mu.Unlock()
	if _, err := d.Owner.Exec(t.Context(), `UPDATE git_repositories SET next_poll_at = now()`); err != nil {
		t.Fatal(err)
	}
	_ = poller.PollGitRepositories(t.Context())
	before := fake.calls["/repositories/42/pulls"]
	_ = poller.PollGitRepositories(t.Context())
	if fake.calls["/repositories/42/pulls"] != before {
		t.Fatal("rate-limited repository was polled again")
	}
	listedRepos, _ := issueRequest(t, owner, 200, "GET", repos, nil, "", "")
	if r := listedRepos["items"].([]any)[0].(map[string]any); r["rateLimitedUntil"] == nil || r["lastError"] == nil {
		t.Fatalf("rate limit not recorded: %v", r)
	}
	if out, _ := issueRequest(t, owner, 200, "POST", eng1Path+"/git-links/refresh", nil, "", ""); len(out["items"].([]any)) != 1 {
		t.Fatalf("refresh while rate limited must return cached links: %v", out)
	}
	fake.mu.Lock()
	fake.rateLimited = false
	fake.mu.Unlock()
	// Manual refresh spends the workspace's GitHub quota, so it is limited per user.
	for i := 0; ; i++ {
		code, _, _ := owner.do("POST", eng1Path+"/git-links/refresh", "", sameOrigin)
		if code == 429 {
			break
		}
		if code != 200 || i > 10 {
			t.Fatalf("refresh %d: %d", i, code)
		}
	}

	// Pausing stops webhooks and polling; restore relies on this.
	issueRequest(t, owner, 200, "PATCH", conns+"/"+conn["id"].(string), fieldObject{"paused": true}, "", "")
	paused := map[string]any{"repository": map[string]any{"id": 42}, "sha": headSHA, "context": "ci", "state": "failure", "updated_at": time.Now().UTC()}
	if code := signedDelivery(t, owner, hook, secret, "status", "aaaaaaaa-0007", paused); code != 202 {
		t.Fatalf("paused delivery: %d", code)
	}
	if l := gitLinks(t, owner, eng1Path); l[0]["ciStatus"] != "success" {
		t.Fatal("paused connection applied a webhook")
	}
	issueRequest(t, owner, 409, "POST", eng2Path+"/git-links", fieldObject{"repositoryId": repoID, "commit": headSHA}, "", "")

	// Removing a link is local; unmapping removes that project's links.
	link := gitLinks(t, owner, eng2Path)[0]["id"].(string)
	issueRequest(t, viewer, 403, "DELETE", eng2Path+"/git-links/"+link, nil, "", "")
	issueRequest(t, owner, 204, "DELETE", eng2Path+"/git-links/"+link, nil, "", "")
	issueRequest(t, owner, 204, "DELETE", eng+"/repositories/"+repoID, nil, "", "")
	if l := gitLinks(t, owner, eng1Path); len(l) != 0 {
		t.Fatalf("unmapping kept links: %v", l)
	}
	var audits int
	if err := d.Owner.QueryRow(t.Context(), `SELECT count(*) FROM audit_events WHERE action LIKE 'git_%' OR action LIKE 'issue.git_%'`).Scan(&audits); err != nil || audits < 6 {
		t.Fatalf("audit records: %d %v", audits, err)
	}
	var sealed []byte
	if err := d.Owner.QueryRow(t.Context(), `SELECT credential FROM git_connections`).Scan(&sealed); err != nil || strings.Contains(string(sealed), fakeToken) {
		t.Fatal("credential stored in plain text")
	}
}

// Branch creation is opt-in per connection, for contributors, from the default branch,
// with templated names (V3-3, B03).
func TestGitBranchCreation(t *testing.T) {
	t.Parallel()
	fake := &fakeGitHub{ci: map[string]string{}, calls: map[string]int{}}
	gh := httptest.NewTLSServer(fake)
	defer gh.Close()
	fake.web = gh.URL
	cfg := &tenancy.GitConfig{MasterKey: make([]byte, 32), HTTP: gh.Client()}
	d, owner, workspace, _, _ := bootServer(t, httpserver.Deps{Git: cfg})
	eng := createProjectFixture(t, owner, workspace, "eng", "ENG", "Engineering")
	sec := createProjectFixture(t, owner, workspace, "sec", "SEC", "Security")
	row, _ := issueRequest(t, owner, 201, "POST", workspace+"/issues", fieldObject{"projectId": leafID(eng), "title": "Fix login: SSO (urgent)"}, "", "fix-login")
	issuePath := workspace + "/issues/" + row["id"].(string)
	_, secPath := createGraphIssue(t, owner, workspace, sec, "Other", nil)
	viewer, viewerID := registerWorkspaceMember(t, owner, workspace, "viewer@example.com", "member")
	grantFixture(t, owner, eng, viewerID, "viewer")

	created, _ := issueRequest(t, owner, 201, "POST", workspace+"/git/connections", fieldObject{"name": "GitHub", "kind": "pat", "token": fakeToken, "baseUrl": gh.URL}, "", "")
	conn := created["connection"].(map[string]any)
	connPath := workspace + "/git/connections/" + conn["id"].(string)
	if conn["branchCreation"] != false || conn["branchTemplate"] != "{key}-{title}" {
		t.Fatalf("defaults: %v", conn)
	}
	repo, _ := issueRequest(t, owner, 201, "POST", workspace+"/git/repositories", fieldObject{"connectionId": conn["id"], "fullName": "acme/widgets"}, "", "")
	repoID := repo["id"].(string)
	issueRequest(t, owner, 204, "PUT", eng+"/repositories/"+repoID, nil, "", "")
	branches := issuePath + "/git-branches"

	suggested, _ := issueRequest(t, owner, 200, "GET", branches+"?repositoryId="+repoID, nil, "", "")
	if suggested["name"] != "ENG-1-fix-login-sso-urgent" || suggested["enabled"] != false {
		t.Fatalf("suggestion: %v", suggested)
	}
	if out, _ := issueRequest(t, owner, 409, "POST", branches, fieldObject{"repositoryId": repoID}, "", ""); out["code"] != "git_branch_creation_disabled" {
		t.Fatalf("disabled: %v", out)
	}
	for _, bad := range []string{"{title}", "{key}~", "../{key}", "{key}{x}"} {
		// The refusal is about the template, not the connection settings (A11-5).
		if out, _ := issueRequest(t, owner, 422, "PATCH", connPath, fieldObject{"branchTemplate": bad}, "", ""); out["code"] != "invalid_branch_template" {
			t.Fatalf("branch template %q: %v", bad, out)
		}
	}
	issueRequest(t, owner, 200, "PATCH", connPath, fieldObject{"branchCreation": true, "branchTemplate": "feature/{key}-{title}"}, "", "")
	issueRequest(t, viewer, 403, "POST", branches, fieldObject{"repositoryId": repoID}, "", "")
	issueRequest(t, owner, 422, "POST", secPath+"/git-branches", fieldObject{"repositoryId": repoID}, "", "")
	issueRequest(t, owner, 422, "POST", branches, fieldObject{"repositoryId": repoID, "name": "bad..name"}, "", "")
	issueRequest(t, owner, 404, "POST", branches, fieldObject{"repositoryId": repoID, "base": "missing"}, "", "")
	link, _ := issueRequest(t, owner, 201, "POST", branches, fieldObject{"repositoryId": repoID}, "", "")
	if link["kind"] != "branch" || link["remoteId"] != "feature/ENG-1-fix-login-sso-urgent" || link["headSha"] != headSHA ||
		link["url"] != gh.URL+"/acme/widgets/tree/feature/ENG-1-fix-login-sso-urgent" || fake.branches["feature/ENG-1-fix-login-sso-urgent"] != headSHA {
		t.Fatalf("branch link: %v", link)
	}
	if out, _ := issueRequest(t, owner, 409, "POST", branches, fieldObject{"repositoryId": repoID}, "", ""); out["code"] != "git_branch_exists" {
		t.Fatalf("existing branch: %v", out)
	}
	if l := gitLinks(t, viewer, issuePath); len(l) != 1 || l[0]["kind"] != "branch" {
		t.Fatalf("readers see the branch link: %v", l)
	}
	// Refresh leaves branch links alone (it would otherwise read a commit named like the branch).
	if out, _ := issueRequest(t, owner, 200, "POST", issuePath+"/git-links/refresh", nil, "", ""); len(out["items"].([]any)) != 1 {
		t.Fatalf("refresh: %v", out)
	}
	var audits int
	if err := d.Owner.QueryRow(t.Context(), `SELECT count(*) FROM audit_events WHERE action = 'issue.git_branch_created'`).Scan(&audits); err != nil || audits != 1 {
		t.Fatalf("audit: %d %v", audits, err)
	}
}

// Failed deliveries are limited per client address before any database work.
func TestGitWebhookRateLimit(t *testing.T) {
	t.Parallel()
	cfg := &tenancy.GitConfig{MasterKey: make([]byte, 32), HTTP: http.DefaultClient}
	_, owner, workspace, _, _ := bootServer(t, httpserver.Deps{Git: cfg})
	path := workspace + "/git/connections/01a20000-0000-7000-8000-000000000000/webhook"
	for i := range 30 {
		if code := signedDelivery(t, owner, path, "guess", "ping", fmt.Sprintf("bbbbbbbb-%04d", i), map[string]any{}); code != 401 {
			t.Fatalf("attempt %d: %d", i, code)
		}
	}
	if code := signedDelivery(t, owner, path, "guess", "ping", "bbbbbbbb-9999", map[string]any{}); code != 429 {
		t.Fatalf("after 30 failures: %d, want 429", code)
	}
}
