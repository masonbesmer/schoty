//go:build integration

package httpserver_test

import (
	"context"
	"encoding/json"
	"fmt"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"net/url"
	"strings"
	"sync"
	"testing"

	"schoty/internal/attachment"
	"schoty/internal/db/dbtest"
	"schoty/internal/httpserver"
	"schoty/internal/identity"
	"schoty/internal/outbox"

	"github.com/jackc/pgx/v5/pgxpool"
)

const workspaceFixturePassword = "correct horse battery staple"

func bootMembershipServer(t *testing.T) (*dbtest.DB, *client, string, string, string) {
	t.Helper()
	return bootMembershipServerWithStorage(t, nil)
}

func bootMembershipServerWithStorage(t *testing.T, storage *attachment.Store) (*dbtest.DB, *client, string, string, string) {
	t.Helper()
	return bootServer(t, httpserver.Deps{Attachments: storage})
}

// bootServer fills in the database, identity, origin and (unless set) logging of deps.
func bootServer(t *testing.T, deps httpserver.Deps) (*dbtest.DB, *client, string, string, string) {
	t.Helper()
	db := dbtest.New(t)
	base, _ := url.Parse(origin)
	// TOTP and passkey enrollment work as on a configured instance (V7-3 tests).
	ids := identity.New(db.App, identity.WithMasterKey(make([]byte, 32)), identity.WithWebAuthn(base))
	if deps.Log == nil {
		deps.Log = slog.New(slog.DiscardHandler)
	}
	deps.Pool, deps.Identity, deps.Sec = db.App, ids, httpserver.Security{BaseURL: base, TrustedProxies: deps.Sec.TrustedProxies}
	if bootTracer != nil {
		cfg := db.App.Config().Copy()
		cfg.ConnConfig.Tracer = bootTracer
		pool, err := pgxpool.NewWithConfig(t.Context(), cfg)
		if err != nil {
			t.Fatal(err)
		}
		t.Cleanup(pool.Close)
		deps.Pool = pool
	}
	if deps.Hub != nil {
		queue, err := outbox.NewNotifyingQueue(db.App, deps.Log, deps.Hub.Notify)
		if err != nil {
			t.Fatal(err)
		}
		if err := queue.Start(t.Context()); err != nil {
			t.Fatal(err)
		}
		t.Cleanup(func() { _ = queue.Stop(context.Background()) })
	}
	srv := httptest.NewServer(httpserver.New(deps))
	t.Cleanup(srv.Close)
	owner := &client{t: t, srv: srv}
	setup, err := ids.CreateSetupToken(context.Background())
	if err != nil {
		t.Fatal(err)
	}
	admin, res := workspaceRequest(t, owner, 201, "POST", "/api/v4/setup", map[string]string{
		"setupToken": setup, "email": "owner@example.com", "displayName": "Owner", "password": workspaceFixturePassword,
	}, sameOrigin)
	owner.cookie = strings.SplitN(res.Header.Get("Set-Cookie"), ";", 2)[0]
	first, _ := workspaceRequest(t, owner, 200, "GET", "/api/v4/workspaces", nil, nil)
	second, _ := workspaceRequest(t, owner, 201, "POST", "/api/v4/workspaces", map[string]string{"slug": "second-workspace", "name": "Second Workspace"}, sameOrigin)
	a := "/api/v4/workspaces/" + first["items"].([]any)[0].(map[string]any)["id"].(string)
	b := "/api/v4/workspaces/" + second["id"].(string)
	return db, owner, a, b, admin["id"].(string)
}

func workspaceRequest(t *testing.T, c *client, want int, method, path string, body map[string]string, headers map[string]string) (map[string]any, *http.Response) {
	t.Helper()
	var payload []byte
	if body != nil {
		payload, _ = json.Marshal(body)
	}
	code, result, res := c.do(method, path, string(payload), headers)
	if code != want {
		t.Fatalf("%s %s: got status %d and problem %v, want %d", method, path, code, result["code"], want)
	}
	return result, res
}

