// Command pagebench measures the API requests the web app makes to open its main pages
// (home, a project's board, its issue list, an issue), against a running instance with data
// in it (the QA seed kit, a copy of a real workspace). It signs in with a password, finds the
// first workspace's busiest project, its board and an issue, then sends each page's requests
// -rounds times, one request at a time, and prints per-request latency percentiles and
// response sizes (wire bytes, gzip accepted as a browser does) as JSON. Read-only: it never
// writes. `task bench-pages` runs it; compare two runs to measure a change (ADR 0164, docs/evidence/perf-0164).
package main

import (
	"bytes"
	"cmp"
	"compress/gzip"
	"crypto/tls"
	"crypto/x509"
	"encoding/json"
	"flag"
	"fmt"
	"io"
	"log"
	"net/http"
	"net/http/cookiejar"
	"net/url"
	"os"
	"slices"
	"strings"
	"time"
)

var (
	baseURL  = flag.String("url", "", "instance base URL, e.g. http://localhost:8080")
	email    = flag.String("email", "", "account to sign in as (sees what the web app would show it)")
	passFile = flag.String("password-file", "", "file holding the account's password")
	rounds   = flag.Int("rounds", 20, "times each request is sent")
	caFile   = flag.String("ca-file", "", "PEM certificates to trust for an https instance")
	label    = flag.String("label", "", "free text recorded in the report (e.g. the commit)")
)

type client struct {
	http   *http.Client
	origin string
}

type result struct {
	status int
	bytes  int64 // on the wire
	body   []byte
	took   time.Duration
}

func (c *client) do(method, path string, body any) (result, error) {
	var rd io.Reader
	if body != nil {
		raw, _ := json.Marshal(body)
		rd = bytes.NewReader(raw)
	}
	req, err := http.NewRequest(method, c.origin+"/api/v4"+path, rd)
	if err != nil {
		return result{}, err
	}
	req.Header.Set("Origin", c.origin)
	// Set explicitly so the transport neither adds nor undoes it: the size is what crosses the wire.
	req.Header.Set("Accept-Encoding", "gzip")
	if body != nil {
		req.Header.Set("Content-Type", "application/json")
	}
	start := time.Now()
	resp, err := c.http.Do(req)
	if err != nil {
		return result{}, err
	}
	defer resp.Body.Close()
	raw, err := io.ReadAll(resp.Body)
	took := time.Since(start)
	if err != nil {
		return result{}, err
	}
	r := result{status: resp.StatusCode, bytes: int64(len(raw)), took: took, body: raw}
	if resp.Header.Get("Content-Encoding") == "gzip" {
		r.body, err = gunzip(raw)
	}
	return r, err
}

func (c *client) json(method, path string, body, out any) error {
	r, err := c.do(method, path, body)
	if err != nil {
		return err
	}
	if r.status/100 != 2 {
		return fmt.Errorf("%s %s: %d %s", method, path, r.status, r.body)
	}
	return json.Unmarshal(r.body, out)
}

type request struct {
	Page   string `json:"page"`
	Name   string `json:"name"`
	Method string `json:"method"`
	path   string
	body   any
}

type stat struct {
	request
	P50ms   float64 `json:"p50_ms"`
	P95ms   float64 `json:"p95_ms"`
	MaxMs   float64 `json:"max_ms"`
	Bytes   int64   `json:"wire_bytes"`
	Errors  int     `json:"errors"`
	Samples int     `json:"samples"`
}

type ids struct{ ID string }

