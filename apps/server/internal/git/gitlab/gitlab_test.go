package gitlab

import (
	"context"
	"errors"
	"fmt"
	"net/http"
	"net/http/httptest"
	"net/url"
	"strings"
	"testing"
	"time"

	"schoty/internal/git"
)

const sha = "0123456789abcdef0123456789abcdef01234567"

func fake(t *testing.T) (*Client, *httptest.Server) {
	t.Helper()
	mux := http.NewServeMux()
	auth := func(h http.HandlerFunc) http.HandlerFunc {
		return func(w http.ResponseWriter, r *http.Request) {
			if r.Header.Get("Authorization") != "Bearer glpat-good" {
				w.WriteHeader(401)
				return
			}
			h(w, r)
		}
	}
	mux.HandleFunc("GET /api/v4/user", auth(func(w http.ResponseWriter, r *http.Request) { fmt.Fprint(w, `{"id":1}`) }))
	mux.HandleFunc("GET /api/v4/projects/{id}", auth(func(w http.ResponseWriter, r *http.Request) {
		if id := r.PathValue("id"); id != "group/sub/app" && id != "42" {
			w.WriteHeader(404)
			return
		}
		fmt.Fprintf(w, `{"id":42,"path_with_namespace":"group/sub/app","web_url":"https://%s/group/sub/app","default_branch":"main"}`, r.Host)
	}))
	mux.HandleFunc("GET /api/v4/projects/42/merge_requests/7", auth(func(w http.ResponseWriter, r *http.Request) {
		fmt.Fprintf(w, `{"iid":7,"state":"opened","draft":true,"title":"ENG-3 parser","description":"fixes ENG-4","web_url":"https://%s/group/sub/app/-/merge_requests/7",
			"updated_at":"2026-12-03T10:00:00Z","source_branch":"ENG-5-x","sha":"%s"}`, r.Host, sha)
	}))
	mux.HandleFunc("GET /api/v4/projects/42/merge_requests", auth(func(w http.ResponseWriter, r *http.Request) {
		if r.Header.Get("If-None-Match") == `W/"1"` {
			w.WriteHeader(304)
			return
		}
		w.Header().Set("ETag", `W/"1"`)
		fmt.Fprintf(w, `[{"iid":8,"state":"merged","title":"ENG-9","web_url":"https://%s/x","updated_at":"2026-12-03T10:00:00Z","sha":"%s"}]`, r.Host, sha)
	}))
	mux.HandleFunc("GET /api/v4/projects/42/repository/commits/{sha}/statuses", auth(func(w http.ResponseWriter, r *http.Request) {
		fmt.Fprint(w, `[{"name":"test","status":"failed","created_at":"2026-12-03T10:00:00Z","finished_at":"2026-12-03T10:05:00Z"},
			{"name":"test","status":"success","created_at":"2026-12-03T11:00:00Z","finished_at":"2026-12-03T11:05:00Z","target_url":"https://x/-/jobs/2"},
			{"name":"deploy","status":"manual","created_at":"2026-12-03T11:00:00Z"},
			{"name":"lint","status":"running","created_at":"2026-12-03T11:00:00Z","started_at":"2026-12-03T11:01:00Z"}]`)
	}))
	mux.HandleFunc("GET /api/v4/projects/42/repository/branches/{name}", auth(func(w http.ResponseWriter, r *http.Request) {
		if r.PathValue("name") == "exists" {
			fmt.Fprint(w, `{"name":"exists"}`)
			return
		}
		w.WriteHeader(404)
	}))
	mux.HandleFunc("POST /api/v4/projects/42/repository/branches", auth(func(w http.ResponseWriter, r *http.Request) {
		if strings.Contains(readAll(r), `"exists"`) {
			w.WriteHeader(400)
			return
		}
		w.WriteHeader(201)
		fmt.Fprintf(w, `{"name":"new","commit":{"id":"%s"}}`, sha)
	}))
	mux.HandleFunc("GET /api/v4/projects/43", func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Retry-After", "30")
		w.WriteHeader(429)
	})
	srv := httptest.NewTLSServer(mux)
	t.Cleanup(srv.Close)
	u, _ := url.Parse(srv.URL + "/api/v4")
	return &Client{Base: u, HTTP: srv.Client(), Token: "glpat-good"}, srv
}

func readAll(r *http.Request) string {
	var b strings.Builder
	buf := make([]byte, 512)
	for {
		n, err := r.Body.Read(buf)
		b.Write(buf[:n])
		if err != nil {
			return b.String()
		}
	}
}