func issueWorkspaceInvite(t *testing.T, issuer *client, workspace, email, role string) (string, string) {
	t.Helper()
	result, _ := workspaceRequest(t, issuer, 201, "POST", workspace+"/invites", map[string]string{"email": email, "role": role}, sameOrigin)
	invite := result["invite"].(map[string]any)
	if invite["role"] != role || invite["email"] != strings.ToLower(email) || invite["token"] != nil {
		t.Fatal("invite metadata does not match requested role and normalized email")
	}
	return result["token"].(string), invite["id"].(string)
}

func registerWorkspaceMember(t *testing.T, issuer *client, workspace, email, role string) (*client, string) {
	t.Helper()
	token, _ := issueWorkspaceInvite(t, issuer, workspace, email, role)
	member := &client{t: t, srv: issuer.srv}
	_, res := workspaceRequest(t, member, 201, "POST", workspace+"/invites/redeem", signupInvite(token), sameOrigin)
	member.cookie = strings.SplitN(res.Header.Get("Set-Cookie"), ";", 2)[0]
	user, _ := workspaceRequest(t, member, 200, "GET", "/api/v4/me", nil, nil)
	return member, user["id"].(string)
}

func signupInvite(token string) map[string]string {
	return map[string]string{"token": token, "displayName": "Invitee", "password": workspaceFixturePassword}
}

func workspaceVersion(t *testing.T, actor *client, workspace string) string {
	t.Helper()
	_, res := workspaceRequest(t, actor, 200, "GET", workspace, nil, nil)
	return res.Header.Get("ETag")
}

func workspacePrecondition(tag string) map[string]string {
	return map[string]string{"Origin": origin, "If-Match": tag}
}

