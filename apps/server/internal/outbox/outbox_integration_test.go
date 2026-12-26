//go:build integration

package outbox_test

import (
	"context"
	"crypto/sha256"
	"encoding/base64"
	"errors"
	"fmt"
	"log/slog"
	"slices"
	"strings"
	"testing"
	"time"

	"schoty/internal/api"
	"schoty/internal/db"
	"schoty/internal/db/dbtest"
	"schoty/internal/db/sqlcdb"
	"schoty/internal/identity"
	"schoty/internal/outbox"
	"schoty/internal/tenancy"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/riverqueue/river"
	"github.com/riverqueue/river/riverdriver/riverpgxv5"
	"github.com/riverqueue/river/rivertype"
)

const testPassword = "correct horse battery staple"
const jobKind = "schoty_outbox_dispatch"

func check(t *testing.T, err error) {
	t.Helper()
	if err != nil {
		t.Fatal(err)
	}
}

func runQueue(t *testing.T, d *dbtest.DB, register ...func(*river.Config)) {
	t.Helper()
	queue, err := outbox.NewQueue(d.App, slog.New(slog.DiscardHandler), register...)
	check(t, err)
	check(t, queue.Start(t.Context()))
	t.Cleanup(func() {
		ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
		defer cancel()
		if err := queue.Stop(ctx); err != nil {
			t.Error(err)
		}
	})
}

func waitFor(t *testing.T, detail string, condition func() bool) {
	t.Helper()
	ticker := time.NewTicker(25 * time.Millisecond)
	defer ticker.Stop()
	timeout := time.NewTimer(40 * time.Second)
	defer timeout.Stop()
	for {
		if condition() {
			return
		}
		select {
		case <-ticker.C:
		case <-timeout.C:
			t.Fatalf("timed out waiting for %s", detail)
		}
	}
}

func staged(t *testing.T, d *dbtest.DB, want int) {
	t.Helper()
	waitFor(t, "committed outbox events to stage", func() bool {
		var count int
		check(t, d.Owner.QueryRow(t.Context(), "SELECT count(*) FROM outbox_dispatches").Scan(&count))
		return count == want
	})
}

type fixture struct {
	owner     identity.Principal
	workspace uuid.UUID
	project   uuid.UUID
}

func bootstrap(t *testing.T, d *dbtest.DB, ids *identity.Service) fixture {
	t.Helper()
	token, err := ids.CreateSetupToken(t.Context())
	check(t, err)
	res, err := ids.Setup(t.Context(), identity.Meta{}, token, "owner@example.test", "Owner", testPassword)
	check(t, err)
	principal, err := ids.Authenticate(t.Context(), res.Secret)
	check(t, err)
	var workspace, project uuid.UUID
	check(t, d.Owner.QueryRow(t.Context(), `SELECT p.workspace_id, p.id FROM projects p WHERE p.slug = 'starter'`).Scan(&workspace, &project))
	return fixture{owner: principal, workspace: workspace, project: project}
}

func recipient(p identity.Principal) outbox.Recipient {
	return outbox.Recipient{UserID: p.UserID, SessionID: p.SessionID, AccessExpiresAt: p.AccessExpiresAt}
}

func TestOutboxProductionWriteRollsBackWithRiverJob(t *testing.T) {
	t.Parallel()
	d := dbtest.New(t)
	ids := identity.New(d.App)
	ctx := t.Context()
	token, err := ids.CreateSetupToken(ctx)
	check(t, err)
	check(t, exec(ctx, d, `ALTER TABLE river_job ADD CONSTRAINT reject_dispatch_test CHECK (kind <> 'schoty_outbox_dispatch')`))
	_, err = ids.Setup(ctx, identity.Meta{}, token, "owner@example.test", "Owner", testPassword)
	if err == nil {
		t.Fatal("setup succeeded when its dispatch enqueue failed")
	}
	var users, workspaces, scopedAudit, events, jobs, deliveries int
	check(t, d.Owner.QueryRow(ctx, `SELECT
		(SELECT count(*) FROM users), (SELECT count(*) FROM workspaces),
		(SELECT count(*) FROM audit_events WHERE workspace_id IS NOT NULL),
		(SELECT count(*) FROM outbox_events), (SELECT count(*) FROM river_job),
		(SELECT count(*) FROM outbox_dispatches)`).Scan(&users, &workspaces, &scopedAudit, &events, &jobs, &deliveries))
	if users+workspaces+scopedAudit+events+jobs+deliveries != 0 {
		t.Fatalf("partial commit: users=%d workspaces=%d scoped audit=%d events=%d jobs=%d dispatches=%d", users, workspaces, scopedAudit, events, jobs, deliveries)
	}
	check(t, exec(ctx, d, `ALTER TABLE river_job DROP CONSTRAINT reject_dispatch_test`))
	_, err = ids.Setup(ctx, identity.Meta{}, token, "owner@example.test", "Owner", testPassword)
	check(t, err)
	check(t, d.Owner.QueryRow(ctx, "SELECT count(*) FROM river_job WHERE kind=$1", jobKind).Scan(&jobs))
	if jobs != 2 {
		t.Fatalf("guarded setup queued %d jobs, want two", jobs)
	}
	runQueue(t, d)
	staged(t, d, 2)
}