func main() {
	flag.Parse()
	if *baseURL == "" || *email == "" || *passFile == "" {
		flag.Usage()
		os.Exit(2)
	}
	password, err := os.ReadFile(*passFile)
	if err != nil {
		log.Fatal(err)
	}
	jar, _ := cookiejar.New(nil)
	transport := http.DefaultTransport.(*http.Transport).Clone()
	transport.DisableCompression = true
	if *caFile != "" {
		pem, err := os.ReadFile(*caFile)
		if err != nil {
			log.Fatal(err)
		}
		pool := x509.NewCertPool()
		pool.AppendCertsFromPEM(pem)
		transport.TLSClientConfig = &tls.Config{RootCAs: pool, MinVersion: tls.VersionTLS12}
	}
	u, err := url.Parse(*baseURL)
	if err != nil {
		log.Fatal(err)
	}
	c := &client{http: &http.Client{Jar: jar, Transport: transport, Timeout: time.Minute}, origin: u.Scheme + "://" + u.Host}
	var me ids
	if err := c.json("POST", "/auth/login", map[string]string{"email": *email, "password": strings.TrimSpace(string(password))}, &me); err != nil {
		log.Fatalf("sign in: %v", err)
	}
	requests := discover(c)
	stats := make([]stat, 0, len(requests))
	for _, r := range requests {
		// One untimed request warms caches and connections, as a page someone opens again would.
		_, _ = c.do(r.Method, r.path, r.body)
		s := stat{request: r}
		var took []time.Duration
		for range *rounds {
			res, err := c.do(r.Method, r.path, r.body)
			if err != nil || res.status/100 != 2 {
				s.Errors++
				continue
			}
			took = append(took, res.took)
			s.Bytes = res.bytes
		}
		slices.Sort(took)
		s.Samples = len(took)
		s.P50ms, s.P95ms = pct(took, .5), pct(took, .95)
		if len(took) > 0 {
			s.MaxMs = ms(took[len(took)-1])
		}
		stats = append(stats, s)
		log.Printf("%-8s %-34s p50 %7.1f ms  p95 %7.1f ms  %7d B", r.Page, r.Name, s.P50ms, s.P95ms, s.Bytes)
	}
	pages := map[string]float64{}
	for _, s := range stats {
		pages[s.Page] += s.P50ms
	}
	out := map[string]any{"label": *label, "base_url": c.origin, "rounds": *rounds, "at": time.Now().UTC().Format(time.RFC3339),
		"requests": stats, "sum_p50_ms_by_page": pages}
	enc := json.NewEncoder(os.Stdout)
	enc.SetIndent("", "  ")
	if err := enc.Encode(out); err != nil {
		log.Fatal(err)
	}
}

