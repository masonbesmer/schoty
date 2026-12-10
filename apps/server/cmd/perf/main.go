// Command perf seeds the docs/01 reference fixture (10 users, 10 projects, 10k issues)
// into a fresh Schoty instance through the public API, then drives it with concurrent
// users and reports p50/p95/p99 per operation and LAN event delivery latency as JSON.
// It is a test tool: it is not built into the image.
//
//	go run ./cmd/perf -url http://localhost:18094 -setup-token TOKEN
//	go run ./cmd/perf -url https://10.0.0.5:18094 -ca-file cert.pem -setup-token TOKEN
package main

import (
	"bytes"
	"context"
	"crypto/tls"
	"crypto/x509"
	"encoding/json"
	"errors"
	"flag"
	"fmt"
	"io"
	"log"
	"math/rand/v2"
	"net/http"
	"net/http/cookiejar"
	"os"
	"slices"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	"github.com/coder/websocket"
)

var (
	baseURL  = flag.String("url", "", "instance base URL (must equal SCHOTY_BASE_URL)")
	setup    = flag.String("setup-token", "", "one-time setup token of a fresh instance")
	users    = flag.Int("users", 10, "concurrent users (the first is the administrator)")
	projects = flag.Int("projects", 10, "projects")
	issues   = flag.Int("issues", 10000, "issues to seed")
	duration = flag.Duration("duration", time.Minute, "measured load duration")
	think    = flag.Duration("think", 200*time.Millisecond, "pause between a user's requests")
	metrics  = flag.String("metrics-token-file", "", "metrics token file; when set, waits for the seeded outbox backlog to drain")
	caFile   = flag.String("ca-file", "", "PEM certificates to trust for an https instance (e.g. a LAN test certificate)")
)

// drain waits until no outbox dispatch jobs are waiting, so live events are not queued
// behind the 10k seeded ones, and returns how long that took.
func drain() time.Duration {
	token := strings.TrimSpace(string(must(os.ReadFile(*metrics))))
	start := time.Now()
	for time.Since(start) < 30*time.Minute {
		req, _ := http.NewRequest("GET", *baseURL+"/metrics", nil)
		req.Header.Set("Authorization", "Bearer "+token)
		res := must(http.DefaultClient.Do(req))
		body, _ := io.ReadAll(res.Body)
		res.Body.Close()
		waiting := false
		for _, line := range strings.Split(string(body), "\n") {
			if strings.HasPrefix(line, `schoty_jobs{kind="schoty_outbox_dispatch",state="available"}`) ||
				strings.HasPrefix(line, `schoty_jobs{kind="schoty_outbox_dispatch",state="retryable"}`) {
				waiting = waiting || !strings.HasSuffix(line, " 0")
			}
		}
		if !waiting {
			return time.Since(start)
		}
		time.Sleep(time.Second)
	}
	log.Fatal("outbox backlog did not drain in 30 minutes")
	return 0
}

const password = "perf fixture password only"

type client struct {
	http *http.Client
	n    atomic.Int64
}

func newClient() *client {
	jar, _ := cookiejar.New(nil)
	return &client{http: &http.Client{Jar: jar, Timeout: 30 * time.Second}}
}

// call sends JSON and decodes the response; want is the expected status.
func (c *client) call(method, path string, body any, hdr map[string]string, want int, out any) (http.Header, error) {
	var r io.Reader
	if body != nil {
		raw, _ := json.Marshal(body)
		r = bytes.NewReader(raw)
	}
	req, _ := http.NewRequest(method, *baseURL+"/api/v2"+path, r)
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("Origin", *baseURL)
	if method == "POST" && hdr["Idempotency-Key"] == "" {
		req.Header.Set("Idempotency-Key", fmt.Sprintf("perf-%d-%d", time.Now().UnixNano(), c.n.Add(1)))
	}
	for k, v := range hdr {
		req.Header.Set(k, v)
	}
	res, err := c.http.Do(req)
	if err != nil {
		return nil, err
	}
	defer res.Body.Close()
	raw, _ := io.ReadAll(res.Body)
	if res.StatusCode != want {
		return nil, fmt.Errorf("%s %s: %d %s", method, path, res.StatusCode, raw)
	}
	if out != nil {
		return res.Header, json.Unmarshal(raw, out)
	}
	return res.Header, nil
}

func must[T any](v T, err error) T {
	if err != nil {
		log.Fatal(err)
	}
	return v
}

type item struct {
	ID string `json:"id"`
}
type page struct {
	Items []item `json:"items"`
}

type fixture struct {
	workspace string
	projects  []string
	issues    []string
	clients   []*client
}