func exec(ctx context.Context, d *dbtest.DB, sql string, args ...any) error {
	_, err := d.Owner.Exec(ctx, sql, args...)
	return err
}

type jobCoordinates struct {
	WorkspaceID uuid.UUID `json:"workspace_id"`
	Seq         int64     `json:"seq"`
}

func (jobCoordinates) Kind() string { return jobKind }

func appendProjectEvent(t *testing.T, d *dbtest.DB, workspace, project uuid.UUID, version int64) (int64, uuid.UUID) {
	t.Helper()
	ctx := t.Context()
	writer := outbox.NewWriter()
	check(t, db.InWorkspaceTx(ctx, d.App, workspace, func(tx pgx.Tx) error {
		return writer.Append(ctx, tx, sqlcdb.AppendTenantEventParams{WorkspaceID: workspace, Type: "project.updated",
			ResourceType: "project", ResourceID: project, Version: &version})
	}))
	var seq int64
	var id uuid.UUID
	check(t, d.Owner.QueryRow(ctx, `SELECT seq, event_id FROM outbox_events WHERE workspace_id=$1 AND resource_id=$2
		AND type='project.updated' AND version=$3`, workspace, project, version).Scan(&seq, &id))
	return seq, id
}

func TestOutboxRiverRetryDeduplicatesAndDoesNotSkipLateEvent(t *testing.T) {
	t.Parallel()
	d := dbtest.New(t)
	ctx := t.Context()
	ws := bootstrap(t, d, identity.New(d.App))
	earlySeq, earlyID := appendProjectEvent(t, d, ws.workspace, ws.project, 2)
	_, laterID := appendProjectEvent(t, d, ws.workspace, ws.project, 3)
	// PostgreSQL fails just one dispatch. The River job must transition to retryable
	// and recover automatically once the staging write can succeed.
	check(t, exec(ctx, d, fmt.Sprintf("ALTER TABLE outbox_dispatches ADD CONSTRAINT block_early_test CHECK (event_seq <> %d)", earlySeq)))
	// Test-only retry delay (ADR 0202): River's default waits 1 s, then 16 s. It must stay above
	// River's 5 s scheduler interval, below which a failed job is made available at once instead
	// of retryable, the state this test waits for.
	runQueue(t, d, func(c *river.Config) { c.RetryPolicy = fixedRetry(5500 * time.Millisecond) })
	var attempt int
	waitFor(t, "failed River attempt and a later committed event", func() bool {
		var state string
		var otherDispatches int
		check(t, d.Owner.QueryRow(ctx, `SELECT state::text, attempt,
			(SELECT count(*) FROM outbox_dispatches)
			FROM river_job WHERE kind=$1 AND (args->>'seq')::bigint=$2`, jobKind, earlySeq).Scan(&state, &attempt, &otherDispatches))
		return attempt >= 1 && state == "retryable" && otherDispatches == 3
	})
	pos, events, err := collect(t, d, ws.workspace, recipient(ws.owner), 0)
	check(t, err)
	if !containsID(events, laterID) || containsID(events, earlyID) {
		t.Fatal("later job must be visible while earlier job awaits retry")
	}
	check(t, exec(ctx, d, "ALTER TABLE outbox_dispatches DROP CONSTRAINT block_early_test"))
	waitFor(t, "River to retry and complete the failed job", func() bool {
		var state string
		check(t, d.Owner.QueryRow(ctx, `SELECT state::text, attempt FROM river_job WHERE kind=$1 AND (args->>'seq')::bigint=$2`,
			jobKind, earlySeq).Scan(&state, &attempt))
		return state == "completed" && attempt > 1
	})

	// Simulate a repeat queue delivery beyond the queue's insert-time uniqueness.
	producer, err := river.NewClient(riverpgxv5.New(d.App), &river.Config{})
	check(t, err)
	repeat, err := producer.Insert(ctx, jobCoordinates{WorkspaceID: ws.workspace, Seq: earlySeq}, &river.InsertOpts{Queue: "outbox"})
	check(t, err)
	var foreign uuid.UUID
	check(t, d.Owner.QueryRow(ctx, "INSERT INTO workspaces (slug,name) VALUES ('foreign-workspace','Foreign') RETURNING id").Scan(&foreign))
	wrongWorkspace, err := producer.Insert(ctx, jobCoordinates{WorkspaceID: foreign, Seq: earlySeq}, &river.InsertOpts{Queue: "outbox"})
	check(t, err)
	waitFor(t, "repeat and mismatched-tenant jobs to complete", func() bool {
		var complete int
		check(t, d.Owner.QueryRow(ctx, "SELECT count(*) FROM river_job WHERE id IN ($1,$2) AND state='completed'", repeat.Job.ID, wrongWorkspace.Job.ID).Scan(&complete))
		return complete == 2
	})
	_, late, err := collect(t, d, ws.workspace, recipient(ws.owner), pos)
	check(t, err)
	if len(late) != 1 || late[0].ID != earlyID {
		t.Fatal("resuming after the later job must return the late retry exactly once")
	}
	var count, foreignCount, unscoped int
	check(t, d.Owner.QueryRow(ctx, `SELECT count(*), count(*) FILTER (WHERE workspace_id=$2)
		FROM outbox_dispatches WHERE event_seq=$1`, earlySeq, foreign).Scan(&count, &foreignCount))
	check(t, d.App.QueryRow(ctx, "SELECT count(*) FROM outbox_dispatches").Scan(&unscoped))
	if count != 1 || foreignCount != 0 || unscoped != 0 {
		t.Fatalf("dispatch scope or deduplication failed: count=%d foreign=%d unscoped=%d", count, foreignCount, unscoped)
	}
}

