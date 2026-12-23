// Command fakegit is a test-only GitHub API stand-in for browser and simulator tests
// (deploy/compose.fakegit.yaml). It serves repository acme/widgets (id 42) over TLS from
// its own CA, which it writes to -ca so Schoty can trust it through SCHOTY_GIT_CA_FILE.
// Fixtures are set over plain HTTP on -control, published on loopback only. It is never
// part of the product image.
package main

import (
	"crypto/ecdsa"
	"crypto/elliptic"
	"crypto/rand"
	"crypto/tls"
	"crypto/x509"
	"crypto/x509/pkix"
	"encoding/json"
	"encoding/pem"
	"flag"
	"log"
	"math/big"
	"net/http"
	"os"
	"strings"
	"sync"
	"time"
)

const (
	token = "fakegit-token"
	aiKey = "fake-ai-key"
)

type state struct {
	mu       sync.Mutex
	origin   string
	pulls    []map[string]any
	statuses map[string][]map[string]any
	branches map[string]string
}

func main() {
	host := flag.String("host", "fakegit", "TLS host name")
	caPath := flag.String("ca", "/shared/ca.pem", "where to write the CA certificate")
	flag.Parse()
	cert, caPEM := issue(*host)
	if err := os.WriteFile(*caPath+".tmp", caPEM, 0o644); err != nil {
		log.Fatal(err)
	}
	if err := os.Rename(*caPath+".tmp", *caPath); err != nil {
		log.Fatal(err)
	}
	s := &state{origin: "https://" + *host + ":8443", statuses: map[string][]map[string]any{}, branches: map[string]string{"main": strings.Repeat("a", 40)}}
	go func() { log.Fatal(http.ListenAndServe(":8080", s.control())) }()
	srv := &http.Server{Addr: ":8443", Handler: s.api(), TLSConfig: &tls.Config{Certificates: []tls.Certificate{cert}}, ReadHeaderTimeout: 5 * time.Second}
	log.Fatal(srv.ListenAndServeTLS("", ""))
}

// issue creates a CA and a leaf certificate for host.
func issue(host string) (tls.Certificate, []byte) {
	caKey, _ := ecdsa.GenerateKey(elliptic.P256(), rand.Reader)
	ca := &x509.Certificate{SerialNumber: big.NewInt(1), Subject: pkix.Name{CommonName: "fakegit test CA"}, NotBefore: time.Now().Add(-time.Hour),
		NotAfter: time.Now().Add(24 * time.Hour), IsCA: true, BasicConstraintsValid: true, KeyUsage: x509.KeyUsageCertSign}
	caDER, err := x509.CreateCertificate(rand.Reader, ca, ca, &caKey.PublicKey, caKey)
	if err != nil {
		log.Fatal(err)
	}
	caCert, _ := x509.ParseCertificate(caDER)
	key, _ := ecdsa.GenerateKey(elliptic.P256(), rand.Reader)
	leaf := &x509.Certificate{SerialNumber: big.NewInt(2), Subject: pkix.Name{CommonName: host}, DNSNames: []string{host},
		NotBefore: time.Now().Add(-time.Hour), NotAfter: time.Now().Add(24 * time.Hour), ExtKeyUsage: []x509.ExtKeyUsage{x509.ExtKeyUsageServerAuth}}
	der, err := x509.CreateCertificate(rand.Reader, leaf, caCert, &key.PublicKey, caKey)
	if err != nil {
		log.Fatal(err)
	}
	return tls.Certificate{Certificate: [][]byte{der}, PrivateKey: key}, pem.EncodeToMemory(&pem.Block{Type: "CERTIFICATE", Bytes: caDER})
}

func write(w http.ResponseWriter, v any) {
	w.Header().Set("Content-Type", "application/json")
	_ = json.NewEncoder(w).Encode(v)
}