// discover picks the first workspace, its project with the most issues, that project's
// board and one of its issues, and returns the requests the web app makes for each page.
func discover(c *client) []request {
	var workspaces struct{ Items []ids }
	must(c.json("GET", "/workspaces", nil, &workspaces))
	if len(workspaces.Items) == 0 {
		log.Fatal("the account has no workspace")
	}
	w := "/workspaces/" + workspaces.Items[0].ID
	var projects struct {
		Items []struct {
			ID, Key string
		}
	}
	must(c.json("GET", w+"/projects", nil, &projects))
	project, most := "", -1
	for _, p := range projects.Items {
		var count struct {
			Total int `json:"total"`
		}
		must(c.json("POST", w+"/issues/query?limit=1", map[string]any{"filter": map[string]any{"kind": "project", "id": p.ID}}, &count))
		if count.Total > most {
			project, most = p.ID, count.Total
		}
	}
	if project == "" {
		log.Fatal("the workspace has no project")
	}
	var views struct {
		Items []struct {
			ID             string
			ScopeID        string `json:"scopeId"`
			ProjectDefault bool   `json:"projectDefault"`
		}
	}
	must(c.json("GET", w+"/views", nil, &views))
	board := ""
	for _, v := range views.Items {
		if v.ScopeID == project && v.ProjectDefault {
			board = v.ID
		}
	}
	var issues struct {
		Items []struct{ ID string }
	}
	must(c.json("POST", w+"/issues/query?limit=1", map[string]any{"filter": map[string]any{"kind": "project", "id": project}}, &issues))
	p := w + "/projects/" + project
	byProject := map[string]any{"kind": "project", "id": project}
	shell := []request{
		{Name: "me", Method: "GET", path: "/me"},
		{Name: "instance", Method: "GET", path: "/instance"},
		{Name: "me/notices", Method: "GET", path: "/me/notices"},
		{Name: "me/preferences", Method: "GET", path: "/me/preferences"},
		{Name: "workspaces", Method: "GET", path: "/workspaces"},
		{Name: "projects", Method: "GET", path: w + "/projects"},
		{Name: "views", Method: "GET", path: w + "/views"},
		{Name: "notifications unread", Method: "GET", path: w + "/notifications?limit=1&unread=true"},
		{Name: "approvals pending", Method: "GET", path: w + "/approvals?state=pending"},
	}
	var out []request
	add := func(pageName string, rs ...request) {
		for _, r := range rs {
			r.Page = pageName
			out = append(out, r)
		}
	}
	add("shell", shell...)
	add("home", request{Name: "me/dashboard", Method: "GET", path: w + "/me/dashboard?timeZone=UTC"})
	project0 := []request{
		{Name: "people", Method: "GET", path: w + "/people"},
		{Name: "issue-types", Method: "GET", path: p + "/issue-types"},
		{Name: "assignable-users", Method: "GET", path: p + "/assignable-users"},
		{Name: "labels", Method: "GET", path: w + "/labels?projectId=" + project},
		{Name: "epics", Method: "POST", path: w + "/issues/query?childCounts=true&limit=100",
			body: map[string]any{"filter": map[string]any{"kind": "and", "children": []any{byProject, map[string]any{"kind": "type", "value": "epic"}}}}},
	}
	add("board", project0...)
	if board != "" {
		add("board", request{Name: "milestones", Method: "GET", path: p + "/milestones"},
			request{Name: "board columns", Method: "GET", path: w + "/views/" + board + "/columns"})
		var columns struct {
			Columns []struct{ ID string } `json:"columns"`
		}
		must(c.json("GET", w+"/views/"+board+"/columns", nil, &columns))
		for i, col := range columns.Columns {
			add("board", request{Name: fmt.Sprintf("board cards column %d", i+1), Method: "GET", path: w + "/views/" + board + "/cards?limit=100&column=" + col.ID})
		}
		add("board", request{Name: "board cards unmapped", Method: "GET", path: w + "/views/" + board + "/cards?limit=100"})
	}
	add("issues", project0...)
	for _, category := range []string{"backlog", "todo", "active", "done", "canceled"} {
		add("issues", request{Name: "issue list " + category, Method: "POST", path: w + "/issues/query?limit=50&childCounts=true",
			body: map[string]any{"filter": map[string]any{"kind": "and", "children": []any{byProject, map[string]any{"kind": "status-category", "value": category}}},
				"sort": map[string]any{"field": "created-at", "direction": "asc"}}})
	}
	add("issues", request{Name: "issue list all", Method: "POST", path: w + "/issues/query?limit=50&childCounts=true", body: map[string]any{"filter": byProject}})
	add("search", request{Name: "search", Method: "GET", path: w + "/search?q=issue&limit=20"})
	if len(issues.Items) > 0 {
		i := w + "/issues/" + issues.Items[0].ID
		add("issue", request{Name: "issue", Method: "GET", path: i},
			request{Name: "comments", Method: "GET", path: i + "/comments"},
			request{Name: "activity", Method: "GET", path: i + "/activity"},
			request{Name: "transitions", Method: "GET", path: i + "/transitions"},
			request{Name: "children", Method: "GET", path: i + "/children"},
			request{Name: "relations", Method: "GET", path: i + "/relations"},
			request{Name: "attachments", Method: "GET", path: i + "/attachments"})
	}
	return out
}

func gunzip(raw []byte) ([]byte, error) {
	zr, err := gzip.NewReader(bytes.NewReader(raw))
	if err != nil {
		return nil, err
	}
	return io.ReadAll(zr)
}

func must(err error) {
	if err != nil {
		log.Fatal(err)
	}
}

func ms(d time.Duration) float64 { return float64(d.Microseconds()) / 1000 }

func pct(d []time.Duration, p float64) float64 {
	if len(d) == 0 {
		return 0
	}
	return ms(d[cmp.Or(int(float64(len(d)-1)*p), 0)])
}