// fixedRetry retries every failed job after the same delay.
type fixedRetry time.Duration

func (f fixedRetry) NextRetry(*rivertype.JobRow) time.Time { return time.Now().Add(time.Duration(f)) }

func collect(t *testing.T, d *dbtest.DB, workspace uuid.UUID, target outbox.Recipient, after int64) (int64, []outbox.Event, error) {
	t.Helper()
	var events []outbox.Event
	position, err := outbox.NewDelivery(d.App).Deliver(t.Context(), workspace, target, after, func(_ context.Context, event outbox.Event) error {
		events = append(events, event)
		return nil
	})
	return position, events, err
}

func containsID(events []outbox.Event, id uuid.UUID) bool {
	return slices.ContainsFunc(events, func(event outbox.Event) bool { return event.ID == id })
}

func TestOutboxDeliveryRechecksGrantMembershipAndSession(t *testing.T) {
	t.Parallel()
	d := dbtest.New(t)
	ctx := t.Context()
	ids := identity.New(d.App)
	ws := bootstrap(t, d, ids)
	service := tenancy.New(d.App)
	meta := tenancy.AuditMeta{}
	_, token, err := ids.CreateWorkspaceInvite(ctx, identity.Meta{}, ws.owner, ws.workspace, "viewer@example.test", "member")
	check(t, err)
	name, pw := "Viewer", testPassword
	session, _, err := ids.RedeemWorkspaceInvite(ctx, identity.Meta{}, nil, ws.workspace, token, &name, &pw)
	check(t, err)
	viewer, err := ids.Authenticate(ctx, session.Secret)
	check(t, err)
	subscription := recipient(viewer)

	tag := `"1"`
	grant, version, err := service.CreateProjectGrant(ctx, ws.owner.UserID, sqlcdb.InsertProjectGrantParams{
		WorkspaceID: ws.workspace, ProjectID: ws.project, UserID: viewer.UserID, Role: "viewer",
	}, meta, &tag)
	check(t, err)
	_, update := appendProjectEvent(t, d, ws.workspace, ws.project, version+1)
	// A deleted agent run is announced on its project (ADR 0203).
	check(t, db.InWorkspaceTx(ctx, d.App, ws.workspace, func(tx pgx.Tx) error {
		return outbox.NewWriter().Append(ctx, tx, sqlcdb.AppendTenantEventParams{WorkspaceID: ws.workspace, Type: "project.agent_runs_changed", ResourceType: "project", ResourceID: ws.project})
	}))
	// A valid workspace member cannot use a session borrowed from a different user.
	_, events, err := collect(t, d, ws.workspace, outbox.Recipient{UserID: viewer.UserID, SessionID: ws.owner.SessionID}, 0)
	if !errors.Is(err, outbox.ErrDeliveryDenied) || len(events) != 0 {
		t.Fatalf("mismatched session delivery: %v", err)
	}
	runQueue(t, d)
	staged(t, d, 8) // setup (2), invite/create + redeem and membership (3), grant, update and deleted run (3)

	_, events, err = collect(t, d, ws.workspace, subscription, 0)
	check(t, err)
	if !containsID(events, update) {
		t.Fatal("authorized viewer did not receive project update")
	}
	if !slices.ContainsFunc(events, func(event outbox.Event) bool { return event.Type == "project.agent_runs_changed" }) {
		t.Fatal("authorized viewer did not hear that a run was deleted")
	}
	for _, event := range events {
		if event.Type == "project.grant_created" || strings.HasPrefix(event.Type, "workspace.invite_") || strings.HasPrefix(event.Type, "workspace.member_") {
			t.Fatalf("viewer received restricted metadata: %s", event.Type)
		}
	}

	failure := errors.New("test transport refused handoff")
	position, err := outbox.NewDelivery(d.App).Deliver(ctx, ws.workspace, subscription, 0, func(_ context.Context, event outbox.Event) error {
		if event.ID == update {
			return failure
		}
		return nil
	})
	if !errors.Is(err, failure) {
		t.Fatalf("expected transport failure, got %v", err)
	}
	_, events, err = collect(t, d, ws.workspace, subscription, position)
	check(t, err)
	if !containsID(events, update) {
		t.Fatal("failed handoff advanced beyond the undelivered event")
	}

	tag = fmt.Sprintf("%q", fmt.Sprint(version))
	_, err = service.RevokeProjectGrant(ctx, ws.owner.UserID, ws.workspace, ws.project, grant.ID, meta, &tag)
	check(t, err)
	// The project update was staged while permission existed. Replaying it on
	// the original session must still consult the current project policy.
	_, events, err = collect(t, d, ws.workspace, subscription, 0)
	check(t, err)
	for _, event := range events {
		if event.ResourceType == "project" {
			t.Fatal("revoked viewer received project metadata")
		}
	}
	workspace, err := service.GetWorkspace(ctx, ws.owner.UserID, ws.workspace)
	check(t, err)
	tag = fmt.Sprintf("%q", fmt.Sprint(workspace.Version))
	_, err = service.RemoveWorkspaceMember(ctx, ws.owner.UserID, ws.workspace, viewer.UserID, meta, &tag)
	check(t, err)
	_, events, err = collect(t, d, ws.workspace, subscription, 0)
	if !errors.Is(err, outbox.ErrDeliveryDenied) || len(events) != 0 {
		t.Fatalf("revoked membership delivery: %v", err)
	}
	check(t, ids.Logout(ctx, identity.Meta{}, ws.owner))
	_, events, err = collect(t, d, ws.workspace, recipient(ws.owner), 0)
	if !errors.Is(err, outbox.ErrDeliveryDenied) || len(events) != 0 {
		t.Fatalf("revoked session delivery: %v", err)
	}
}