func seed() fixture {
	admin := newClient()
	must(admin.call("POST", "/setup", map[string]string{"setupToken": *setup, "email": "perf-admin@example.test",
		"displayName": "Perf Admin", "password": password}, nil, 201, nil))
	var workspaces page
	must(admin.call("GET", "/workspaces", nil, nil, 200, &workspaces))
	f := fixture{workspace: "/workspaces/" + workspaces.Items[0].ID, clients: []*client{admin}}
	var teams page
	must(admin.call("GET", f.workspace+"/teams", nil, nil, 200, &teams))
	team := teams.Items[0].ID
	var existing page
	must(admin.call("GET", f.workspace+"/projects", nil, nil, 200, &existing))
	for _, p := range existing.Items {
		f.projects = append(f.projects, p.ID)
	}
	for i := len(f.projects); i < *projects; i++ {
		var p item
		must(admin.call("POST", f.workspace+"/projects", map[string]string{"owningTeamId": team, "slug": fmt.Sprintf("perf-%d", i),
			"key": fmt.Sprintf("PF%d", i), "name": fmt.Sprintf("Perf %d", i)}, nil, 201, &p))
		f.projects = append(f.projects, p.ID)
	}
	for i := 1; i < *users; i++ {
		var invite struct {
			Token string `json:"token"`
		}
		email := fmt.Sprintf("perf-user-%d@example.test", i)
		must(admin.call("POST", f.workspace+"/invites", map[string]string{"email": email, "role": "member"}, nil, 201, &invite))
		c := newClient()
		must(c.call("POST", f.workspace+"/invites/redeem", map[string]string{"token": invite.Token, "displayName": fmt.Sprintf("Perf User %d", i),
			"password": password}, nil, 201, nil))
		var me item
		must(c.call("GET", "/me", nil, nil, 200, &me))
		h := must(admin.call("GET", f.workspace+"/teams/"+team, nil, nil, 200, nil))
		must(admin.call("PUT", f.workspace+"/teams/"+team+"/members/"+me.ID, map[string]string{"role": "member"},
			map[string]string{"If-Match": h.Get("ETag")}, 200, nil))
		f.clients = append(f.clients, c)
	}
	start := time.Now()
	ids := make([]string, *issues)
	var next atomic.Int64
	var wg sync.WaitGroup
	for w := range 8 {
		c := f.clients[w%len(f.clients)]
		wg.Go(func() {
			for {
				i := int(next.Add(1)) - 1
				if i >= *issues {
					return
				}
				var it item
				must(c.call("POST", f.workspace+"/issues", map[string]any{"projectId": f.projects[i%len(f.projects)],
					"title": fmt.Sprintf("Fixture issue %d %s", i, words[i%len(words)])}, nil, 201, &it))
				ids[i] = it.ID
			}
		})
	}
	wg.Wait()
	f.issues = ids
	log.Printf("seeded %d users, %d projects, %d issues in %s", len(f.clients), len(f.projects), len(ids), time.Since(start).Round(time.Second))
	return f
}

var words = []string{"login", "export", "billing", "search", "upload", "board", "sync", "invoice", "report", "backup"}

var received atomic.Int64

type samples struct {
	mu sync.Mutex
	d  map[string][]time.Duration
	e  map[string]int
}

func (s *samples) add(op string, d time.Duration, err error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if err != nil {
		s.e[op]++
		log.Printf("%s: %v", op, err)
		return
	}
	s.d[op] = append(s.d[op], d)
}

func timed(s *samples, op string, fn func() error) {
	start := time.Now()
	err := fn()
	s.add(op, time.Since(start), err)
}

// listen measures how long committed events take to reach a subscribed client.
func listen(ctx context.Context, f fixture, s *samples) error {
	u, _ := strings.CutPrefix(*baseURL, "http")
	hdr := http.Header{"Origin": {*baseURL}}
	for _, c := range f.clients[0].http.Jar.Cookies(must(http.NewRequest("GET", *baseURL, nil)).URL) {
		hdr.Add("Cookie", c.Name+"="+c.Value)
	}
	conn, _, err := websocket.Dial(ctx, "ws"+u+"/api/v2/events", &websocket.DialOptions{HTTPHeader: hdr})
	if err != nil {
		return err
	}
	defer conn.CloseNow()
	raw, _ := json.Marshal(map[string]string{"type": "subscribe", "workspace": strings.TrimPrefix(f.workspace, "/workspaces/")})
	if err := conn.Write(ctx, websocket.MessageText, raw); err != nil {
		return err
	}
	for {
		_, msg, err := conn.Read(ctx)
		if err != nil {
			if errors.Is(ctx.Err(), context.Canceled) || errors.Is(ctx.Err(), context.DeadlineExceeded) {
				return nil
			}
			return err
		}
		var m struct {
			Type       string    `json:"type"`
			OccurredAt time.Time `json:"occurredAt"`
		}
		if json.Unmarshal(msg, &m) != nil || m.Type != "event" {
			continue
		}
		received.Add(1)
		// Commit time on the server to receipt here; both read the same host clock.
		s.add("event_delivery", time.Since(m.OccurredAt), nil)
	}
}

