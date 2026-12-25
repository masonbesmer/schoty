package main

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io/fs"
	"log"
	"net"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"time"
)

// The callback server (ADR 0079): the self-hosted runners' exec wrapper asks it for the
// settings of a session this adapter dispatched, and their Stop hook posts each stop's
// result. Both authenticate with the session's identity token, which names the session.

// sessionSettings is what the exec wrapper adds to the claude command line.
type sessionSettings struct {
	Model          string         `json:"model"`
	PermissionMode string         `json:"permissionMode"`
	AllowedTools   []string       `json:"allowedTools"`
	MCPServers     map[string]any `json:"mcpServers,omitempty"`
	SettingSources string         `json:"settingSources,omitempty"` // claude's --setting-sources; "" keeps its default
}

// stopResult is what the Stop hook reports when the session stops.
type stopResult struct {
	Message  string          `json:"lastAssistantMessage"`
	Branch   string          `json:"branch"`
	Head     string          `json:"head"`
	Upstream string          `json:"upstream"` // origin/<branch> as last pushed, "" if never
	Question string          `json:"question,omitempty"`
	Plan     json.RawMessage `json:"plan,omitempty"`
	Error    string          `json:"error,omitempty"` // the hook could not read a question or plan file
	// Unpushed reports commits or changes that no remote branch has.
	Unpushed bool `json:"unpushed,omitempty"`
	// ID is the hook's id for this stop, so a retried post is taken once.
	ID string `json:"id"`
}

type remoteSession struct {
	dispatched time.Time
	settings   sessionSettings
	stops      chan stopResult
	started    chan struct{} // closed when its exec wrapper first asks for the settings
	lastStop   string        // ID of the last stop taken, guarded by sessions.mu
}

// sessions are the sessions this adapter dispatched and has not finished with, by key.
type sessions struct {
	mu       sync.Mutex
	byKey    map[string]*remoteSession
	inFlight int           // dispatches whose session id is not known yet
	changed  chan struct{} // closed and replaced on every change
	// gone are the sessions this adapter gave up on, and when: a session that starts
	// late is refused instead of running unchanged. Kept for goneFor.
	gone map[string]time.Time
	// file keeps the sessions dispatched and given up on across restarts ("": memory only).
	file string
	log  *log.Logger
}

// goneFor is how long a session may still start after it was dispatched or given up on:
// the longest stage, then a runner assignment's token lifetime.
const goneFor = 2 * maxRemoteTimeout * time.Second

// newSessions loads the sessions an earlier run of the adapter dispatched. This run has no
// stage for any of them, so all are gone.
func newSessions(file string, logger *log.Logger) (*sessions, error) {
	s := &sessions{byKey: map[string]*remoteSession{}, changed: make(chan struct{}), gone: map[string]time.Time{}, file: file, log: logger}
	if file == "" {
		return s, nil
	}
	b, err := os.ReadFile(file)
	if errors.Is(err, fs.ErrNotExist) {
		return s, nil
	}
	if err != nil {
		return nil, err
	}
	if err := json.Unmarshal(b, &s.gone); err != nil {
		return nil, fmt.Errorf("%s: %w", file, err)
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	return s, s.save()
}

// save prunes expired sessions and writes the rest to file; s.mu is held.
func (s *sessions) save() error {
	now := time.Now()
	keep := map[string]time.Time{}
	for k, t := range s.gone {
		if now.Sub(t) <= goneFor {
			keep[k] = t
		}
	}
	s.gone = keep
	if s.file == "" {
		return nil
	}
	all := map[string]time.Time{}
	for k, t := range keep {
		all[k] = t
	}
	for k, r := range s.byKey {
		all[k] = r.dispatched
	}
	b, _ := json.Marshal(all)
	if err := os.MkdirAll(filepath.Dir(s.file), 0o700); err != nil {
		return err
	}
	f, err := os.CreateTemp(filepath.Dir(s.file), ".sessions-*") // mode 0600
	if err != nil {
		return err
	}
	defer os.Remove(f.Name())
	if _, err := f.Write(b); err != nil {
		f.Close()
		return err
	}
	if err := f.Close(); err != nil {
		return err
	}
	return os.Rename(f.Name(), s.file)
}

// saved saves and logs a failure: the sessions in memory stay right, a restart forgets.
func (s *sessions) saved() {
	if err := s.save(); err != nil && s.log != nil {
		s.log.Printf("saving self-hosted sessions: %v; after a restart their late starts would run unchanged", err)
	}
}

func (s *sessions) notify() {
	close(s.changed)
	s.changed = make(chan struct{})
}

// dispatching marks a dispatch in flight until done is called with its session id ("" on
// failure): a runner may ask about the session before the dispatch command returns.
func (s *sessions) dispatching(settings sessionSettings) (done func(id string) *remoteSession) {
	s.mu.Lock()
	s.inFlight++
	s.mu.Unlock()
	return func(id string) *remoteSession {
		s.mu.Lock()
		defer s.mu.Unlock()
		s.inFlight--
		var r *remoteSession
		if k := sessionKey(id); k != "" {
			r = &remoteSession{dispatched: time.Now(), settings: settings, stops: make(chan stopResult, 4), started: make(chan struct{})}
			s.byKey[k] = r
			s.saved()
		}
		s.notify()
		return r
	}
}

// forget ends the adapter's interest in a session; its later callbacks are refused.
func (s *sessions) forget(id string) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if k := sessionKey(id); k != "" {
		delete(s.byKey, k)
		s.gone[k] = time.Now()
		s.saved()
	}
}