func TestWorkspaceInvitationLifecycle(t *testing.T) {
	t.Parallel()
	db, owner, a, b, _ := bootMembershipServer(t)
	anon := &client{t: t, srv: owner.srv}
	token, id := issueWorkspaceInvite(t, owner, a, "New@Example.com", "member")
	workspaceRequest(t, anon, 401, "GET", a+"/invites", nil, nil)
	workspaceRequest(t, owner, 409, "POST", a+"/invites", map[string]string{"email": "new@example.com", "role": "guest"}, sameOrigin)
	list, _ := workspaceRequest(t, owner, 200, "GET", a+"/invites", nil, nil)
	listed := list["items"].([]any)
	if len(listed) != 1 || listed[0].(map[string]any)["id"] != id || listed[0].(map[string]any)["token"] != nil {
		t.Fatal("expected one invitation listing without token")
	}
	workspaceRequest(t, owner, 404, "DELETE", b+"/invites/"+id, nil, sameOrigin)
	workspaceRequest(t, anon, 403, "POST", a+"/invites/redeem", signupInvite(token), nil)
	workspaceRequest(t, anon, 400, "POST", b+"/invites/redeem", signupInvite(token), sameOrigin)
	workspaceRequest(t, anon, 422, "POST", a+"/invites/redeem", map[string]string{"token": token}, sameOrigin)
	joined, res := workspaceRequest(t, anon, 201, "POST", a+"/invites/redeem", signupInvite(token), sameOrigin)
	if joined["role"] != "member" || joined["workspaceId"] != a[strings.LastIndex(a, "/")+1:] {
		t.Fatal("redemption returned the wrong workspace or role")
	}
	cookie := strings.SplitN(res.Header.Get("Set-Cookie"), ";", 2)[0]
	member := &client{t: t, srv: owner.srv, cookie: cookie}
	me, _ := workspaceRequest(t, member, 200, "GET", "/api/v4/me", nil, nil)
	workspaceRequest(t, member, 200, "GET", a, nil, nil)
	workspaceRequest(t, member, 404, "GET", b, nil, nil)
	workspaceRequest(t, member, 403, "GET", a+"/members", nil, nil)
	workspaceRequest(t, member, 403, "GET", a+"/invites", nil, nil)
	workspaceRequest(t, member, 403, "POST", a+"/invites", map[string]string{"email": "other@example.com", "role": "member"}, sameOrigin)
	workspaceRequest(t, anon, 400, "POST", a+"/invites/redeem", signupInvite(token), sameOrigin)
	workspaceRequest(t, owner, 409, "POST", a+"/invites", map[string]string{"email": "new@example.com", "role": "guest"}, sameOrigin)

	ctx := context.Background()
	var unscoped int
	if err := db.App.QueryRow(ctx, "SELECT count(*) FROM workspace_invites").Scan(&unscoped); err != nil || unscoped != 0 {
		t.Fatalf("unscoped invite count %d, error %v", unscoped, err)
	}
	otherToken, _ := issueWorkspaceInvite(t, owner, b, "new@example.com", "guest")
	prompt, _ := workspaceRequest(t, anon, 409, "POST", b+"/invites/redeem", signupInvite(otherToken), sameOrigin)
	if prompt["code"] != "invite_sign_in_required" {
		t.Fatal("existing recipient must sign in")
	}
	wrong, _ := workspaceRequest(t, owner, 403, "POST", b+"/invites/redeem", map[string]string{"token": otherToken}, sameOrigin)
	if wrong["code"] != "invite_wrong_account" || strings.Contains(fmt.Sprint(wrong), "new@example.com") {
		t.Fatalf("someone else's invitation: %v", wrong)
	}
	if _, err := db.Owner.Exec(ctx, "UPDATE sessions SET recent_auth_at = now() - interval '1 hour' WHERE user_id = $1", me["id"]); err != nil {
		t.Fatal(err)
	}
	stale, _ := workspaceRequest(t, member, 403, "POST", b+"/invites/redeem", map[string]string{"token": otherToken}, sameOrigin)
	if stale["code"] != "recent_auth_required" {
		t.Fatal("existing recipient must have recent authentication")
	}
	workspaceRequest(t, member, 204, "POST", "/api/v4/auth/reauthenticate", map[string]string{"password": workspaceFixturePassword}, sameOrigin)
	joined, res = workspaceRequest(t, member, 201, "POST", b+"/invites/redeem", map[string]string{"token": otherToken}, sameOrigin)
	if joined["role"] != "guest" || res.Header.Get("Set-Cookie") != "" {
		t.Fatal("second workspace should keep the original account and session")
	}
	workspaceRequest(t, member, 200, "GET", b, nil, nil)
	workspaceRequest(t, member, 403, "GET", b+"/members", nil, nil)
	list, _ = workspaceRequest(t, member, 200, "GET", "/api/v4/workspaces", nil, nil)
	if len(list["items"].([]any)) != 2 {
		t.Fatal("existing account must see both memberships")
	}
	global, _ := workspaceRequest(t, owner, 200, "GET", "/api/v4/admin/invites", nil, nil)
	if len(global["items"].([]any)) != 0 {
		t.Fatal("tenant invitations leaked into instance administration")
	}

	expiredToken, expiredID := issueWorkspaceInvite(t, owner, b, "expired@example.com", "guest")
	if _, err := db.Owner.Exec(ctx, "UPDATE workspace_invites SET expires_at = now() - interval '1 second' WHERE id = $1", expiredID); err != nil {
		t.Fatal(err)
	}
	workspaceRequest(t, anon, 400, "POST", b+"/invites/redeem", signupInvite(expiredToken), sameOrigin)
	replacement, replacementID := issueWorkspaceInvite(t, owner, b, "expired@example.com", "guest")
	workspaceRequest(t, owner, 204, "DELETE", b+"/invites/"+replacementID, nil, sameOrigin)
	workspaceRequest(t, anon, 400, "POST", b+"/invites/redeem", signupInvite(replacement), sameOrigin)
}

