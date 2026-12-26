//go:build integration

package identity_test

import (
	"context"
	"errors"
	"net/netip"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"schoty/internal/db/dbtest"
	"schoty/internal/identity"

	"github.com/google/uuid"
)

const pw = "correct horse battery staple"

func meta(ip string) identity.Meta {
	return identity.Meta{IP: netip.MustParseAddr(ip), RequestID: "req-test", UserAgent: "test"}
}

func setupAdmin(t *testing.T, s *identity.Service) identity.SessionResult {
	t.Helper()
	ctx := context.Background()
	tok, err := s.CreateSetupToken(ctx)
	if err != nil {
		t.Fatal(err)
	}
	res, err := s.Setup(ctx, meta("10.0.0.1"), tok, "Admin@Example.com", "Admin", pw)
	if err != nil {
		t.Fatal(err)
	}
	return res
}

func TestSetupIsSingleUseAndRaceSafe(t *testing.T) {
	t.Parallel()
	d := dbtest.New(t)
	s := identity.New(d.App)
	ctx := context.Background()
	if req, _ := s.SetupRequired(ctx); !req {
		t.Fatal("fresh instance must require setup")
	}
	if _, err := s.Setup(ctx, meta("10.0.0.1"), "guessed-token", "a@example.com", "A", pw); !errors.Is(err, identity.ErrBadSetupToken) {
		t.Fatalf("bad token: %v", err)
	}
	tokens := make([]string, 10)
	for i := range tokens {
		tokens[i], _ = s.CreateSetupToken(ctx)
	}
	var wins atomic.Int32
	var wg sync.WaitGroup
	for i, tok := range tokens {
		wg.Go(func() {
			_, err := s.Setup(ctx, meta("10.0.0.1"), tok, "admin"+string(rune('a'+i))+"@example.com", "Admin", pw)
			if err == nil {
				wins.Add(1)
			} else if !errors.Is(err, identity.ErrSetupDone) && !errors.Is(err, identity.ErrBadSetupToken) {
				t.Errorf("unexpected: %v", err)
			}
		})
	}
	wg.Wait()
	var admins int
	_ = d.Owner.QueryRow(ctx, `SELECT count(*) FROM users WHERE is_instance_admin`).Scan(&admins)
	if wins.Load() != 1 || admins != 1 {
		t.Fatalf("wins=%d admins=%d", wins.Load(), admins)
	}
	var starter, events, audits int
	if err := d.Owner.QueryRow(ctx, `
		SELECT
		  (SELECT count(*) FROM workspaces o
		   JOIN workspace_memberships m ON m.workspace_id = o.id AND m.role = 'owner'
		   JOIN users u ON u.id = m.user_id AND u.is_instance_admin
		   JOIN projects p ON p.workspace_id = o.id AND p.visibility = 'private'
		   JOIN project_grants g ON g.workspace_id = o.id AND g.project_id = p.id AND g.user_id = u.id AND g.role = 'manager'
		   JOIN project_counters c ON c.workspace_id = o.id AND c.project_id = p.id AND c.next_number = 1
		   WHERE NOT EXISTS (SELECT FROM information_schema.tables WHERE table_name = 'teams')),
		  (SELECT count(*) FROM outbox_events),
		  (SELECT count(*) FROM audit_events WHERE workspace_id IS NOT NULL)
	`).Scan(&starter, &events, &audits); err != nil || starter != 1 || events != 2 || audits != 2 {
		t.Fatalf("starter=%d events=%d audits=%d err=%v", starter, events, audits, err)
	}
	if _, err := s.CreateSetupToken(ctx); !errors.Is(err, identity.ErrSetupDone) {
		t.Fatal("no setup tokens after setup")
	}
	var left int
	_ = d.Owner.QueryRow(ctx, `SELECT count(*) FROM setup_tokens`).Scan(&left)
	if left != 0 {
		t.Fatalf("%d unused setup tokens left", left)
	}
}