func TestOutboxDeliveryChecksNativeCredentialDeadline(t *testing.T) {
	t.Parallel()
	d := dbtest.New(t)
	ctx := t.Context()
	ids := identity.New(d.App)
	ws := bootstrap(t, d, ids)
	runQueue(t, d)
	staged(t, d, 2)

	const clientID, redirect = "schoty-ios", "schoty://auth/callback"
	verifier, _ := identity.NewSecret()
	hash := sha256.Sum256([]byte(verifier))
	code, err := ids.IssueAuthCode(ctx, identity.Meta{}, ws.owner, clientID, redirect, base64.RawURLEncoding.EncodeToString(hash[:]), "S256")
	check(t, err)
	tokens, err := ids.ExchangeCode(ctx, identity.Meta{}, code, verifier, clientID, redirect, "Test device")
	check(t, err)
	bearer, err := ids.AuthenticateBearer(ctx, tokens.AccessToken)
	check(t, err)
	target := recipient(bearer)
	if target.AccessExpiresAt == nil {
		t.Fatal("native principal lacks a verified access token deadline")
	}
	_, events, err := collect(t, d, ws.workspace, target, 0)
	check(t, err)
	if len(events) != 2 {
		t.Fatalf("authenticated native delivery returned %d events", len(events))
	}
	target.AccessExpiresAt = nil
	_, events, err = collect(t, d, ws.workspace, target, 0)
	if !errors.Is(err, outbox.ErrDeliveryDenied) || len(events) != 0 {
		t.Fatalf("native delivery without a credential deadline: %v", err)
	}
	elapsed := time.Now().Add(-time.Minute)
	target.AccessExpiresAt = &elapsed
	_, events, err = collect(t, d, ws.workspace, target, 0)
	if !errors.Is(err, outbox.ErrDeliveryDenied) || len(events) != 0 {
		t.Fatalf("delivery after native credential expiry: %v", err)
	}
}