func (s *state) api() http.Handler {
	mux := http.NewServeMux()
	repo := func() map[string]any {
		return map[string]any{"id": 42, "full_name": "acme/widgets", "html_url": s.origin + "/acme/widgets", "default_branch": "main"}
	}
	// An OpenAI-compatible model for the AI assist journey (V4-2): it answers the summary
	// and subtask prompts with fixed text and reports usage.
	mux.HandleFunc("POST /v1/chat/completions", func(w http.ResponseWriter, r *http.Request) {
		if r.Header.Get("Authorization") != "Bearer "+aiKey {
			w.WriteHeader(401)
			return
		}
		var in struct {
			Messages []struct{ Content string } `json:"messages"`
		}
		if json.NewDecoder(r.Body).Decode(&in) != nil || len(in.Messages) != 2 {
			w.WriteHeader(400)
			return
		}
		answer := "The issue describes a defect; fix it and add a test."
		if strings.Contains(in.Messages[0].Content, `"subtasks"`) {
			answer = `{"subtasks": ["Reproduce the defect", "Write a regression test"]}`
		}
		write(w, map[string]any{"choices": []any{map[string]any{"message": map[string]any{"role": "assistant", "content": answer}}},
			"usage": map[string]any{"prompt_tokens": 1200, "completion_tokens": 300}})
	})
	mux.HandleFunc("GET /rate_limit", func(w http.ResponseWriter, _ *http.Request) { write(w, map[string]any{}) })
	mux.HandleFunc("GET /user", func(w http.ResponseWriter, _ *http.Request) { write(w, map[string]any{"id": 7, "login": "octo"}) })
	mux.HandleFunc("GET /repos/acme/widgets", func(w http.ResponseWriter, _ *http.Request) { write(w, repo()) })
	mux.HandleFunc("GET /repositories/42", func(w http.ResponseWriter, _ *http.Request) { write(w, repo()) })
	mux.HandleFunc("GET /repositories/42/pulls", func(w http.ResponseWriter, _ *http.Request) { write(w, s.pulls) })
	mux.HandleFunc("GET /repositories/42/pulls/{n}", func(w http.ResponseWriter, r *http.Request) {
		for _, p := range s.pulls {
			if jsonNumber(p["number"]) == r.PathValue("n") {
				write(w, p)
				return
			}
		}
		w.WriteHeader(404)
	})
	mux.HandleFunc("GET /repositories/42/commits", func(w http.ResponseWriter, _ *http.Request) { write(w, []any{}) })
	mux.HandleFunc("GET /repositories/42/commits/{sha}/status", func(w http.ResponseWriter, r *http.Request) {
		write(w, map[string]any{"statuses": append([]map[string]any{}, s.statuses[r.PathValue("sha")]...)})
	})
	mux.HandleFunc("GET /repositories/42/commits/{sha}/check-runs", func(w http.ResponseWriter, _ *http.Request) { w.WriteHeader(403) })
	mux.HandleFunc("GET /repositories/42/commits/{sha}", func(w http.ResponseWriter, r *http.Request) {
		sha := r.PathValue("sha")
		write(w, map[string]any{"sha": sha, "html_url": s.origin + "/acme/widgets/commit/" + sha,
			"commit": map[string]any{"message": "Commit", "committer": map[string]any{"date": time.Now().UTC()}}})
	})
	mux.HandleFunc("GET /repositories/42/git/ref/heads/{name...}", func(w http.ResponseWriter, r *http.Request) {
		if sha, ok := s.branches[r.PathValue("name")]; ok {
			write(w, map[string]any{"object": map[string]any{"sha": sha}})
			return
		}
		w.WriteHeader(404)
	})
	mux.HandleFunc("POST /repositories/42/git/refs", func(w http.ResponseWriter, r *http.Request) {
		var in struct{ Ref, SHA string }
		_ = json.NewDecoder(http.MaxBytesReader(w, r.Body, 4096)).Decode(&in)
		name := strings.TrimPrefix(in.Ref, "refs/heads/")
		if _, ok := s.branches[name]; ok || name == in.Ref {
			w.WriteHeader(422)
			return
		}
		s.branches[name] = in.SHA
		w.WriteHeader(201)
		write(w, map[string]any{"ref": in.Ref, "object": map[string]any{"sha": in.SHA}})
	})
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Header.Get("Authorization") != "Bearer "+token && r.URL.Path != "/v1/chat/completions" { // the model checks its own key
			w.WriteHeader(401)
			return
		}
		s.mu.Lock()
		defer s.mu.Unlock()
		mux.ServeHTTP(w, r)
	})
}

func jsonNumber(v any) string {
	b, _ := json.Marshal(v)
	return string(b)
}

// control sets fixtures: POST /pulls {number, title, ref, sha}, POST /statuses
// {sha, context, state}, GET /branches.
func (s *state) control() http.Handler {
	mux := http.NewServeMux()
	mux.HandleFunc("POST /pulls", func(w http.ResponseWriter, r *http.Request) {
		var in struct {
			Number          int
			Title, Ref, SHA string
		}
		if json.NewDecoder(r.Body).Decode(&in) != nil {
			w.WriteHeader(400)
			return
		}
		s.mu.Lock()
		defer s.mu.Unlock()
		s.pulls = append(s.pulls, map[string]any{"number": in.Number, "state": "open", "draft": false, "merged_at": nil, "title": in.Title, "body": "",
			"html_url": s.origin + "/acme/widgets/pull/" + jsonNumber(in.Number), "updated_at": time.Now().UTC(), "head": map[string]any{"ref": in.Ref, "sha": in.SHA}})
		w.WriteHeader(204)
	})
	mux.HandleFunc("POST /statuses", func(w http.ResponseWriter, r *http.Request) {
		var in struct{ SHA, Context, State string }
		if json.NewDecoder(r.Body).Decode(&in) != nil {
			w.WriteHeader(400)
			return
		}
		s.mu.Lock()
		defer s.mu.Unlock()
		s.statuses[in.SHA] = append(s.statuses[in.SHA], map[string]any{"context": in.Context, "state": in.State,
			"target_url": "https://ci.example/" + in.Context, "updated_at": time.Now().UTC()})
		w.WriteHeader(204)
	})
	mux.HandleFunc("GET /branches", func(w http.ResponseWriter, _ *http.Request) {
		s.mu.Lock()
		defer s.mu.Unlock()
		write(w, s.branches)
	})
	return mux
}
