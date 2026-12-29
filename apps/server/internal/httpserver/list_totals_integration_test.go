//go:build integration

package httpserver_test

import (
	"fmt"
	"net/url"
	"strings"
	"testing"
)

// pageAll reads every page of a list and returns its items and each page's total.
func pageAll(t *testing.T, c *client, path string, limit int) ([]map[string]any, []any) {
	t.Helper()
	var items []map[string]any
	var totals []any
	join := "?"
	if strings.Contains(path, "?") {
		join = "&"
	}
	query := fmt.Sprintf("%slimit=%d", join, limit)
	for range 50 {
		body, _ := issueRequest(t, c, 200, "GET", path+query, nil, "", "")
		for _, item := range body["items"].([]any) {
			items = append(items, item.(map[string]any))
		}
		totals = append(totals, body["total"])
		cursor, ok := body["nextCursor"].(string)
		if !ok {
			return items, totals
		}
		query = fmt.Sprintf("%slimit=%d&cursor=%s", join, limit, url.QueryEscape(cursor))
	}
	t.Fatal("paging did not end")
	return nil, nil
}

// ADR 0210: a run's events say how many there are in all, for whoever may read the run, and nobody else gets them.
func TestAgentRunEventTotal(t *testing.T) {
	t.Parallel()
	_, owner, workspace, _, _ := bootMembershipServer(t)
	eng := createProjectFixture(t, owner, workspace, "eng", "ENG", "Engineering")
	dev, devID := registerWorkspaceMember(t, owner, workspace, "dev@example.test", "member")
	grantFixture(t, owner, eng, devID, "contributor")
	outsider, _ := registerWorkspaceMember(t, owner, workspace, "outsider@example.test", "member")
	profile, coder, _ := agentProfileFixture(t, owner, workspace, "Coder", []string{"coding"}, false, eng)
	pipeline := publishedPipeline(t, owner, eng, "Implement", pipelineDef(stage("code", "coding", nil, false, nil, nil)))
	issue := issueBody(t, dev, 201, "POST", workspace+"/issues", fieldObject{"projectId": leafID(eng), "title": "Busy"}, "", "busy")["id"].(string)
	run := issueBody(t, dev, 201, "POST", workspace+"/issues/"+issue+"/agent-runs", fieldObject{"pipelineId": pipeline, "agentProfileId": profile["id"]}, "", "")["id"].(string)
	events := workspace + "/agent-runs/" + run + "/events"
	l := claim(t, coder, workspace, run)
	for seq := 1; seq <= 5; seq++ {
		issueBody(t, coder, 200, "POST", events, l.with(fieldObject{"seq": seq, "message": fmt.Sprintf("Step %d", seq)}), "", "")
	}
	first := issueBody(t, dev, 200, "GET", events+"?limit=2", nil, "", "")
	later := issueBody(t, dev, 200, "GET", events+"?limit=2&after=4", nil, "", "")
	if len(first["items"].([]any)) != 2 || first["hasMore"] != true || first["total"] != float64(5) || later["total"] != float64(5) || later["hasMore"] != false {
		t.Fatalf("events: first %v, later %v", first, later)
	}
	issueRequest(t, outsider, 404, "GET", events+"?limit=2", nil, "", "")
}

