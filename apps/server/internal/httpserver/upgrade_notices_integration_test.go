//go:build integration

package httpserver_test

import (
	"testing"
	"time"

	"github.com/google/uuid"
)

// V20-2 (ADR 0083): a person lists only their own live notices and dismisses only their
// own; API tokens are refused.
func TestUpgradeNotices(t *testing.T) {
	t.Parallel()
	d, owner, workspace, _, ownerID := bootMembershipServer(t)
	member, memberID := registerWorkspaceMember(t, owner, workspace, "member@example.test", "member")
	notice := func(user, key string, age time.Duration, dismissed bool) string {
		t.Helper()
		var id string
		if err := d.Owner.QueryRow(t.Context(), `INSERT INTO upgrade_notices (user_id, key, created_at, dismissed_at)
			VALUES ($1, $2, now() - make_interval(hours => $3), CASE WHEN $4 THEN now() END) RETURNING id`,
			user, key, int(age.Hours()), dismissed).Scan(&id); err != nil {
			t.Fatal(err)
		}
		return id
	}
	live := notice(ownerID, "workspaces-2.0", 29*24*time.Hour, false)
	notice(ownerID, "expired", 31*24*time.Hour, false)
	notice(ownerID, "dismissed", time.Hour, true)
	other := notice(memberID, "workspaces-2.0", time.Hour, false)

	list := func(c *client) []string {
		t.Helper()
		out, _ := issueRequest(t, c, 200, "GET", "/api/v4/me/notices", nil, "", "")
		var ids []string
		for _, item := range out["items"].([]any) {
			row := item.(map[string]any)
			if row["key"] == nil || row["createdAt"] == nil {
				t.Fatalf("notice fields: %v", row)
			}
			ids = append(ids, row["id"].(string))
		}
		return ids
	}
	if got := list(owner); len(got) != 1 || got[0] != live {
		t.Fatalf("owner notices: %v, want only %s", got, live)
	}
	if got := list(member); len(got) != 1 || got[0] != other {
		t.Fatalf("member notices: %v", got)
	}

	// Another person's notice, and one that does not exist, are not found.
	issueRequest(t, owner, 404, "POST", "/api/v4/me/notices/"+other+"/dismiss", nil, "", "")
	issueRequest(t, owner, 404, "POST", "/api/v4/me/notices/"+uuid.NewString()+"/dismiss", nil, "", "")
	if got := list(member); len(got) != 1 {
		t.Fatal("another person dismissed the member's notice")
	}

	// API tokens cannot list or dismiss.
	token, _ := issueRequest(t, owner, 201, "POST", workspace+"/me/api-tokens", fieldObject{"name": "laptop", "scopes": []string{"issues:read"}, "expiresAt": time.Now().AddDate(0, 1, 0)}, "", "")
	bearer := &client{t: t, srv: owner.srv, bearer: token["secret"].(string)}
	for _, call := range [][2]string{{"GET", "/api/v4/me/notices"}, {"POST", "/api/v4/me/notices/" + live + "/dismiss"}} {
		if out, _ := issueRequest(t, bearer, 403, call[0], call[1], nil, "", ""); out["code"] != "token_not_allowed" {
			t.Fatalf("token %s: %v", call[1], out)
		}
	}
	issueRequest(t, &client{t: t, srv: owner.srv}, 401, "GET", "/api/v4/me/notices", nil, "", "")

	// Dismissed for good; dismissing again changes nothing.
	issueRequest(t, owner, 204, "POST", "/api/v4/me/notices/"+live+"/dismiss", nil, "", "")
	if got := list(owner); len(got) != 0 {
		t.Fatalf("dismissed notice still listed: %v", got)
	}
	issueRequest(t, owner, 204, "POST", "/api/v4/me/notices/"+live+"/dismiss", nil, "", "")
	if got := list(member); len(got) != 1 {
		t.Fatal("dismissing changed another person's notices")
	}
}