func TestSetupRollsBackWorkspaceAndIdentityTogether(t *testing.T) {
	t.Parallel()
	d := dbtest.New(t)
	s := identity.New(d.App)
	ctx := context.Background()
	token, err := s.CreateSetupToken(ctx)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := d.Owner.Exec(ctx, `ALTER TABLE outbox_events ADD CONSTRAINT reject_project_test CHECK (type <> 'project.created')`); err != nil {
		t.Fatal(err)
	}
	if _, err := s.Setup(ctx, meta("10.0.0.1"), token, "admin@example.com", "Admin", pw); err == nil {
		t.Fatal("expected project event failure")
	}
	var users, workspaces, outbox, audits int
	if err := d.Owner.QueryRow(ctx, `SELECT (SELECT count(*) FROM users), (SELECT count(*) FROM workspaces),
		(SELECT count(*) FROM outbox_events), (SELECT count(*) FROM audit_events WHERE workspace_id IS NOT NULL)`).Scan(&users, &workspaces, &outbox, &audits); err != nil {
		t.Fatal(err)
	}
	if users != 0 || workspaces != 0 || outbox != 0 || audits != 0 {
		t.Fatalf("partial setup: users=%d workspaces=%d outbox=%d audits=%d", users, workspaces, outbox, audits)
	}
	if _, err := d.Owner.Exec(ctx, `ALTER TABLE outbox_events DROP CONSTRAINT reject_project_test`); err != nil {
		t.Fatal(err)
	}
	if _, err := s.Setup(ctx, meta("10.0.0.1"), token, "admin@example.com", "Admin", pw); err != nil {
		t.Fatalf("setup token must remain usable after the transaction rolls back: %v", err)
	}
}

func TestLoginSessionLifecycle(t *testing.T) {
	t.Parallel()
	d := dbtest.New(t)
	s := identity.New(d.App)
	ctx := context.Background()
	admin := setupAdmin(t, s)

	// Wrong password and unknown account: same error.
	_, e1 := s.Login(ctx, meta("10.0.0.2"), "admin@example.com", "wrong password here")
	_, e2 := s.Login(ctx, meta("10.0.0.3"), "nobody@example.com", pw)
	if !errors.Is(e1, identity.ErrInvalidLogin) || !errors.Is(e2, identity.ErrInvalidLogin) {
		t.Fatalf("e1=%v e2=%v", e1, e2)
	}
	// Email normalization: case-insensitive lookup.
	res, err := s.Login(ctx, meta("10.0.0.4"), "  ADMIN@example.COM ", pw)
	if err != nil || res.MFARequired {
		t.Fatalf("login: %v", err)
	}
	p, err := s.Authenticate(ctx, res.Secret)
	if err != nil || p.UserID != admin.User.ID {
		t.Fatalf("authenticate: %v", err)
	}
	if _, err := s.Authenticate(ctx, res.Secret+"x"); !errors.Is(err, identity.ErrUnauthenticated) {
		t.Fatal("tampered secret accepted")
	}
	sessions, _ := s.Sessions(ctx, p.UserID)
	if len(sessions) != 2 { // setup session + login session
		t.Fatalf("sessions=%d", len(sessions))
	}
	if err := s.Logout(ctx, meta("10.0.0.4"), p); err != nil {
		t.Fatal(err)
	}
	if _, err := s.Authenticate(ctx, res.Secret); !errors.Is(err, identity.ErrUnauthenticated) {
		t.Fatal("logged-out session still valid")
	}

	// Expired idle window.
	res2, _ := s.Login(ctx, meta("10.0.0.5"), "admin@example.com", pw)
	_, _ = d.Owner.Exec(ctx, `UPDATE sessions SET idle_expires_at = now() - interval '1 second' WHERE revoked_at IS NULL`)
	if _, err := s.Authenticate(ctx, res2.Secret); !errors.Is(err, identity.ErrUnauthenticated) {
		t.Fatal("idle-expired session accepted")
	}

	// Disabled account: login refused and existing sessions stop working.
	res3, _ := s.Login(ctx, meta("10.0.0.6"), "admin@example.com", pw)
	_, _ = d.Owner.Exec(ctx, `UPDATE users SET status = 'disabled'`)
	if _, err := s.Authenticate(ctx, res3.Secret); !errors.Is(err, identity.ErrUnauthenticated) {
		t.Fatal("disabled user's session accepted")
	}
	if _, err := s.Login(ctx, meta("10.0.0.7"), "admin@example.com", pw); !errors.Is(err, identity.ErrInvalidLogin) {
		t.Fatal("disabled user logged in")
	}

	// Audit trail exists and never contains secrets or passwords.
	var n int
	var leaked bool
	_ = d.Owner.QueryRow(ctx, `SELECT count(*), bool_or(details::text LIKE '%'||$1||'%' OR details::text LIKE '%'||$2||'%') FROM audit_events`, res.Secret, pw).Scan(&n, &leaked)
	if n < 5 || leaked {
		t.Fatalf("audit rows=%d leaked=%v", n, leaked)
	}
	// App role cannot rewrite audit history.
	if _, err := d.App.Exec(ctx, `DELETE FROM audit_events`); err == nil || !strings.Contains(err.Error(), "permission denied") {
		t.Fatalf("app role could delete audit events: %v", err)
	}
}