func TestWorkspaceMemberAdministrationAndLastOwner(t *testing.T) {
	t.Parallel()
	db, owner, a, b, ownerID := bootMembershipServer(t)
	admin, adminID := registerWorkspaceMember(t, owner, a, "admin@example.com", "admin")
	member, memberID := registerWorkspaceMember(t, admin, a, "member@example.com", "member")
	version := workspaceVersion(t, owner, a)
	tag := workspacePrecondition(version)
	ownerPath, memberPath, adminPath := a+"/members/"+ownerID, a+"/members/"+memberID, a+"/members/"+adminID
	denied, _ := workspaceRequest(t, owner, 409, "DELETE", ownerPath, nil, tag)
	if denied["code"] != "last_owner" {
		t.Fatal("expected last owner protection")
	}
	workspaceRequest(t, owner, 409, "PATCH", ownerPath, map[string]string{"role": "admin"}, tag)
	workspaceRequest(t, admin, 403, "DELETE", ownerPath, nil, tag)
	workspaceRequest(t, admin, 403, "PATCH", memberPath, map[string]string{"role": "admin"}, tag)
	workspaceRequest(t, admin, 403, "POST", a+"/invites", map[string]string{"email": "other@example.com", "role": "admin"}, sameOrigin)
	workspaceRequest(t, admin, 404, "GET", b+"/members", nil, nil)
	workspaceRequest(t, owner, 404, "DELETE", b+"/members/"+memberID, nil, workspacePrecondition(workspaceVersion(t, owner, b)))
	workspaceRequest(t, owner, 428, "DELETE", memberPath, nil, sameOrigin)
	workspaceRequest(t, owner, 412, "PATCH", memberPath, map[string]string{"role": "admin"}, workspacePrecondition(`"1"`))
	page, res := workspaceRequest(t, admin, 200, "GET", a+"/members?limit=1", nil, nil)
	cursor := page["nextCursor"].(string)
	next, _ := workspaceRequest(t, admin, 200, "GET", a+"/members?cursor="+url.QueryEscape(cursor), nil, nil)
	if len(page["items"].([]any)) != 1 || len(next["items"].([]any)) != 2 || res.Header.Get("ETag") != version {
		t.Fatal("member pagination must return the same workspace version")
	}

	ctx := context.Background()
	workspaceID := a[strings.LastIndex(a, "/")+1:]
	inserted, err := db.Owner.Exec(ctx, `INSERT INTO project_grants (workspace_id,project_id,user_id,role)
		SELECT workspace_id,id,$2,'contributor' FROM projects WHERE workspace_id=$1`, workspaceID, memberID)
	if err != nil || inserted.RowsAffected() == 0 {
		t.Fatalf("grants: %v", err)
	}
	updated, res := workspaceRequest(t, admin, 200, "PATCH", memberPath, map[string]string{"role": "guest"}, tag)
	if updated["role"] != "guest" || res.Header.Get("ETag") == version {
		t.Fatal("guest update must advance the workspace version")
	}
	var grants int
	if err := db.Owner.QueryRow(ctx, `SELECT count(*) FROM project_grants WHERE user_id=$1`, memberID).Scan(&grants); err != nil || grants != 0 {
		t.Fatalf("guest retained an elevated grant: %d (%v)", grants, err)
	}
	// The grants ADR 0010 removed are in the details of the role change (A03-18).
	var removed int64
	if err := db.Owner.QueryRow(ctx, `SELECT jsonb_array_length(details->'removedGrants') FROM audit_events
		WHERE action = 'workspace.member_role_changed' AND target_id = $1 AND details->>'to' = 'guest'
		  AND details->'removedGrants'->0->>'role' = 'contributor' AND details->'removedGrants'->0->>'project' IS NOT NULL`, memberID).Scan(&removed); err != nil || removed != inserted.RowsAffected() {
		t.Fatalf("removed grants in the audit: %d of %d (%v)", removed, inserted.RowsAffected(), err)
	}
	adminToken, _ := issueWorkspaceInvite(t, admin, a, "pending@example.com", "guest")
	_, res = workspaceRequest(t, owner, 200, "PATCH", adminPath, map[string]string{"role": "member"}, workspacePrecondition(res.Header.Get("ETag")))
	anon := &client{t: t, srv: owner.srv}
	workspaceRequest(t, anon, 400, "POST", a+"/invites/redeem", signupInvite(adminToken), sameOrigin)
	workspaceRequest(t, owner, 204, "DELETE", memberPath, nil, workspacePrecondition(res.Header.Get("ETag")))
	workspaceRequest(t, member, 404, "GET", a, nil, nil)
	workspaceRequest(t, member, 200, "GET", "/api/v4/me", nil, nil)
	_, res = workspaceRequest(t, owner, 200, "PATCH", adminPath, map[string]string{"role": "owner"}, workspacePrecondition(workspaceVersion(t, owner, a)))

	tag = workspacePrecondition(res.Header.Get("ETag"))
	var wg sync.WaitGroup
	statuses := make(chan int, 2)
	wg.Go(func() { code, _, _ := owner.do("DELETE", ownerPath, "", tag); statuses <- code })
	wg.Go(func() { code, _, _ := admin.do("DELETE", adminPath, "", tag); statuses <- code })
	wg.Wait()
	close(statuses)
	outcomes := map[int]int{}
	for code := range statuses {
		outcomes[code]++
	}
	if outcomes[204] != 1 || outcomes[412] != 1 {
		t.Fatalf("concurrent owner removal outcomes: %v", outcomes)
	}
	var owners int
	if err := db.Owner.QueryRow(ctx, "SELECT count(*) FROM workspace_memberships WHERE workspace_id=$1 AND role='owner'", workspaceID).Scan(&owners); err != nil || owners != 1 {
		t.Fatalf("expected one surviving owner, got %d (%v)", owners, err)
	}
}

