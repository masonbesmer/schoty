// Package github verifies and normalizes GitHub (and GitHub Enterprise Server) webhook
// deliveries. It never trusts payload content: signatures are checked over the raw body
// before parsing, sizes are bounded, and only the fields Schoty links on are extracted.
package github

import (
	"crypto/hmac"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"regexp"
	"schoty/internal/git"
	"strings"
	"time"
)

// MaxPayloadBytes bounds webhook bodies (GitHub caps deliveries at 25 MB; Schoty needs far less).
const MaxPayloadBytes = 5 << 20

var (
	ErrSignature   = errors.New("github: invalid or missing signature")
	ErrUnsupported = errors.New("github: unsupported event")
	ErrMalformed   = errors.New("github: malformed delivery")
)

// VerifySignature checks X-Hub-Signature-256 ("sha256=<hex>") in constant time.
// The legacy SHA-1 header is deliberately not accepted.
func VerifySignature(secret []byte, body []byte, header string) error {
	if len(secret) == 0 {
		return ErrSignature
	}
	hexSig, ok := strings.CutPrefix(header, "sha256=")
	if !ok {
		return ErrSignature
	}
	got, err := hex.DecodeString(hexSig)
	if err != nil || len(got) != sha256.Size {
		return ErrSignature
	}
	mac := hmac.New(sha256.New, secret)
	mac.Write(body)
	if !hmac.Equal(got, mac.Sum(nil)) {
		return ErrSignature
	}
	return nil
}

// Delivery is the verified envelope; DeliveryID is the dedup key (unique per connection).
type Delivery struct {
	DeliveryID string
	Event      string
	Body       []byte
}

var deliveryID = regexp.MustCompile(`^[0-9a-fA-F-]{8,64}$`)

// ParseRequest verifies a webhook request and returns its envelope. The caller then
// inserts (connection_id, DeliveryID) with a unique constraint; a conflict means replay.
func ParseRequest(secret []byte, h http.Header, body []byte) (Delivery, error) {
	if len(body) > MaxPayloadBytes {
		return Delivery{}, ErrMalformed
	}
	if err := VerifySignature(secret, body, h.Get("X-Hub-Signature-256")); err != nil {
		return Delivery{}, err
	}
	id := h.Get("X-GitHub-Delivery")
	event := h.Get("X-GitHub-Event")
	if !deliveryID.MatchString(id) || event == "" {
		return Delivery{}, ErrMalformed
	}
	return Delivery{DeliveryID: id, Event: event, Body: body}, nil
}

// MaxIssueKeys bounds keys taken from one object; each costs a database lookup.
const MaxIssueKeys = git.MaxIssueKeys

type repo struct {
	ID int64 `json:"id"`
}