func TestRevokeOnlyOwnSessions(t *testing.T) {
	t.Parallel()
	d := dbtest.New(t)
	s := identity.New(d.App)
	ctx := context.Background()
	admin := setupAdmin(t, s)
	_, _ = d.Owner.Exec(ctx, `INSERT INTO users (email, email_normalized, display_name, webauthn_handle) VALUES ('b@example.com','b@example.com','B', decode(repeat('ab',32),'hex'))`)
	var other string
	_ = d.Owner.QueryRow(ctx, `INSERT INTO sessions (user_id, kind, secret_hash, auth_method, idle_expires_at, absolute_expires_at)
		SELECT id, 'browser', decode(repeat('cd',32),'hex'), 'password', now()+interval '1 day', now()+interval '2 day' FROM users WHERE email='b@example.com' RETURNING id`).Scan(&other)
	p, _ := s.Authenticate(ctx, admin.Secret)
	id := mustUUID(t, other)
	if err := s.RevokeSession(ctx, meta("10.0.0.1"), p, id); !errors.Is(err, identity.ErrNotFound) {
		t.Fatalf("revoking another user's session: %v", err)
	}
}

func TestLoginRateLimitDoesNotLockOutVictim(t *testing.T) {
	t.Parallel()
	d := dbtest.New(t)
	s := identity.New(d.App)
	ctx := context.Background()
	setupAdmin(t, s)
	attacker := meta("198.51.100.7")
	var limited bool
	for range 7 {
		if _, err := s.Login(ctx, attacker, "admin@example.com", "wrong password here"); errors.Is(err, identity.ErrRateLimited) {
			limited = true
			break
		}
	}
	if !limited {
		t.Fatal("account+IP failure limit never triggered")
	}
	// Attacker is blocked even with the right password (no oracle from that address)...
	if _, err := s.Login(ctx, attacker, "admin@example.com", pw); !errors.Is(err, identity.ErrRateLimited) {
		t.Fatalf("attacker IP not limited: %v", err)
	}
	// ...but the real user on another address still signs in.
	if _, err := s.Login(ctx, meta("192.0.2.10"), "admin@example.com", pw); err != nil {
		t.Fatalf("victim locked out: %v", err)
	}
}

func TestPasswordHashCost(t *testing.T) {
	// Serial (ADR 0202): measures how long a hash takes.
	start := time.Now()
	h, _ := identity.HashPassword(pw)
	cost := time.Since(start)
	ok, rehash := identity.VerifyPassword(h, pw)
	if !ok || rehash {
		t.Fatal("verify failed")
	}
	if bad, _ := identity.VerifyPassword(h, pw+"x"); bad {
		t.Fatal("wrong password verified")
	}
	t.Logf("argon2id m=19MiB t=2 p=1 hash took %v on this host", cost)
}

func mustUUID(t *testing.T, s string) uuid.UUID {
	t.Helper()
	id, err := uuid.Parse(s)
	if err != nil {
		t.Fatal(err)
	}
	return id
}