// ADR 0210: comment and activity pages say how many items the list holds in all, so a client can say how many older
// ones remain. Every reader of the issue gets the same total (the items are the same for all of them); a reader who
// cannot read the issue, or another workspace, gets no total at all.
func TestCommentAndActivityTotals(t *testing.T) {
	t.Parallel()
	_, owner, workspace, other, _ := bootMembershipServer(t)
	guest, guestID := registerWorkspaceMember(t, owner, workspace, "guest@example.test", "guest")
	stranger, _ := registerWorkspaceMember(t, owner, workspace, "stranger@example.test", "guest")
	outsider, _ := registerWorkspaceMember(t, owner, other, "outsider@example.test", "member")
	project := createProjectFixture(t, owner, workspace, "core", "CORE", "Core")
	grantFixture(t, owner, project, guestID, "guest-commenter")
	issue, path := createGraphIssue(t, owner, workspace, project, "Thread", nil)
	_, neighbour := createGraphIssue(t, owner, workspace, project, "Neighbour", nil)

	var roots []string
	for at := range 7 {
		row, _ := issueRequest(t, owner, 201, "POST", path+"/comments", fieldObject{"body": document(paragraph(richText(fmt.Sprintf("Remark %d", at))))}, `"1"`, fmt.Sprintf("root-%d", at))
		roots = append(roots, row["id"].(string))
	}
	for at := range 3 {
		issueRequest(t, guest, 201, "POST", path+"/comments", fieldObject{"parentId": roots[0], "body": document(paragraph(richText(fmt.Sprintf("Reply %d", at))))}, `"1"`, fmt.Sprintf("reply-%d", at))
	}
	// A comment elsewhere counts there, not here.
	issueRequest(t, owner, 201, "POST", neighbour+"/comments", fieldObject{"body": document(paragraph(richText("Elsewhere")))}, `"1"`, "elsewhere")
	// A deleted comment keeps its place in the list, so it is counted.
	issueRequest(t, owner, 204, "DELETE", path+"/comments/"+roots[3], nil, `"1"`, "")

	for _, reader := range []*client{owner, guest} {
		for _, order := range []string{"", "?order=newest"} {
			items, totals := pageAll(t, reader, path+"/comments"+order, 3)
			if len(items) != 7 || len(totals) != 3 {
				t.Fatalf("comments %q: %d items in %d pages", order, len(items), len(totals))
			}
			for _, total := range totals {
				if total != float64(len(items)) {
					t.Fatalf("comments %q: total %v, paging found %d", order, total, len(items))
				}
			}
		}
		replies, totals := pageAll(t, reader, path+"/comments?parentId="+roots[0], 2)
		if len(replies) != 3 || totals[0] != float64(3) || totals[1] != float64(3) {
			t.Fatalf("replies: %d items, totals %v", len(replies), totals)
		}
		entries, totals := pageAll(t, reader, path+"/activity?order=newest", 4)
		about := 0
		for _, entry := range entries {
			if strings.HasPrefix(entry["kind"].(string), "comment.") {
				about++
			}
		}
		first, _ := issueRequest(t, reader, 200, "GET", path+"/activity?limit=4", nil, "", "")
		// issue.created, 7 + 3 comments made, 1 deleted.
		if len(entries) != 12 || about != 11 || first["total"] != float64(12) || first["commentEntries"] != float64(about) {
			t.Fatalf("activity: %d entries (%d about comments), first page %v/%v", len(entries), about, first["total"], first["commentEntries"])
		}
		for _, total := range totals {
			if total != float64(len(entries)) {
				t.Fatalf("activity: total %v, paging found %d", total, len(entries))
			}
		}
	}

	// The trash says how many it holds, page after page; the list of issues outside it says nothing.
	for at := range 3 {
		_, gone := createGraphIssue(t, owner, workspace, project, fmt.Sprintf("Gone-%d", at), nil) // the title is its idempotency key
		issueRequest(t, owner, 204, "DELETE", gone, nil, `"1"`, fmt.Sprintf("trash-%d", at))
	}
	trash, totals := pageAll(t, owner, workspace+"/issues?trashed=true&projectId="+leafID(project), 2)
	if len(trash) != 3 || len(totals) != 2 || totals[0] != float64(3) || totals[1] != float64(3) {
		t.Fatalf("trash: %d items, totals %v", len(trash), totals)
	}
	if open, _ := issueRequest(t, owner, 200, "GET", workspace+"/issues?projectId="+leafID(project), nil, "", ""); open["total"] != nil {
		t.Fatalf("a total outside the trash: %v", open["total"])
	}

	// No total without the issue: a guest without the project, another workspace, an unknown parent.
	issueRequest(t, stranger, 404, "GET", path+"/comments", nil, "", "")
	issueRequest(t, stranger, 404, "GET", path+"/activity", nil, "", "")
	issueRequest(t, outsider, 404, "GET", other+"/issues/"+issue["id"].(string)+"/comments", nil, "", "")
	issueRequest(t, outsider, 404, "GET", workspace+"/issues/"+issue["id"].(string)+"/activity", nil, "", "")
	issueRequest(t, owner, 404, "GET", neighbour+"/comments?parentId="+roots[0], nil, "", "")
}