// Normalize extracts links from a verified delivery. Unknown events return ErrUnsupported
// so the caller can acknowledge and drop them without storing raw payloads.
func Normalize(d Delivery) ([]Link, error) {
	switch d.Event {
	case "pull_request":
		var p struct {
			Repository  repo `json:"repository"`
			PullRequest struct {
				Number  int64     `json:"number"`
				State   string    `json:"state"`
				Draft   bool      `json:"draft"`
				Merged  bool      `json:"merged"`
				Title   string    `json:"title"`
				Body    *string   `json:"body"`
				HTMLURL string    `json:"html_url"`
				Updated time.Time `json:"updated_at"`
				Head    struct {
					Ref string `json:"ref"`
					SHA string `json:"sha"`
				} `json:"head"`
			} `json:"pull_request"`
		}
		if err := json.Unmarshal(d.Body, &p); err != nil || p.PullRequest.Number == 0 || p.Repository.ID == 0 {
			return nil, ErrMalformed
		}
		pr := p.PullRequest
		state := pr.State
		switch {
		case pr.Merged:
			state = "merged"
		case pr.Draft && state == "open":
			state = "draft"
		}
		body := ""
		if pr.Body != nil {
			body = *pr.Body
		}
		return []Link{{
			Kind: "pull_request", RepoID: p.Repository.ID, RemoteID: fmt.Sprint(pr.Number), URL: pr.HTMLURL,
			Title: truncate(pr.Title, 300), State: state, HeadSHA: pr.Head.SHA,
			IssueKeys: IssueKeys(pr.Head.Ref, pr.Title, body), UpdatedAt: pr.Updated,
		}}, nil
	case "push":
		var p struct {
			Repository repo `json:"repository"`
			Commits    []struct {
				ID        string    `json:"id"`
				Message   string    `json:"message"`
				URL       string    `json:"url"`
				Timestamp time.Time `json:"timestamp"`
			} `json:"commits"`
		}
		if err := json.Unmarshal(d.Body, &p); err != nil || p.Repository.ID == 0 {
			return nil, ErrMalformed
		}
		var links []Link
		for _, c := range p.Commits {
			keys := IssueKeys(c.Message)
			if len(keys) == 0 {
				continue
			}
			subject, _, _ := strings.Cut(c.Message, "\n")
			links = append(links, Link{Kind: "commit", RepoID: p.Repository.ID, RemoteID: c.ID, URL: c.URL, Title: truncate(subject, 300), HeadSHA: c.ID, IssueKeys: keys, UpdatedAt: c.Timestamp})
		}
		return links, nil
	case "check_run":
		var p struct {
			Repository repo `json:"repository"`
			CheckRun   struct {
				Name        string     `json:"name"`
				HeadSHA     string     `json:"head_sha"`
				Status      string     `json:"status"`
				Conclusion  *string    `json:"conclusion"`
				HTMLURL     string     `json:"html_url"`
				StartedAt   *time.Time `json:"started_at"`
				CompletedAt *time.Time `json:"completed_at"`
			} `json:"check_run"`
		}
		if err := json.Unmarshal(d.Body, &p); err != nil || p.Repository.ID == 0 || p.CheckRun.HeadSHA == "" || p.CheckRun.Name == "" {
			return nil, ErrMalformed
		}
		r := p.CheckRun
		check := git.Check{Name: truncate(r.Name, 200), Status: "pending", URL: r.HTMLURL}
		if r.Status == "completed" && r.Conclusion != nil {
			check.Status = CombineCI(*r.Conclusion)
		}
		switch {
		case r.CompletedAt != nil:
			check.UpdatedAt = *r.CompletedAt
		case r.StartedAt != nil:
			check.UpdatedAt = *r.StartedAt
		default:
			return nil, ErrMalformed
		}
		return []Link{{Kind: "check", RepoID: p.Repository.ID, RemoteID: r.HeadSHA, HeadSHA: r.HeadSHA, Checks: []git.Check{check}, UpdatedAt: check.UpdatedAt}}, nil
	case "status":
		var p struct {
			Repository repo      `json:"repository"`
			SHA        string    `json:"sha"`
			Context    string    `json:"context"`
			State      string    `json:"state"`
			TargetURL  *string   `json:"target_url"`
			UpdatedAt  time.Time `json:"updated_at"`
		}
		if err := json.Unmarshal(d.Body, &p); err != nil || p.Repository.ID == 0 || p.SHA == "" || p.Context == "" || p.UpdatedAt.IsZero() {
			return nil, ErrMalformed
		}
		check := git.Check{Name: truncate(p.Context, 200), Status: CombineCI(p.State), URL: deref(p.TargetURL), UpdatedAt: p.UpdatedAt}
		return []Link{{Kind: "check", RepoID: p.Repository.ID, RemoteID: p.SHA, HeadSHA: p.SHA, Checks: []git.Check{check}, UpdatedAt: p.UpdatedAt}}, nil
	case "check_suite":
		// Check runs arrive as check_run events; a suite carries no individual check.
		return nil, nil
	case "ping":
		return nil, nil
	default:
		return nil, ErrUnsupported
	}
}
