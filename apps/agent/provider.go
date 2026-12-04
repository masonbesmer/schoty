package main

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"strings"
)

// openPullRequest opens (or finds the open) pull request for branch through the provider's
// REST API with the operator's token. It never merges.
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
	}
	status, err := providerCall(ctx, hc, repo, "POST", pulls, map[string]any{"title": title, "head": branch, "base": base, "body": body}, &pr)
	if status == http.StatusUnprocessableEntity { // a pull request for the branch already exists
		owner, _, _ := strings.Cut(repo.ProviderRepo, "/")
		var open []struct {
			Number  int    `json:"number"`
			HTMLURL string `json:"html_url"`
		}
		if _, err = providerCall(ctx, hc, repo, "GET", pulls+"?state=open&head="+url.QueryEscape(owner+":"+branch), nil, &open); err == nil && len(open) > 0 {
			pr.Number, pr.HTMLURL = open[0].Number, open[0].HTMLURL
		} else if err == nil {
			err = fmt.Errorf("github: pull request refused (HTTP 422)")
		}
	}
	if err != nil {
		return nil, err
	}
	return &pullRequest{URL: pr.HTMLURL, Number: pr.Number}, nil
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