func load(f fixture) *samples {
	s := &samples{d: map[string][]time.Duration{}, e: map[string]int{}}
	ctx, cancel := context.WithTimeout(context.Background(), *duration)
	defer cancel()
	var wg sync.WaitGroup
	wg.Go(func() {
		if err := listen(ctx, f, s); err != nil {
			log.Printf("event stream: %v", err)
		}
	})
	for u, c := range f.clients {
		r := rand.New(rand.NewPCG(uint64(u), 7))
		wg.Go(func() {
			for ctx.Err() == nil {
				id := f.issues[r.IntN(len(f.issues))]
				path := f.workspace + "/issues/" + id
				switch n := r.IntN(100); {
				case n < 30:
					timed(s, "issue_get", func() error { _, err := c.call("GET", path, nil, nil, 200, nil); return err })
				case n < 50:
					project := f.projects[r.IntN(len(f.projects))]
					timed(s, "issue_list", func() error {
						_, err := c.call("GET", f.workspace+"/issues?limit=50&projectId="+project, nil, nil, 200, nil)
						return err
					})
				case n < 65:
					q := words[r.IntN(len(words))]
					timed(s, "search", func() error {
						_, err := c.call("GET", f.workspace+"/search?q="+q+"&limit=20", nil, nil, 200, nil)
						return err
					})
				case n < 85:
					var cur struct {
						Version float64 `json:"version"`
					}
					h, err := c.call("GET", path, nil, nil, 200, &cur)
					if err != nil {
						s.add("issue_update", 0, err)
						continue
					}
					timed(s, "issue_update", func() error {
						_, err := c.call("PATCH", path, map[string]any{"title": fmt.Sprintf("Fixture issue edited %d", r.IntN(1e6))},
							map[string]string{"If-Match": h.Get("ETag")}, 200, nil)
						if err != nil && strings.Contains(err.Error(), ": 412 ") {
							return nil // a concurrent edit won; expected under load
						}
						return err
					})
				default:
					project := f.projects[r.IntN(len(f.projects))]
					timed(s, "issue_create", func() error {
						_, err := c.call("POST", f.workspace+"/issues", map[string]any{"projectId": project, "title": "Created under load"}, nil, 201, nil)
						return err
					})
				}
				time.Sleep(*think)
			}
		})
	}
	wg.Wait()
	return s
}

func pct(d []time.Duration, p float64) float64 {
	if len(d) == 0 {
		return 0
	}
	i := int(float64(len(d)-1) * p)
	return float64(d[i].Microseconds()) / 1000
}

func main() {
	flag.Parse()
	if *baseURL == "" || *setup == "" {
		flag.Usage()
		os.Exit(2)
	}
	if *caFile != "" {
		// Every client here, including the event stream, uses the default transport.
		roots := x509.NewCertPool()
		if !roots.AppendCertsFromPEM(must(os.ReadFile(*caFile))) {
			log.Fatal("no certificates in -ca-file")
		}
		http.DefaultTransport.(*http.Transport).TLSClientConfig = &tls.Config{RootCAs: roots, MinVersion: tls.VersionTLS12}
	}
	f := seed()
	var drained time.Duration
	if *metrics != "" {
		drained = drain()
		log.Printf("outbox backlog drained in %s", drained.Round(time.Second))
	}
	s := load(f)
	report := map[string]any{"outbox_drain_seconds": drained.Seconds(), "users": len(f.clients), "projects": len(f.projects), "issues": len(f.issues), "duration": duration.String()}
	ops := map[string]any{}
	for op, d := range s.d {
		slices.Sort(d)
		ops[op] = map[string]any{"count": len(d), "errors": s.e[op], "p50_ms": pct(d, .5), "p95_ms": pct(d, .95), "p99_ms": pct(d, .99)}
	}
	for op, n := range s.e {
		if _, ok := ops[op]; !ok {
			ops[op] = map[string]any{"count": 0, "errors": n}
		}
	}
	report["operations"] = ops
	report["events_received"] = received.Load()
	out, _ := json.MarshalIndent(report, "", "  ")
	fmt.Println(string(out))
}