func TestIssueOutboxDeliveryRechecksMoveTrashAndGrant(t *testing.T) {
	t.Parallel()
	d := dbtest.New(t)
	ctx := t.Context()
	ids := identity.New(d.App)
	ws := bootstrap(t, d, ids)
	service := tenancy.New(d.App)
	owner, workspace := ws.owner.UserID, ws.workspace
	meta := tenancy.AuditMeta{}
	createViewer := func(email string) identity.Principal {
		t.Helper()
		_, token, err := ids.CreateWorkspaceInvite(ctx, identity.Meta{}, ws.owner, workspace, email, "member")
		check(t, err)
		name, pw := "Viewer", testPassword
		session, _, err := ids.RedeemWorkspaceInvite(ctx, identity.Meta{}, nil, workspace, token, &name, &pw)
		check(t, err)
		principal, err := ids.Authenticate(ctx, session.Secret)
		check(t, err)
		return principal
	}
	originViewer := createViewer("source@example.test")
	targetViewer := createViewer("target@example.test")
	target, err := service.CreateProject(ctx, owner, workspace, meta, tenancy.ProjectCreate{Name: "Destination", Slug: "destination", Key: "DEST"})
	check(t, err)
	first := `"1"`
	_, _, err = service.CreateProjectGrant(ctx, owner, sqlcdb.InsertProjectGrantParams{WorkspaceID: workspace, ProjectID: ws.project, UserID: originViewer.UserID, Role: "viewer"}, meta, &first)
	check(t, err)
	grant, _, err := service.CreateProjectGrant(ctx, owner, sqlcdb.InsertProjectGrantParams{WorkspaceID: workspace, ProjectID: target.ID, UserID: targetViewer.UserID, Role: "viewer"}, meta, &first)
	check(t, err)

	title := "Issue with live delivery"
	row, err := service.CreateIssue(ctx, owner, workspace, meta, "create", tenancy.IssueCreate{
		ProjectID: ws.project, Changes: tenancy.IssueChanges{Title: &title},
	})
	check(t, err)
	runQueue(t, d)

	assertIssueEvents := func(principal identity.Principal, want ...string) {
		t.Helper()
		_, events, err := collect(t, d, workspace, recipient(principal), 0)
		check(t, err)
		var actual []string
		for _, event := range events {
			if event.ResourceType == "issue" {
				if event.ResourceID != row.ID || event.Version == nil {
					t.Fatalf("unexpected issue event: %v", event)
				}
				actual = append(actual, event.Type)
			}
		}
		slices.Sort(actual)
		slices.Sort(want)
		if !slices.Equal(actual, want) {
			t.Fatalf("delivered issue event types %v, want %v", actual, want)
		}
	}
	waitForIssueEvents := func(want int) {
		t.Helper()
		waitFor(t, "committed issue events to stage", func() bool {
			var count int
			check(t, d.Owner.QueryRow(ctx, `SELECT count(*) FROM outbox_dispatches d JOIN outbox_events e
				ON (e.workspace_id,e.seq) = (d.workspace_id,d.event_seq) WHERE e.resource_id = $1`, row.ID).Scan(&count))
			return count == want
		})
	}

	waitForIssueEvents(1)
	assertIssueEvents(originViewer, "issue.created")
	assertIssueEvents(targetViewer)
	_, err = service.MoveIssue(ctx, owner, workspace, row.ID, meta, &first, "move", tenancy.IssueMove{ProjectID: target.ID})
	check(t, err)
	waitForIssueEvents(2)
	assertIssueEvents(originViewer)
	// The creation happened in a project the target viewer cannot read (ADR 0033).
	assertIssueEvents(targetViewer, "issue.moved")

	second := `"2"`
	_, err = service.SetIssueTrashed(ctx, owner, workspace, row.ID, meta, &second, "trash", true, false)
	check(t, err)
	waitForIssueEvents(3)
	assertIssueEvents(targetViewer)
	assertIssueEvents(ws.owner, "issue.created", "issue.moved", "issue.trashed")

	third := `"3"`
	_, err = service.SetIssueTrashed(ctx, owner, workspace, row.ID, meta, &third, "restore", false, false)
	check(t, err)
	waitForIssueEvents(4)
	assertIssueEvents(targetViewer, "issue.moved", "issue.restored")
	_, err = service.RevokeProjectGrant(ctx, owner, workspace, target.ID, grant.ID, meta, &second)
	check(t, err)
	assertIssueEvents(targetViewer)
}

func TestRelationOutboxRedactsBothEndpointsAfterMoveAndRevocation(t *testing.T) {
	t.Parallel()
	d := dbtest.New(t)
	ctx := t.Context()
	ids := identity.New(d.App)
	ws := bootstrap(t, d, ids)
	owner, workspace := ws.owner.UserID, ws.workspace
	service := tenancy.New(d.App)
	meta := tenancy.AuditMeta{}
	_, token, err := ids.CreateWorkspaceInvite(ctx, identity.Meta{}, ws.owner, workspace, "viewer@example.test", "member")
	check(t, err)
	name, password := "Viewer", testPassword
	session, _, err := ids.RedeemWorkspaceInvite(ctx, identity.Meta{}, nil, workspace, token, &name, &password)
	check(t, err)
	viewer, err := ids.Authenticate(ctx, session.Secret)
	check(t, err)
	destination, err := service.CreateProject(ctx, owner, workspace, meta, tenancy.ProjectCreate{
		Slug: "destination", Key: "DEST", Name: "Destination",
	})
	check(t, err)
	first, second := `"1"`, `"2"`
	_, _, err = service.CreateProjectGrant(ctx, owner, sqlcdb.InsertProjectGrantParams{
		WorkspaceID: workspace, ProjectID: ws.project, UserID: viewer.UserID, Role: "viewer",
	}, meta, &first)
	check(t, err)
	create := func(title string) tenancy.Issue {
		t.Helper()
		issue, err := service.CreateIssue(ctx, owner, workspace, meta, title, tenancy.IssueCreate{
			ProjectID: ws.project, Changes: tenancy.IssueChanges{Title: &title},
		})
		check(t, err)
		return issue
	}
	from, to := create("From"), create("To")
	relation, _, err := service.CreateIssueRelation(ctx, owner, workspace, from.ID, meta, &first, "link",
		api.IssueRelationCreate{Kind: "blocks", IssueId: to.ID})
	check(t, err)
	runQueue(t, d)
	waitForRelationEvents := func(want int) {
		t.Helper()
		waitFor(t, "relation events to stage", func() bool {
			var count int
			check(t, d.Owner.QueryRow(ctx, `SELECT count(*) FROM outbox_dispatches d JOIN outbox_events e
				ON (e.workspace_id,e.seq) = (d.workspace_id,d.event_seq) WHERE e.resource_id=$1`, relation.Id).Scan(&count))
			return count == want
		})
	}
	assertRelationEvents := func(principal identity.Principal, want ...string) {
		t.Helper()
		_, events, err := collect(t, d, workspace, recipient(principal), 0)
		check(t, err)
		var types []string
		for _, event := range events {
			if event.ResourceType == "issue_relation" {
				if event.ResourceID != relation.Id {
					t.Fatalf("unexpected relation event: %v", event)
				}
				types = append(types, event.Type)
			}
		}
		if !slices.Equal(types, want) {
			t.Fatalf("delivered relation event types %v, want %v", types, want)
		}
	}
	waitForRelationEvents(1)
	assertRelationEvents(viewer, "issue_relation.created")
	_, err = service.MoveIssue(ctx, owner, workspace, to.ID, meta, &first, "move", tenancy.IssueMove{ProjectID: destination.ID})
	check(t, err)
	assertRelationEvents(viewer)
	assertRelationEvents(ws.owner, "issue_relation.created")
	grant, _, err := service.CreateProjectGrant(ctx, owner, sqlcdb.InsertProjectGrantParams{
		WorkspaceID: workspace, ProjectID: destination.ID, UserID: viewer.UserID, Role: "viewer",
	}, meta, &first)
	check(t, err)
	assertRelationEvents(viewer, "issue_relation.created")
	_, err = service.DeleteIssueRelation(ctx, owner, workspace, from.ID, relation.Id, meta, &second, "unlink")
	check(t, err)
	waitForRelationEvents(2)
	assertRelationEvents(viewer, "issue_relation.removed")
	_, err = service.RevokeProjectGrant(ctx, owner, workspace, destination.ID, grant.ID, meta, &second)
	check(t, err)
	assertRelationEvents(viewer)
}