func TestWorkspaceInviteRollsBackAndRedeemsOnce(t *testing.T) {
	t.Parallel()
	db, owner, workspace, _, _ := bootMembershipServer(t)
	token, inviteID := issueWorkspaceInvite(t, owner, workspace, "race@example.com", "member")
	anon := &client{t: t, srv: owner.srv}
	ctx := context.Background()
	if _, err := db.Owner.Exec(ctx, `ALTER TABLE outbox_events ADD CONSTRAINT reject_membership_test
		CHECK (type <> 'workspace.member_added')`); err != nil {
		t.Fatal(err)
	}
	_, res := workspaceRequest(t, anon, 500, "POST", workspace+"/invites/redeem", signupInvite(token), sameOrigin)
	if res.Header.Get("Set-Cookie") != "" {
		t.Fatal("failed redemption issued a session cookie")
	}
	var accounts int
	var used bool
	if err := db.Owner.QueryRow(ctx, `SELECT (SELECT count(*) FROM users WHERE email_normalized='race@example.com'),
		redeemed_at IS NOT NULL FROM workspace_invites WHERE id=$1`, inviteID).Scan(&accounts, &used); err != nil || accounts != 0 || used {
		t.Fatalf("failed redemption persisted an account or consumed the invite: %d %t (%v)", accounts, used, err)
	}
	if _, err := db.Owner.Exec(ctx, "ALTER TABLE outbox_events DROP CONSTRAINT reject_membership_test"); err != nil {
		t.Fatal(err)
	}
	payload, _ := json.Marshal(signupInvite(token))
	var wg sync.WaitGroup
	results := make(chan int, 6)
	for range 6 {
		wg.Go(func() {
			code, _, _ := anon.do("POST", workspace+"/invites/redeem", string(payload), sameOrigin)
			results <- code
		})
	}
	wg.Wait()
	close(results)
	outcomes := map[int]int{}
	for code := range results {
		outcomes[code]++
	}
	if outcomes[201] != 1 || outcomes[400] != 5 {
		t.Fatalf("concurrent redemption outcomes: %v", outcomes)
	}
	var members, sessions, audited, evented, leaks int
	if err := db.Owner.QueryRow(ctx, `SELECT
		(SELECT count(*) FROM workspace_memberships m JOIN users u ON u.id=m.user_id WHERE u.email_normalized='race@example.com'),
		(SELECT count(*) FROM sessions s JOIN users u ON u.id=s.user_id WHERE u.email_normalized='race@example.com'),
		(SELECT count(*) FROM audit_events WHERE action='workspace.member_added'),
		(SELECT count(*) FROM outbox_events WHERE type='workspace.member_added'),
		(SELECT count(*) FROM audit_events WHERE details::text LIKE '%' || $1 || '%') +
		(SELECT count(*) FROM outbox_events WHERE payload::text LIKE '%' || $1 || '%')`,
		token).Scan(&members, &sessions, &audited, &evented, &leaks); err != nil || members != 1 || sessions != 1 || audited != 1 || evented != 1 || leaks != 0 {
		t.Fatalf("unexpected persisted results: members=%d sessions=%d audit=%d outbox=%d leaks=%d (%v)", members, sessions, audited, evented, leaks, err)
	}
}
