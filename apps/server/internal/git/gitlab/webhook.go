package gitlab

import (
	"crypto/sha256"
	"crypto/subtle"
	"encoding/json"
	"errors"
	"net/http"
	"regexp"
	"strconv"
	"strings"
	"time"

	"schoty/internal/git"
)

var (
	ErrSignature   = errors.New("gitlab: webhook token invalid")
	ErrMalformed   = errors.New("gitlab: malformed webhook")
	ErrUnsupported = errors.New("gitlab: unsupported event")
)

// MaxPayloadBytes bounds a delivery; GitLab push hooks list at most 20 commits.
const MaxPayloadBytes = 5 << 20

// Delivery is the verified envelope; DeliveryID is the dedup key (unique per connection).
type Delivery struct {
	DeliveryID string
	Event      string
	Body       []byte
}

var deliveryID = regexp.MustCompile(`^[0-9a-fA-F-]{8,64}$`)

// VerifyToken compares X-Gitlab-Token with the secret in constant time (hashing both
// first so lengths do not leak).
func VerifyToken(secret []byte, header string) error {
	if header == "" || len(secret) == 0 {
		return ErrSignature
	}
	a, b := sha256.Sum256(secret), sha256.Sum256([]byte(header))
	if subtle.ConstantTimeCompare(a[:], b[:]) != 1 {
		return ErrSignature
	}
	return nil
}

// ParseRequest verifies a webhook request and returns its envelope. Retries of one
// event carry the same Idempotency-Key (GitLab 17.4+); older versions send only
// X-Gitlab-Event-UUID.
func ParseRequest(secret []byte, h http.Header, body []byte) (Delivery, error) {
	if len(body) > MaxPayloadBytes {
		return Delivery{}, ErrMalformed
	}
	if err := VerifyToken(secret, h.Get("X-Gitlab-Token")); err != nil {
		return Delivery{}, err
	}
	id := h.Get("Idempotency-Key")
	if id == "" {
		id = h.Get("X-Gitlab-Event-UUID")
	}
	event := h.Get("X-Gitlab-Event")
	if !deliveryID.MatchString(id) || event == "" {
		return Delivery{}, ErrMalformed
	}
	return Delivery{DeliveryID: id, Event: event, Body: body}, nil
}

// glTime accepts GitLab's webhook times: RFC 3339 or "2006-01-02 15:04:05 UTC".
type glTime struct{ time.Time }

func (t *glTime) UnmarshalJSON(b []byte) error {
	var s string
	if err := json.Unmarshal(b, &s); err != nil || s == "" {
		return nil // null or absent
	}
	for _, layout := range []string{time.RFC3339Nano, "2006-01-02 15:04:05 MST", "2006-01-02 15:04:05 -0700"} {
		if v, err := time.Parse(layout, s); err == nil {
			t.Time = v
			return nil
		}
	}
	return errors.New("gitlab: bad time " + strconv.Quote(s))
}

type project struct {
	ID     int64  `json:"id"`
	WebURL string `json:"web_url"`
}

// Normalize extracts links from a verified delivery. Unknown events return ErrUnsupported
// so the caller can acknowledge and drop them without storing raw payloads.
func Normalize(d Delivery) ([]git.Link, error) {
	switch d.Event {
	case "Merge Request Hook":
		var p struct {
			Project project `json:"project"`
			Attrs   struct {
				IID          int64   `json:"iid"`
				State        string  `json:"state"`
				Draft        bool    `json:"draft"`
				WIP          bool    `json:"work_in_progress"`
				Title        string  `json:"title"`
				Description  *string `json:"description"`
				URL          string  `json:"url"`
				UpdatedAt    glTime  `json:"updated_at"`
				SourceBranch string  `json:"source_branch"`
				LastCommit   struct {
					ID string `json:"id"`
				} `json:"last_commit"`
			} `json:"object_attributes"`
		}
		if err := json.Unmarshal(d.Body, &p); err != nil || p.Attrs.IID == 0 || p.Project.ID == 0 {
			return nil, ErrMalformed
		}
		a := p.Attrs
		desc := ""
		if a.Description != nil {
			desc = *a.Description
		}
		return []git.Link{{Kind: "pull_request", RepoID: p.Project.ID, RemoteID: strconv.FormatInt(a.IID, 10), URL: a.URL,
			Title: git.Truncate(a.Title, 300), State: mrState(a.State, a.Draft || a.WIP), HeadSHA: a.LastCommit.ID,
			IssueKeys: git.IssueKeys(a.SourceBranch, a.Title, desc), UpdatedAt: a.UpdatedAt.Time}}, nil
	case "Push Hook":
		var p struct {
			Project project `json:"project"`
			Commits []struct {
				ID        string `json:"id"`
				Message   string `json:"message"`
				Title     string `json:"title"`
				URL       string `json:"url"`
				Timestamp glTime `json:"timestamp"`
			} `json:"commits"`
		}
		if err := json.Unmarshal(d.Body, &p); err != nil || p.Project.ID == 0 {
			return nil, ErrMalformed
		}
		var links []git.Link
		for _, c := range p.Commits {
			keys := git.IssueKeys(c.Message)
			if len(keys) == 0 {
				continue
			}
			subject := c.Title
			if subject == "" {
				subject, _, _ = strings.Cut(c.Message, "\n")
			}
			links = append(links, git.Link{Kind: "commit", RepoID: p.Project.ID, RemoteID: c.ID, URL: c.URL, Title: git.Truncate(subject, 300),
				HeadSHA: c.ID, IssueKeys: keys, UpdatedAt: c.Timestamp.Time})
		}
		return links, nil
	case "Job Hook":
		var p struct {
			ProjectID  int64   `json:"project_id"`
			SHA        string  `json:"sha"`
			Name       string  `json:"build_name"`
			Status     string  `json:"build_status"`
			ID         int64   `json:"build_id"`
			Started    *glTime `json:"build_started_at"`
			Finished   *glTime `json:"build_finished_at"`
			Created    glTime  `json:"build_created_at"`
			Repository struct {
				Homepage string `json:"homepage"`
			} `json:"repository"`
		}
		if err := json.Unmarshal(d.Body, &p); err != nil || p.ProjectID == 0 || p.SHA == "" || p.Name == "" {
			return nil, ErrMalformed
		}
		status := git.CombineCI(p.Status)
		if status == "" {
			return nil, nil // manual job not started
		}
		at := p.Created.Time
		if p.Finished != nil && !p.Finished.IsZero() {
			at = p.Finished.Time
		} else if p.Started != nil && !p.Started.IsZero() {
			at = p.Started.Time
		}
		if at.IsZero() {
			return nil, ErrMalformed
		}
		check := git.Check{Name: git.Truncate(p.Name, 200), Status: status, UpdatedAt: at}
		if p.Repository.Homepage != "" && p.ID > 0 {
			check.URL = p.Repository.Homepage + "/-/jobs/" + strconv.FormatInt(p.ID, 10)
		}
		return []git.Link{{Kind: "check", RepoID: p.ProjectID, RemoteID: p.SHA, HeadSHA: p.SHA, Checks: []git.Check{check}, UpdatedAt: at}}, nil
	case "Pipeline Hook":
		// Job hooks carry each job; a pipeline event only prompts polling to repair
		// anything missed, so it updates no state on its own.
		return nil, nil
	default:
		return nil, ErrUnsupported
	}
}