// V4-8 L8: workspace.agent_profiles_changed reaches only members who may list agent
// profiles, never guests.
func TestAgentProfilesEventSkipsGuests(t *testing.T) {
	t.Parallel()
	d := dbtest.New(t)
	ctx := t.Context()
	ids := identity.New(d.App)
	ws := bootstrap(t, d, ids)
	join := func(email, role string) outbox.Recipient {
		_, token, err := ids.CreateWorkspaceInvite(ctx, identity.Meta{}, ws.owner, ws.workspace, email, role)
		check(t, err)
		name, pw := role, testPassword
		session, _, err := ids.RedeemWorkspaceInvite(ctx, identity.Meta{}, nil, ws.workspace, token, &name, &pw)
		check(t, err)
		p, err := ids.Authenticate(ctx, session.Secret)
		check(t, err)
		return recipient(p)
	}
	guest, member := join("guest@example.test", "guest"), join("member@example.test", "member")
	writer := outbox.NewWriter()
	check(t, db.InWorkspaceTx(ctx, d.App, ws.workspace, func(tx pgx.Tx) error {
		return writer.Append(ctx, tx, sqlcdb.AppendTenantEventParams{WorkspaceID: ws.workspace, Type: "workspace.agent_profiles_changed",
			ResourceType: "workspace", ResourceID: ws.workspace})
	}))
	var id uuid.UUID
	check(t, d.Owner.QueryRow(ctx, `SELECT event_id FROM outbox_events WHERE workspace_id = $1 AND type = 'workspace.agent_profiles_changed'`, ws.workspace).Scan(&id))
	runQueue(t, d)
	waitFor(t, "the event to stage", func() bool {
		var n int
		check(t, d.Owner.QueryRow(ctx, `SELECT count(*) FROM outbox_dispatches d JOIN outbox_events e ON (e.workspace_id, e.seq) = (d.workspace_id, d.event_seq) WHERE e.event_id = $1`, id).Scan(&n))
		return n > 0
	})
	_, events, err := collect(t, d, ws.workspace, member, 0)
	check(t, err)
	if !containsID(events, id) {
		t.Fatal("a member did not receive the agent profiles event")
	}
	_, events, err = collect(t, d, ws.workspace, guest, 0)
	check(t, err)
	if containsID(events, id) {
		t.Fatal("a guest received the agent profiles event")
	}
}

