package main

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/url"
)

// client speaks the Schoty agent protocol (ADR 0046) with an agent-scoped API token.
type client struct {
	base, workspace, token string
	http                   *http.Client
}

type apiError struct {
	Status      int
	Code        string `json:"code"`
	ExpectedSeq *int64 `json:"expectedSeq"`
}

func (e *apiError) Error() string { return fmt.Sprintf("schoty: HTTP %d %s", e.Status, e.Code) }

type runSummary struct {
	ID             string `json:"id"`
	IssueKey       string `json:"issueKey"`
	AgentProfileID string `json:"agentProfileId"`
	AgentName      string `json:"agentName"`
}

type leaseInfo struct {
	Fence                    int64  `json:"fence"`
	LeaseSecret              string `json:"leaseSecret"`
	HeartbeatIntervalSeconds int    `json:"heartbeatIntervalSeconds"`
	NextSeq                  int64  `json:"nextSeq"`
	Currency                 string `json:"currency"`
}

type stageDef struct {
	ID             string   `json:"id"`
	Name           string   `json:"name"`
	Needs          []string `json:"needs"`
	TimeoutSeconds int      `json:"timeoutSeconds"`
	Approval       bool     `json:"approval"`
	Retries        int      `json:"retries"`
	Workspace      string   `json:"workspace"` // "none": no repository (ADR 0078)
	Plan           bool     `json:"plan"`
}

type issueInput struct {
	ID          string `json:"id"`
	Key         string `json:"key"`
	Title       string `json:"title"`
	Description string `json:"description"`
}

type snapshot struct {
	Definition struct {
		Stages []stageDef `json:"stages"`
	} `json:"definition"`
	Stages []struct {
		ID    string `json:"id"`
		State string `json:"state"`
	} `json:"stages"`
	Repositories []struct {
		FullName string `json:"fullName"`
	} `json:"repositories"`
	Issue       issueInput    `json:"issue"`
	MergePolicy string        `json:"mergePolicy"`
	Approvals   []runApproval `json:"approvals"`
	FollowUp    *followUp     `json:"followUp"` // ADR 0199
	FollowCI    bool          `json:"followCi"`
}

type runApproval struct {
	Kind  string `json:"kind"`
	State string `json:"state"`
}

type heartbeat struct {
	CancelRequested bool `json:"cancelRequested"`
	Approval        *struct {
		ID     string `json:"id"`
		State  string `json:"state"`
		Answer string `json:"answer"`
	} `json:"approval"`
}

type pullRequest struct {
	URL    string `json:"url"`
	Number int    `json:"number"`
	nodeID string // GitHub's GraphQL id, for auto-merge (ADR 0080)
	branch string // the branch, when the session chose it (ADR 0079)
}

type artifact struct {
	Kind  string `json:"kind"`
	URL   string `json:"url"`
	Label string `json:"label,omitempty"`
}

type event struct {
	Fence       int64        `json:"fence"`
	LeaseSecret string       `json:"leaseSecret"`
	Seq         int64        `json:"seq"`
	StageID     string       `json:"stageId,omitempty"`
	StageState  string       `json:"stageState,omitempty"`
	Message     string       `json:"message,omitempty"`
	Artifacts   []artifact   `json:"artifacts,omitempty"`
	PullRequest *pullRequest `json:"pullRequest,omitempty"`
}

func (c *client) do(ctx context.Context, method, path string, in, out any) error {
	var body io.Reader
	if in != nil {
		raw, err := json.Marshal(in)
		if err != nil {
			return err
		}
		body = bytes.NewReader(raw)
	}
	req, err := http.NewRequestWithContext(ctx, method, c.base+"/api/v4/workspaces/"+url.PathEscape(c.workspace)+path, body)
	if err != nil {
		return err
	}
	req.Header.Set("Authorization", "Bearer "+c.token)
	req.Header.Set("Accept", "application/json")
	if in != nil {
		req.Header.Set("Content-Type", "application/json")
	}
	res, err := c.http.Do(req)
	if err != nil {
		return err
	}
	defer res.Body.Close()
	raw, _ := io.ReadAll(io.LimitReader(res.Body, 4<<20))
	if res.StatusCode >= 300 {
		e := &apiError{Status: res.StatusCode}
		_ = json.Unmarshal(raw, e)
		return e
	}
	if out == nil {
		return nil
	}
	return json.Unmarshal(raw, out)
}

func (c *client) readyRuns(ctx context.Context, profile string) ([]runSummary, error) {
	q := url.Values{"state": {"ready"}}
	if profile != "" {
		q.Set("agentProfileId", profile)
	}
	var out struct {
		Items []runSummary `json:"items"`
	}
	err := c.do(ctx, "GET", "/agent-runs?"+q.Encode(), nil, &out)
	return out.Items, err
}

func (c *client) claim(ctx context.Context, run string) (leaseInfo, error) {
	var out leaseInfo
	err := c.do(ctx, "POST", "/agent-runs/"+url.PathEscape(run)+"/claim", nil, &out)
	return out, err
}

func (c *client) pipeline(ctx context.Context, run string) (*snapshot, error) {
	out := &snapshot{}
	err := c.do(ctx, "GET", "/agent-runs/"+url.PathEscape(run)+"/pipeline", nil, out)
	return out, err
}

func (c *client) post(ctx context.Context, run, action string, in, out any) error {
	return c.do(ctx, "POST", "/agent-runs/"+url.PathEscape(run)+"/"+action, in, out)
}
