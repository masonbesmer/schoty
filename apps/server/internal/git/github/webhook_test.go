package github

import (
	"crypto/hmac"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"net/http"
	"os"
	"reflect"
	"strings"
	"testing"
)

var secret = []byte("fixture-webhook-secret")

func sign(body []byte) string {
	m := hmac.New(sha256.New, secret)
	m.Write(body)
	return "sha256=" + hex.EncodeToString(m.Sum(nil))
}

func fixture(t *testing.T, name string) []byte {
	t.Helper()
	b, err := os.ReadFile("testdata/" + name)
	if err != nil {
		t.Fatal(err)
	}
	return b
}

func headers(event, id, sig string) http.Header {
	h := http.Header{}
	h.Set("X-GitHub-Event", event)
	h.Set("X-GitHub-Delivery", id)
	if sig != "" {
		h.Set("X-Hub-Signature-256", sig)
	}
	return h
}

func TestSignatureVerification(t *testing.T) {
	body := fixture(t, "push.json")
	good := sign(body)
	tampered := append([]byte{}, body...)
	tampered[10] ^= 1
	cases := []struct {
		name   string
		secret []byte
		body   []byte
		header string
		ok     bool
	}{
		{"valid", secret, body, good, true},
		{"tampered body", secret, tampered, good, false},
		{"wrong secret", []byte("other"), body, good, false},
		{"empty secret configured", nil, body, good, false},
		{"missing header", secret, body, "", false},
		{"sha1 legacy header value", secret, body, "sha1=" + good[7:47], false},
		{"not hex", secret, body, "sha256=zz", false},
		{"truncated", secret, body, good[:20], false},
	}
	for _, c := range cases {
		err := VerifySignature(c.secret, c.body, c.header)
		if (err == nil) != c.ok {
			t.Errorf("%s: err=%v", c.name, err)
		}
	}
}

func TestParseRequestRejectsBadEnvelopes(t *testing.T) {
	body := fixture(t, "push.json")
	if _, err := ParseRequest(secret, headers("push", "", sign(body)), body); !errors.Is(err, ErrMalformed) {
		t.Fatal("missing delivery id must be rejected")
	}
	if _, err := ParseRequest(secret, headers("push", "x'; DROP TABLE", sign(body)), body); !errors.Is(err, ErrMalformed) {
		t.Fatal("non-UUID-like delivery id must be rejected")
	}
	if _, err := ParseRequest(secret, headers("push", "72d3162e-cc78-11e3-81ab-4c9367dc0958", "sha256=00"), body); !errors.Is(err, ErrSignature) {
		t.Fatal("bad signature must be rejected before anything else")
	}
	big := make([]byte, MaxPayloadBytes+1)
	if _, err := ParseRequest(secret, headers("push", "72d3162e-cc78-11e3-81ab-4c9367dc0958", sign(big)), big); !errors.Is(err, ErrMalformed) {
		t.Fatal("oversized body must be rejected")
	}
}

func TestNormalizePullRequest(t *testing.T) {
	body := fixture(t, "pull_request.opened.json")
	d, err := ParseRequest(secret, headers("pull_request", "72d3162e-cc78-11e3-81ab-4c9367dc0958", sign(body)), body)
	if err != nil {
		t.Fatal(err)
	}
	links, err := Normalize(d)
	if err != nil {
		t.Fatal(err)
	}
	want := Link{Kind: "pull_request", RepoID: 555, RemoteID: "42", URL: "https://github.example/acme/app/pull/42",
		Title: "ENG-12: keep rank on drag", State: "open", HeadSHA: "1111111111111111111111111111111111111111",
		IssueKeys: []string{"ENG-12", "OPS-3"}}
	if len(links) != 1 || !reflect.DeepEqual(links[0], want) {
		t.Fatalf("got %+v", links)
	}
}

func TestNormalizePushOnlyLinksCommitsWithKeys(t *testing.T) {
	body := fixture(t, "push.json")
	links, err := Normalize(Delivery{Event: "push", Body: body})
	if err != nil {
		t.Fatal(err)
	}
	if len(links) != 1 || links[0].Title != "ENG-12 fix rank collision" || !reflect.DeepEqual(links[0].IssueKeys, []string{"ENG-12", "ENG-7"}) {
		t.Fatalf("got %+v", links)
	}
}

func TestNormalizeChecks(t *testing.T) {
	links, err := Normalize(Delivery{Event: "check_suite", Body: fixture(t, "check_suite.completed.json")})
	if err != nil || len(links) != 0 {
		t.Fatalf("check suites carry no individual check: %+v %v", links, err)
	}
	run := `{"repository":{"id":7},"check_run":{"name":"test","head_sha":"` + strings.Repeat("a", 40) + `","status":"completed",
		"conclusion":"failure","html_url":"https://github.com/o/r/runs/1","completed_at":"2026-12-03T10:00:00Z"}}`
	links, err = Normalize(Delivery{Event: "check_run", Body: []byte(run)})
	if err != nil || len(links) != 1 || links[0].Kind != "check" || len(links[0].Checks) != 1 || links[0].Checks[0].Status != "failure" ||
		links[0].Checks[0].Name != "test" || links[0].UpdatedAt.IsZero() {
		t.Fatalf("check run: %+v %v", links, err)
	}
	status := `{"repository":{"id":7},"sha":"` + strings.Repeat("b", 40) + `","context":"ci/lint","state":"pending","target_url":null,"updated_at":"2026-12-03T10:00:00Z"}`
	links, err = Normalize(Delivery{Event: "status", Body: []byte(status)})
	if err != nil || len(links) != 1 || links[0].Checks[0].Name != "ci/lint" || links[0].Checks[0].Status != "pending" {
		t.Fatalf("status: %+v %v", links, err)
	}
	if _, err := Normalize(Delivery{Event: "status", Body: []byte(`{"repository":{"id":7},"sha":"x","state":"success","updated_at":"2026-12-03T10:00:00Z"}`)}); !errors.Is(err, ErrMalformed) {
		t.Fatal("a status without context is malformed")
	}
}

func TestUnsupportedAndMalformed(t *testing.T) {
	if _, err := Normalize(Delivery{Event: "issues", Body: []byte(`{}`)}); !errors.Is(err, ErrUnsupported) {
		t.Fatal("issues events are not mirrored")
	}
	if _, err := Normalize(Delivery{Event: "pull_request", Body: []byte(`{"pull_request":`)}); !errors.Is(err, ErrMalformed) {
		t.Fatal("truncated JSON must be malformed")
	}
}

func TestIssueKeys(t *testing.T) {
	got := IssueKeys("ENG-12 and ENG-12 again", "lower eng-4, zero ENG-0, too long ABCDEFGHIJK-1, ok A1-9")
	if !reflect.DeepEqual(got, []string{"ENG-12", "A1-9"}) {
		t.Fatalf("got %v", got)
	}
}