func TestDashboardEventFollowsScope(t *testing.T) {
	t.Parallel()
	d := dbtest.New(t)
	ctx := t.Context()
	ids := identity.New(d.App)
	ws := bootstrap(t, d, ids)
	join := func(email string) outbox.Recipient {
		_, token, err := ids.CreateWorkspaceInvite(ctx, identity.Meta{}, ws.owner, ws.workspace, email, "member")
		check(t, err)
		name, pw := "member", testPassword
		session, _, err := ids.RedeemWorkspaceInvite(ctx, identity.Meta{}, nil, ws.workspace, token, &name, &pw)
		check(t, err)
		p, err := ids.Authenticate(ctx, session.Secret)
		check(t, err)
		return recipient(p)
	}
	member, reader := join("member@example.test"), join("reader@example.test")
	exec := func(sql string, args ...any) {
		t.Helper()
		_, err := d.Owner.Exec(ctx, sql, args...)
		check(t, err)
	}
	// The project is private; only the reader has a grant.
	exec(`UPDATE projects SET visibility = 'private' WHERE id = $1`, ws.project)
	exec(`INSERT INTO project_grants (workspace_id, project_id, user_id, role) VALUES ($1, $2, $3, 'viewer')`, ws.workspace, ws.project, reader.UserID)
	writer := outbox.NewWriter()
	events := map[string]uuid.UUID{}
	emit := func(key, scope, kind string, project *uuid.UUID, deleted bool) {
		var dashboard, event uuid.UUID
		check(t, d.Owner.QueryRow(ctx, `INSERT INTO dashboards (workspace_id, owner_id, scope, project_id, name, deleted_at)
			VALUES ($1, $2, $3, $4, 'D', CASE WHEN $5 THEN now() END) RETURNING id`, ws.workspace, ws.owner.UserID, scope, project, deleted).Scan(&dashboard))
		check(t, db.InWorkspaceTx(ctx, d.App, ws.workspace, func(tx pgx.Tx) error {
			return writer.Append(ctx, tx, sqlcdb.AppendTenantEventParams{WorkspaceID: ws.workspace, Type: kind, ResourceType: "dashboard", ResourceID: dashboard})
		}))
		check(t, d.Owner.QueryRow(ctx, `SELECT event_id FROM outbox_events WHERE workspace_id = $1 AND resource_id = $2`, ws.workspace, dashboard).Scan(&event))
		events[key] = event
	}
	emit("personal", "personal", "dashboard.created", nil, false)
	emit("workspace", "workspace", "dashboard.created", nil, false)
	emit("project", "project", "dashboard.created", &ws.project, false)
	emit("deleted", "workspace", "dashboard.deleted", nil, true)
	emit("created-then-deleted", "workspace", "dashboard.created", nil, true)
	all := make([]uuid.UUID, 0, len(events))
	for _, id := range events {
		all = append(all, id)
	}
	runQueue(t, d)
	waitFor(t, "the events to stage", func() bool {
		var n int
		check(t, d.Owner.QueryRow(ctx, `SELECT count(*) FROM outbox_dispatches d JOIN outbox_events e ON (e.workspace_id, e.seq) = (d.workspace_id, d.event_seq)
			WHERE e.event_id = ANY($1)`, all).Scan(&n))
		return n == len(all)
	})
	for name, c := range map[string]struct {
		who  outbox.Recipient
		want []string
	}{
		"member": {member, []string{"workspace", "deleted"}},
		"reader": {reader, []string{"workspace", "project", "deleted"}},
		"owner":  {recipient(ws.owner), []string{"personal", "workspace", "project", "deleted"}},
	} {
		_, got, err := collect(t, d, ws.workspace, c.who, 0)
		check(t, err)
		for key, id := range events {
			if containsID(got, id) != slices.Contains(c.want, key) {
				t.Errorf("%s: %s event delivered %v, want %v", name, key, containsID(got, id), slices.Contains(c.want, key))
			}
		}
	}
}

// Publication events reach workspace owners and admins and whoever may publish in the
// project under the current setting (V6-1).
func TestPublicationEventFollowsProjectAdministration(t *testing.T) {
	t.Parallel()
	d := dbtest.New(t)
	ctx := t.Context()
	ids := identity.New(d.App)
	ws := bootstrap(t, d, ids)
	join := func(email string) outbox.Recipient {
		_, token, err := ids.CreateWorkspaceInvite(ctx, identity.Meta{}, ws.owner, ws.workspace, email, "member")
		check(t, err)
		name, pw := "member", testPassword
		session, _, err := ids.RedeemWorkspaceInvite(ctx, identity.Meta{}, nil, ws.workspace, token, &name, &pw)
		check(t, err)
		p, err := ids.Authenticate(ctx, session.Secret)
		check(t, err)
		return recipient(p)
	}
	manager, contributor, stranger := join("manager@example.test"), join("contributor@example.test"), join("stranger@example.test")
	exec := func(sql string, args ...any) {
		t.Helper()
		_, err := d.Owner.Exec(ctx, sql, args...)
		check(t, err)
	}
	exec(`UPDATE projects SET visibility = 'private' WHERE id = $1`, ws.project)
	exec(`INSERT INTO project_grants (workspace_id, project_id, user_id, role) VALUES ($1, $2, $3, 'manager'), ($1, $2, $4, 'contributor')`,
		ws.workspace, ws.project, manager.UserID, contributor.UserID)
	writer := outbox.NewWriter()
	events := map[string]uuid.UUID{}
	emit := func(key, kind string, deleted bool) {
		var publication, event uuid.UUID
		check(t, d.Owner.QueryRow(ctx, `INSERT INTO publications (workspace_id, project_id, name, layout, fields, issue_ids, token_hash, publisher_id, deleted_at)
			VALUES ($1, $2, 'P', 'list', '{}', '{}', sha256(gen_random_uuid()::text::bytea), $3, CASE WHEN $4 THEN now() END) RETURNING id`,
			ws.workspace, ws.project, ws.owner.UserID, deleted).Scan(&publication))
		check(t, db.InWorkspaceTx(ctx, d.App, ws.workspace, func(tx pgx.Tx) error {
			return writer.Append(ctx, tx, sqlcdb.AppendTenantEventParams{WorkspaceID: ws.workspace, Type: kind, ResourceType: "publication", ResourceID: publication})
		}))
		check(t, d.Owner.QueryRow(ctx, `SELECT event_id FROM outbox_events WHERE workspace_id = $1 AND resource_id = $2`, ws.workspace, publication).Scan(&event))
		events[key] = event
	}
	emit("created", "publication.created", false)
	emit("rotated", "publication.token_rotated", false)
	emit("deleted", "publication.deleted", true)
	emit("created-then-deleted", "publication.created", true)
	all := make([]uuid.UUID, 0, len(events))
	for _, id := range events {
		all = append(all, id)
	}
	runQueue(t, d)
	waitFor(t, "the events to stage", func() bool {
		var n int
		check(t, d.Owner.QueryRow(ctx, `SELECT count(*) FROM outbox_dispatches d JOIN outbox_events e ON (e.workspace_id, e.seq) = (d.workspace_id, d.event_seq)
			WHERE e.event_id = ANY($1)`, all).Scan(&n))
		return n == len(all)
	})
	all3 := []string{"created", "rotated", "deleted"}
	expectDelivery := func(setting string, want map[string]struct {
		who  outbox.Recipient
		keys []string
	}) {
		t.Helper()
		exec(`UPDATE workspaces SET public_boards = $2 WHERE id = $1`, ws.workspace, setting)
		for name, c := range want {
			_, got, err := collect(t, d, ws.workspace, c.who, 0)
			check(t, err)
			for key, id := range events {
				if containsID(got, id) != slices.Contains(c.keys, key) {
					t.Errorf("%s (%s): %s event delivered %v, want %v", name, setting, key, containsID(got, id), slices.Contains(c.keys, key))
				}
			}
		}
	}
	type who = struct {
		who  outbox.Recipient
		keys []string
	}
	expectDelivery("managers", map[string]who{"manager": {manager, all3}, "owner": {recipient(ws.owner), all3}, "contributor": {contributor, nil}, "stranger": {stranger, nil}})
	expectDelivery("admins", map[string]who{"manager": {manager, nil}, "owner": {recipient(ws.owner), all3}, "contributor": {contributor, nil}})
	expectDelivery("off", map[string]who{"manager": {manager, nil}, "owner": {recipient(ws.owner), all3}})
}

