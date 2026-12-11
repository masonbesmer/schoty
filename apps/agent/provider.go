package main

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"strings"
)

// openPullRequest opens (or finds the open) pull request for branch through the provider's
// REST API with the operator's token. It never merges; see enableAutoMerge.
func openPullRequest(ctx context.Context, hc *http.Client, repo *RepoConfig, branch, base, title, body string) (*pullRequest, error) {
	if repo.Provider == "gitlab" {
		project := "/projects/" + url.PathEscape(repo.ProviderRepo) + "/merge_requests"
		var mr struct {
			IID    int    `json:"iid"`
			WebURL string `json:"web_url"`
		}
		status, err := providerCall(ctx, hc, repo, "POST", project, map[string]any{"source_branch": branch, "target_branch": base, "title": title, "description": body}, &mr)
		if status == http.StatusConflict {
			var open []struct {
				IID    int    `json:"iid"`
				WebURL string `json:"web_url"`
			}
			if _, err = providerCall(ctx, hc, repo, "GET", project+"?state=opened&source_branch="+url.QueryEscape(branch), nil, &open); err == nil && len(open) > 0 {
				mr.IID, mr.WebURL = open[0].IID, open[0].WebURL
			}
		}
		if err != nil {
			return nil, err
		}
		return &pullRequest{URL: mr.WebURL, Number: mr.IID}, nil
	}
	pulls := "/repos/" + repo.ProviderRepo + "/pulls"
	var pr struct {
		Number  int    `json:"number"`
		HTMLURL string `json:"html_url"`
		NodeID  string `json:"node_id"`
	}
	status, err := providerCall(ctx, hc, repo, "POST", pulls, map[string]any{"title": title, "head": branch, "base": base, "body": body}, &pr)
	if status == http.StatusUnprocessableEntity { // a pull request for the branch already exists
		owner, _, _ := strings.Cut(repo.ProviderRepo, "/")
		var open []struct {
			Number  int    `json:"number"`
			HTMLURL string `json:"html_url"`
			NodeID  string `json:"node_id"`
		}
		if _, err = providerCall(ctx, hc, repo, "GET", pulls+"?state=open&head="+url.QueryEscape(owner+":"+branch), nil, &open); err == nil && len(open) > 0 {
			pr.Number, pr.HTMLURL, pr.NodeID = open[0].Number, open[0].HTMLURL, open[0].NodeID
		} else if err == nil {
			err = fmt.Errorf("github: pull request refused (HTTP 422)")
		}
	}
	if err != nil {
		return nil, err
	}
	return &pullRequest{URL: pr.HTMLURL, Number: pr.Number, nodeID: pr.NodeID}, nil
}

// enableAutoMerge asks the provider to merge the pull request by itself once its branch
// protection allows (ADR 0080): GitHub's enablePullRequestAutoMerge, GitLab's merge when the
// pipeline succeeds. The provider, not the adapter, decides when it merges.
func enableAutoMerge(ctx context.Context, hc *http.Client, repo *RepoConfig, pr *pullRequest) error {
	method := repo.AutoMerge.Method
	if repo.Provider == "gitlab" {
		path := fmt.Sprintf("/projects/%s/merge_requests/%d/merge", url.PathEscape(repo.ProviderRepo), pr.Number)
		var out map[string]any
		_, err := providerCall(ctx, hc, repo, "PUT", path, map[string]any{"merge_when_pipeline_succeeds": true, "squash": method == "squash"}, &out)
		return err
	}
	if pr.nodeID == "" {
		return errors.New("github: the pull request has no node id")
	}
	var out struct {
		Errors []struct {
			Message string `json:"message"`
		} `json:"errors"`
	}
	// GraphQL is /graphql on api.github.com and /api/graphql on GitHub Enterprise Server,
	// whose REST base ends in /api/v3.
	gql := *repo
	gql.APIBase = strings.TrimSuffix(repo.APIBase, "/v3")
	_, err := providerCall(ctx, hc, &gql, "POST", "/graphql", map[string]any{
		"query":     "mutation($id: ID!, $method: PullRequestMergeMethod!) { enablePullRequestAutoMerge(input: {pullRequestId: $id, mergeMethod: $method}) { clientMutationId } }",
		"variables": map[string]any{"id": pr.nodeID, "method": strings.ToUpper(method)},
	}, &out)
	if err == nil && len(out.Errors) > 0 {
		err = fmt.Errorf("github: %s", truncate(out.Errors[0].Message, 300))
	}
	return err
}

func providerCall(ctx context.Context, hc *http.Client, repo *RepoConfig, method, path string, in, out any) (int, error) {
	var body io.Reader
	if in != nil {
		raw, _ := json.Marshal(in)
		body = bytes.NewReader(raw)
	}
	req, err := http.NewRequestWithContext(ctx, method, repo.APIBase+path, body)
	if err != nil {
		return 0, err
	}
	if repo.Provider == "gitlab" {
		req.Header.Set("PRIVATE-TOKEN", repo.token)
	} else {
		req.Header.Set("Authorization", "Bearer "+repo.token)
		req.Header.Set("Accept", "application/vnd.github+json")
		req.Header.Set("X-GitHub-Api-Version", "2022-11-28")
	}
	req.Header.Set("Content-Type", "application/json")
	res, err := hc.Do(req)
	if err != nil {
		return 0, err
	}
	defer res.Body.Close()
	raw, _ := io.ReadAll(io.LimitReader(res.Body, 1<<20))
	if res.StatusCode >= 300 {
		return res.StatusCode, fmt.Errorf("%s: %s %s: HTTP %d", repo.Provider, method, strings.SplitN(path, "?", 2)[0], res.StatusCode)
	}
	return res.StatusCode, json.Unmarshal(raw, out)
}