// start records that the session's exec wrapper asked for the settings.
func (s *sessions) start(r *remoteSession) {
	s.mu.Lock()
	defer s.mu.Unlock()
	select {
	case <-r.started:
	default:
		close(r.started)
	}
}

// lookup finds a session, waiting up to 15 seconds while a dispatch is in flight; busy
// reports that a dispatch was still in flight when it gave up, gone that the adapter gave
// up on the session.
func (s *sessions) lookup(ctx context.Context, id string) (r *remoteSession, busy, gone bool) {
	deadline := time.After(15 * time.Second)
	for {
		s.mu.Lock()
		k := sessionKey(id)
		r, waiting, changed := s.byKey[k], s.inFlight > 0, s.changed
		_, gone = s.gone[k]
		s.mu.Unlock()
		if r != nil || gone || !waiting {
			return r, false, gone
		}
		select {
		case <-changed:
		case <-deadline:
			return nil, true, false
		case <-ctx.Done():
			return nil, true, false
		}
	}
}

// taken reports a stop already taken, and records this one.
func (s *sessions) taken(r *remoteSession, id string) bool {
	s.mu.Lock()
	defer s.mu.Unlock()
	if id != "" && id == r.lastStop {
		return true
	}
	r.lastStop = id
	return false
}

func (a *agent) callbackHandler(v *tokenVerifier) http.Handler {
	auth := func(w http.ResponseWriter, r *http.Request) *remoteSession {
		tok, ok := strings.CutPrefix(r.Header.Get("Authorization"), "Bearer ")
		id, err := v.verify(tok)
		if !ok || err != nil {
			a.log.Printf("callback %s refused: %v", r.URL.Path, errors.Join(err, errSessionToken))
			http.Error(w, "invalid session token", http.StatusUnauthorized)
			return nil
		}
		s, busy, gone := a.sessions.lookup(r.Context(), id)
		switch {
		case busy:
			http.Error(w, "a dispatch is in progress; retry", http.StatusServiceUnavailable)
		case gone:
			http.Error(w, "this adapter gave up on the session", http.StatusGone)
		case s == nil:
			http.Error(w, "not a session of this adapter", http.StatusNotFound)
		}
		return s
	}
	mux := http.NewServeMux()
	mux.HandleFunc("GET /v1/session/settings", func(w http.ResponseWriter, r *http.Request) {
		if s := auth(w, r); s != nil {
			a.sessions.start(s)
			w.Header().Set("Content-Type", "application/json")
			_ = json.NewEncoder(w).Encode(s.settings)
		}
	})
	mux.HandleFunc("POST /v1/session/stop", func(w http.ResponseWriter, r *http.Request) {
		s := auth(w, r)
		if s == nil {
			return
		}
		var res stopResult
		// Room for the plan, question and message, JSON-escaped.
		dec := json.NewDecoder(http.MaxBytesReader(w, r.Body, 512<<10))
		dec.DisallowUnknownFields()
		if err := dec.Decode(&res); err != nil {
			http.Error(w, "invalid stop result", http.StatusBadRequest)
			return
		}
		if a.sessions.taken(s, res.ID) {
			w.WriteHeader(http.StatusNoContent)
			return
		}
		select {
		case s.stops <- res:
			w.WriteHeader(http.StatusNoContent)
		default:
			http.Error(w, "too many unread results", http.StatusTooManyRequests)
		}
	})
	return mux
}

// serveCallbacks runs the callback server until ctx ends, or returns its error.
func (a *agent) serveCallbacks(ctx context.Context, ln net.Listener) error {
	sh := a.cfg.SelfHosted
	v := &tokenVerifier{jwksURL: sh.JWKSURL, http: a.cfg.http, pool: sh.Environment, org: sh.Organization, now: time.Now}
	srv := &http.Server{Handler: a.callbackHandler(v), ReadHeaderTimeout: 10 * time.Second, ReadTimeout: time.Minute,
		WriteTimeout: time.Minute, MaxHeaderBytes: 16 << 10, ErrorLog: a.log, TLSConfig: sh.tls}
	go func() {
		<-ctx.Done()
		sctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
		defer cancel()
		_ = srv.Shutdown(sctx)
	}()
	var err error
	if sh.tls != nil {
		err = srv.ServeTLS(ln, "", "")
	} else {
		err = srv.Serve(ln)
	}
	if errors.Is(err, http.ErrServerClosed) {
		return nil
	}
	return err
}