// QA A13-2: a deleted workspace's dispatch jobs finish at once instead of being retried, and
// restoring the workspace stages the events they left unstaged, in order.
func TestDeletedWorkspaceDispatchFinishesAndRestoreStages(t *testing.T) {
	t.Parallel()
	d := dbtest.New(t)
	ctx := t.Context()
	ws := bootstrap(t, d, identity.New(d.App))
	runQueue(t, d)
	waitFor(t, "setup events to dispatch", func() bool {
		var open int
		check(t, d.Owner.QueryRow(ctx, `SELECT count(*) FROM river_job WHERE kind = $1 AND state <> 'completed'`, jobKind).Scan(&open))
		return open == 0
	})
	svc := tenancy.New(d.App)
	check(t, svc.DeleteWorkspace(ctx, ws.owner.UserID, ws.workspace, tenancy.AuditMeta{}))
	var deletedSeq int64
	check(t, d.Owner.QueryRow(ctx, `SELECT seq FROM outbox_events WHERE workspace_id = $1 AND type = 'workspace.deleted'`, ws.workspace).Scan(&deletedSeq))
	waitFor(t, "the deleted workspace's dispatch job to finish", func() bool {
		var state string
		var attempt int
		check(t, d.Owner.QueryRow(ctx, `SELECT state::text, attempt FROM river_job WHERE kind = $1 AND (args->>'seq')::bigint = $2`, jobKind, deletedSeq).Scan(&state, &attempt))
		if state == "retryable" || attempt > 1 {
			t.Fatalf("dispatch of a deleted workspace retried: %s, attempt %d", state, attempt)
		}
		return state == "completed"
	})
	stagedSeq := func(seq int64) bool {
		var n int
		check(t, d.Owner.QueryRow(ctx, `SELECT count(*) FROM outbox_dispatches WHERE workspace_id = $1 AND event_seq = $2`, ws.workspace, seq).Scan(&n))
		return n == 1
	}
	if stagedSeq(deletedSeq) {
		t.Fatal("an event of a deleted workspace was staged")
	}
	check(t, svc.RestoreWorkspace(ctx, ws.owner.UserID, ws.workspace, tenancy.AuditMeta{}))
	if !stagedSeq(deletedSeq) {
		t.Fatal("restoring the workspace did not stage its deletion event")
	}
	var restoredSeq int64
	check(t, d.Owner.QueryRow(ctx, `SELECT seq FROM outbox_events WHERE workspace_id = $1 AND type = 'workspace.restored'`, ws.workspace).Scan(&restoredSeq))
	waitFor(t, "the restore event to dispatch", func() bool { return stagedSeq(restoredSeq) })
	var ordered bool
	check(t, d.Owner.QueryRow(ctx, `SELECT (SELECT position FROM outbox_dispatches WHERE workspace_id = $1 AND event_seq = $2) <
		(SELECT position FROM outbox_dispatches WHERE workspace_id = $1 AND event_seq = $3)`, ws.workspace, deletedSeq, restoredSeq).Scan(&ordered))
	if !ordered {
		t.Fatal("restored events were staged out of order")
	}
}