func TestClient(t *testing.T) {
	c, _ := fake(t)
	ctx := context.Background()
	if err := c.CheckCredential(ctx); err != nil {
		t.Fatal(err)
	}
	bad := *c
	bad.Token = "nope"
	if err := bad.CheckCredential(ctx); !errors.Is(err, git.ErrUnauthorized) {
		t.Fatalf("bad token: %v", err)
	}
	repo, err := c.RepoByName(ctx, "group/sub/app")
	if err != nil || repo.ID != 42 || repo.DefaultBranch != "main" {
		t.Fatalf("repo: %+v %v", repo, err)
	}
	for _, name := range []string{"app", "group//app", "group/../app", "group/app?x", "a/b%2f"} {
		if _, err := c.RepoByName(ctx, name); !errors.Is(err, git.ErrNotFound) {
			t.Fatalf("%q must be refused: %v", name, err)
		}
	}
	mr, err := c.PullRequest(ctx, 42, 7)
	if err != nil || mr.State != "draft" || mr.RemoteID != "7" || strings.Join(mr.IssueKeys, ",") != "ENG-5,ENG-3,ENG-4" {
		t.Fatalf("mr: %+v %v", mr, err)
	}
	links, etag, err := c.RecentPulls(ctx, 42, "")
	if err != nil || len(links) != 1 || links[0].State != "merged" || etag == "" {
		t.Fatalf("recent: %+v %q %v", links, etag, err)
	}
	if links, same, err := c.RecentPulls(ctx, 42, etag); err != nil || links != nil || same != etag {
		t.Fatalf("not modified: %v %q %v", links, same, err)
	}
	checks, err := c.Checks(ctx, 42, sha)
	if err != nil || len(checks) != 2 || checks[0].Name != "test" || checks[0].Status != "success" || checks[1].Status != "pending" {
		t.Fatalf("checks (latest per name, manual left out): %+v %v", checks, err)
	}
	if got := git.CombineChecks(checks); got != "pending" {
		t.Fatalf("combined %q", got)
	}
	if head, err := c.CreateBranch(ctx, 42, "new", "main"); err != nil || head != sha {
		t.Fatalf("create: %q %v", head, err)
	}
	if _, err := c.CreateBranch(ctx, 42, "exists", "main"); !errors.Is(err, git.ErrExists) {
		t.Fatalf("existing branch: %v", err)
	}
	var rl *git.RateLimitError
	if _, err := c.Repo(ctx, 43); !errors.As(err, &rl) || rl.Until.Before(time.Now().Add(20*time.Second)) {
		t.Fatalf("rate limit: %v", err)
	}
	if got := c.BranchURL(repo, "eng-1/fix"); !strings.HasSuffix(got, "/group/sub/app/-/tree/eng-1/fix") {
		t.Fatalf("branch url %q", got)
	}
}

func TestWebhook(t *testing.T) {
	h := http.Header{}
	h.Set("X-Gitlab-Token", "secret")
	h.Set("X-Gitlab-Event", "Merge Request Hook")
	h.Set("X-Gitlab-Event-UUID", "0b1a5b5e-8d7e-4b2f-9b44-6b1f4d9a1c2e")
	body := []byte(`{"object_kind":"merge_request","project":{"id":42},"object_attributes":{"iid":3,"state":"merged","title":"Fix ENG-1",
		"url":"https://gitlab.example/g/a/-/merge_requests/3","updated_at":"2026-12-03 10:00:00 UTC","source_branch":"ENG-2","last_commit":{"id":"` + sha + `"}}}`)
	d, err := ParseRequest([]byte("secret"), h, body)
	if err != nil || d.DeliveryID != "0b1a5b5e-8d7e-4b2f-9b44-6b1f4d9a1c2e" {
		t.Fatal(err)
	}
	h.Set("Idempotency-Key", "11111111-2222-3333-4444-555555555555")
	if d, _ := ParseRequest([]byte("secret"), h, body); d.DeliveryID != "11111111-2222-3333-4444-555555555555" {
		t.Fatal("Idempotency-Key is the dedup key when present")
	}
	if _, err := ParseRequest([]byte("other"), h, body); !errors.Is(err, ErrSignature) {
		t.Fatal("wrong token must fail")
	}
	h.Del("X-Gitlab-Token")
	if _, err := ParseRequest([]byte("secret"), h, body); !errors.Is(err, ErrSignature) {
		t.Fatal("missing token must fail")
	}
	links, err := Normalize(d)
	if err != nil || len(links) != 1 || links[0].State != "merged" || links[0].UpdatedAt.IsZero() || links[0].HeadSHA != sha ||
		strings.Join(links[0].IssueKeys, ",") != "ENG-2,ENG-1" {
		t.Fatalf("mr: %+v %v", links, err)
	}
	job := []byte(`{"object_kind":"build","project_id":42,"sha":"` + sha + `","build_name":"test","build_status":"failed","build_id":9,
		"build_created_at":"2026-12-03 10:00:00 UTC","build_finished_at":"2026-12-03T10:05:00Z","repository":{"homepage":"https://gitlab.example/g/a"}}`)
	links, err = Normalize(Delivery{Event: "Job Hook", Body: job})
	if err != nil || len(links) != 1 || links[0].Checks[0].Status != "failure" || links[0].Checks[0].URL != "https://gitlab.example/g/a/-/jobs/9" {
		t.Fatalf("job: %+v %v", links, err)
	}
	push := []byte(`{"project":{"id":42},"commits":[{"id":"` + sha + `","message":"ENG-4 x\n\nbody","url":"https://g/c","timestamp":"2026-12-03T10:00:00+00:00"},{"id":"x","message":"none"}]}`)
	if links, err := Normalize(Delivery{Event: "Push Hook", Body: push}); err != nil || len(links) != 1 || links[0].Title != "ENG-4 x" {
		t.Fatalf("push: %+v %v", links, err)
	}
	if _, err := Normalize(Delivery{Event: "Issue Hook", Body: []byte(`{}`)}); !errors.Is(err, ErrUnsupported) {
		t.Fatal("issue hooks are not mirrored")
	}
	if _, err := Normalize(Delivery{Event: "Merge Request Hook", Body: []byte(`{"project":{"id":1}}`)}); !errors.Is(err, ErrMalformed) {
		t.Fatal("missing iid must be malformed")
	}
}
