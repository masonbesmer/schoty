package tenancy

import (
	"context"
	"errors"
	"slices"
	"strconv"
	"time"

	"schoty/internal/access"
	"schoty/internal/api"
	"schoty/internal/db/sqlcdb"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
)

type channels struct{ inApp, email, push bool }

// Notification kinds and their defaults (ADR 0037, ADR 0051). Email and push start on only
// for things addressed to the person directly.
var notificationDefaults = map[string]channels{
	"assigned": {true, true, true}, "mentioned": {true, true, true}, "commented": {true, false, false}, "status_changed": {true, false, false},
	"automation": {true, false, false}, "agent": {true, false, false}, "approval": {true, true, true}, "approved": {true, false, false},
	"created": {true, false, false},
}

// preference is the user's channels for a kind, the defaults where unset.
func preference(ctx context.Context, q *tenantTx, workspace, user uuid.UUID, kind string) (channels, error) {
	c := notificationDefaults[kind]
	var push *bool
	err := q.tx.QueryRow(ctx, `SELECT in_app, email, push FROM notification_preferences WHERE workspace_id = $1 AND user_id = $2 AND kind = $3`,
		workspace, user, kind).Scan(&c.inApp, &c.email, &push)
	if errors.Is(err, pgx.ErrNoRows) {
		return c, nil
	}
	if push != nil {
		c.push = *push
	}
	return c, err
}

var NotificationKinds = []string{"assigned", "mentioned", "commented", "status_changed", "automation", "agent", "approval", "approved", "created"}

// canRead reports whether user can read the project now, by the same rules as everyone else.
func (m issueMutation) canRead(ctx context.Context, user, project uuid.UUID) (bool, error) {
	role, err := m.projectRole(ctx, user, project)
	return role != "", err
}

// projectRole is user's effective role in the project now; empty when they cannot read it.
func (m issueMutation) projectRole(ctx context.Context, user, project uuid.UUID) (access.ProjectRole, error) {
	member, err := m.q.GetWorkspaceMember(ctx, sqlcdb.GetWorkspaceMemberParams{WorkspaceID: m.workspace, UserID: user})
	if errors.Is(err, pgx.ErrNoRows) {
		return "", nil
	}
	if err != nil || !member.Active {
		return "", err
	}
	policy := access.Workspace{Active: true, Role: access.WorkspaceRole(member.Role)}
	p, err := getProject(ctx, m.q, user, m.workspace, project, policy)
	if errors.Is(err, ErrNotFound) || errors.Is(err, ErrForbidden) {
		return "", nil
	}
	if err != nil {
		return "", err
	}
	return p.Policy.EffectiveRole(), nil
}

// notify writes one notification per recipient in the current transaction. The actor,
// duplicates, people who cannot read the issue, and people who turned the kind off get
// nothing. The cause makes a retried transaction or a second hook in the same
// transaction a no-op.
func (m issueMutation) notify(ctx context.Context, kind string, issue, project uuid.UUID, comment *uuid.UUID, recipients []uuid.UUID) error {
	return m.notifyWith(ctx, kind, issue, project, comment, recipients, nil)
}

// notifyWith is notify with an optional message (automation notifications).
func (m issueMutation) notifyWith(ctx context.Context, kind string, issue, project uuid.UUID, comment *uuid.UUID, recipients []uuid.UUID, message *string) error {
	var people []uuid.UUID
	seen := map[uuid.UUID]bool{m.actor: true}
	for _, r := range recipients {
		if !seen[r] {
			seen[r] = true
			people = append(people, r)
		}
	}
	if len(people) == 0 {
		return nil
	}
	var xact int64
	if err := m.q.tx.QueryRow(ctx, `SELECT pg_current_xact_id()::text::bigint`).Scan(&xact); err != nil {
		return err
	}
	cause := issue.String() + ":" + strconv.FormatInt(xact, 10)
	// One lookup for every recipient's read access, mute rule and channels (ADR 0056).
	rows, err := m.q.ListNotificationRecipients(ctx, sqlcdb.ListNotificationRecipientsParams{WorkspaceID: m.workspace, ProjectID: project, Kind: kind, UserIds: people})
	if err != nil {
		return err
	}
	found := map[uuid.UUID]sqlcdb.ListNotificationRecipientsRow{}
	for _, row := range rows {
		found[row.UserID] = row
	}
	for _, r := range people {
		state, ok := found[r]
		// The workspace's two-factor policy withholds all content from refused people (ADR 0057).
		if !ok || !state.Active || state.TwoFactorRefused {
			continue
		}
		// The same rules as canRead, on the batched facts.
		policy := access.ProjectFromRow(sqlcdb.ListProjectAccessRow{Project: state.Project, UserGrant: state.UserGrant, GrantsOnly: state.GrantsOnly},
			access.Workspace{Active: true, Role: access.WorkspaceRole(state.Role)})
		if !policy.CanRead() || policy.EffectiveRole() == "" {
			continue
		}
		// A muted project keeps only what is addressed to the person (ADR 0056).
		if state.Muted && kind != "mentioned" && kind != "assigned" && kind != "approval" {
			continue
		}
		pref := notificationDefaults[kind]
		if state.InApp != nil {
			pref.inApp, pref.email = *state.InApp, *state.Email
		}
		if state.Push != nil {
			pref.push = *state.Push
		}
		emailState := "none"
		// Service identities (ADR 0044) have non-routable addresses: in-app only.
		if pref.email && m.q.mail && state.Person {
			emailState = "pending"
		}
		// Push needs the in-app channel: the app fetches the notification a push names.
		var devices []uuid.UUID
		if pref.push && pref.inApp {
			if devices, err = pushDevices(ctx, m.q, r); err != nil {
				return err
			}
		}
		if !pref.inApp && emailState == "none" {
			continue
		}
		var id uuid.UUID
		err = m.q.tx.QueryRow(ctx, `INSERT INTO notifications (workspace_id, recipient_id, kind, issue_id, comment_id, actor_id, cause, in_app, email_state, message)
			VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10) ON CONFLICT DO NOTHING RETURNING id`,
			m.workspace, r, kind, issue, comment, m.actor, cause, pref.inApp, emailState, message).Scan(&id)
		if errors.Is(err, pgx.ErrNoRows) {
			continue
		}
		if err != nil {
			return err
		}
		if err := enqueuePush(ctx, m.q, m.workspace, id, devices); err != nil {
			return err
		}
		if pref.inApp {
			if err := m.q.writer.Append(ctx, m.q.tx, sqlcdb.AppendTenantEventParams{WorkspaceID: m.workspace, Type: "notification.created",
				ResourceType: "notification", ResourceID: id}); err != nil {
				return err
			}
		}
	}
	return nil
}

// watchers are the people an issue's updates concern: its creator (unless they do not follow
// it, ADR 0105), assignees and watchers, and everyone whose level for the project is `all`
// (ADR 0056).
func (m issueMutation) watchers(ctx context.Context, issue sqlcdb.Issue) ([]uuid.UUID, error) {
	people, err := m.q.GetStoredIssueAssignees(ctx, sqlcdb.GetStoredIssueAssigneesParams{WorkspaceID: m.workspace, IssueID: issue.ID})
	if err != nil {
		return nil, err
	}
	followers, err := m.followers(ctx, issue.ID, issue.ProjectID, true, issue.CreatorID)
	return append(people, followers...), err
}

// followers are the issue's explicit watchers, with all the people whose level for the project
// is `all`, and the creator given unless an issue_unfollows row says they do not follow it.
// notify rechecks read access and mute for each of them.
func (m issueMutation) followers(ctx context.Context, issue, project uuid.UUID, all bool, creator *uuid.UUID) ([]uuid.UUID, error) {
	rows, err := m.q.tx.Query(ctx, `SELECT user_id FROM issue_watchers WHERE workspace_id = $1 AND issue_id = $2
		UNION SELECT user_id FROM notification_rules WHERE $4 AND workspace_id = $1 AND project_id = $3 AND level = 'all'
		UNION SELECT $5::uuid WHERE $5::uuid IS NOT NULL
		  AND NOT EXISTS (SELECT 1 FROM issue_unfollows WHERE workspace_id = $1 AND issue_id = $2 AND user_id = $5::uuid)`,
		m.workspace, issue, project, all, creator)
	if err != nil {
		return nil, err
	}
	return pgx.CollectRows(rows, pgx.RowTo[uuid.UUID])
}

type Notification struct {
	ID, IssueID, ActorID       uuid.UUID
	Kind, IssueKey, IssueTitle string
	ActorName                  string
	CommentID                  *uuid.UUID
	Message                    *string
	CreatedAt                  time.Time
	ReadAt                     *time.Time
}

type NotificationPage struct {
	Items      []Notification
	NextCursor *string
	Unread     int64  // of every kind
	KindUnread *int64 // of the filter's kind, when it has one
}

type NotificationFilter struct {
	UnreadOnly bool
	Kind       *string
}

const notificationColumns = `n.id, n.issue_id, n.actor_id, n.kind, p.key || '-' || i.number, i.title, u.display_name, n.comment_id, n.created_at, n.read_at, n.message`

// visible limits notifications to the recipient's in-app rows on issues they can read now.
const notificationVisible = `FROM notifications n
	JOIN issues i ON (i.workspace_id, i.id) = (n.workspace_id, n.issue_id) AND i.deleted_at IS NULL
	JOIN projects p ON (p.workspace_id, p.id) = (i.workspace_id, i.project_id)
	JOIN users u ON u.id = n.actor_id
	WHERE n.workspace_id = $1 AND n.recipient_id = $2 AND n.in_app AND i.project_id = ANY($3::uuid[])`

func (m issueMutation) scanNotification(row pgx.Row) (Notification, error) {
	var n Notification
	err := row.Scan(&n.ID, &n.IssueID, &n.ActorID, &n.Kind, &n.IssueKey, &n.IssueTitle, &n.ActorName, &n.CommentID, &n.CreatedAt, &n.ReadAt, &n.Message)
	n.ActorName = m.personName(n.ActorID, n.ActorName)
	return n, err
}

func (s *Service) inInbox(ctx context.Context, actor, workspace uuid.UUID, write bool, fn func(issueMutation, []uuid.UUID) error) error {
	return s.inWorkspace(ctx, actor, workspace, write, getWorkspace, func(q *tenantTx, current Workspace) error {
		projects, _, err := issueProjects(ctx, q, actor, workspace, current.policy(), nil, false)
		if err != nil {
			return err
		}
		return fn(issueMutation{q: q, workspace: workspace, actor: actor, policy: current.policy()}, projects)
	})
}

func (s *Service) ListNotifications(ctx context.Context, actor, workspace uuid.UUID, filter NotificationFilter, cursor *string, limit int32) (NotificationPage, error) {
	page := NotificationPage{Items: []Notification{}}
	var before *uuid.UUID
	if cursor != nil {
		id, err := pageStart(cursor, limit)
		if err != nil {
			return page, err
		}
		before = &id
	}
	if filter.Kind != nil && !slices.Contains(NotificationKinds, *filter.Kind) {
		return page, IssueFieldError{Field: "kind", Code: "invalid_kind"}
	}
	err := s.inInbox(ctx, actor, workspace, false, func(m issueMutation, projects []uuid.UUID) error {
		q := m.q
		rows, err := q.tx.Query(ctx, `SELECT `+notificationColumns+` `+notificationVisible+`
			AND ($4::uuid IS NULL OR n.id < $4) AND (NOT $5 OR n.read_at IS NULL) AND ($6::text IS NULL OR n.kind = $6)
			ORDER BY n.id DESC LIMIT $7`, workspace, actor, projects, before, filter.UnreadOnly, filter.Kind, limit+1)
		if err != nil {
			return err
		}
		items, err := pgx.CollectRows(rows, func(r pgx.CollectableRow) (Notification, error) { return m.scanNotification(r) })
		if err != nil {
			return err
		}
		if len(items) > int(limit) {
			items = items[:limit]
			page.NextCursor = encodeCursor(items[limit-1].ID)
		}
		if len(items) > 0 {
			page.Items = items
		}
		var kind int64
		if err := q.tx.QueryRow(ctx, `SELECT count(*), count(*) FILTER (WHERE n.kind = $4) `+notificationVisible+` AND n.read_at IS NULL`, workspace, actor, projects, filter.Kind).
			Scan(&page.Unread, &kind); err != nil {
			return err
		}
		if filter.Kind != nil {
			page.KindUnread = &kind
		}
		return nil
	})
	return page, err
}

// UnreadNotifications counts unread in-app notifications the caller can still see.
func (s *Service) UnreadNotifications(ctx context.Context, actor, workspace uuid.UUID) (int64, error) {
	var n int64
	err := s.inInbox(ctx, actor, workspace, false, func(m issueMutation, projects []uuid.UUID) error {
		q := m.q
		return q.tx.QueryRow(ctx, `SELECT count(*) `+notificationVisible+` AND n.read_at IS NULL`, workspace, actor, projects).Scan(&n)
	})
	return n, err
}

func (s *Service) MarkNotification(ctx context.Context, actor, workspace, id uuid.UUID, read bool) (Notification, error) {
	var n Notification
	err := s.inInbox(ctx, actor, workspace, true, func(m issueMutation, projects []uuid.UUID) error {
		q := m.q
		var err error
		n, err = m.scanNotification(q.tx.QueryRow(ctx, `SELECT `+notificationColumns+` `+notificationVisible+` AND n.id = $4 FOR UPDATE OF n`,
			workspace, actor, projects, id))
		if errors.Is(err, pgx.ErrNoRows) {
			return ErrNotFound
		}
		if err != nil {
			return err
		}
		if (n.ReadAt != nil) == read {
			return nil
		}
		err = q.tx.QueryRow(ctx, `UPDATE notifications SET read_at = CASE WHEN $3 THEN statement_timestamp() END
			WHERE workspace_id = $1 AND id = $2 RETURNING read_at`, workspace, id, read).Scan(&n.ReadAt)
		if err != nil {
			return err
		}
		// The recipient's other tabs and devices update their inbox and badge (QA A09-3).
		return q.writer.Append(ctx, q.tx, sqlcdb.AppendTenantEventParams{WorkspaceID: workspace, Type: "notification.read_changed",
			ResourceType: "notification", ResourceID: id})
	})
	return n, err
}

// MarkNotifications marks up to 100 of the caller's visible notifications read or unread in one step.
func (s *Service) MarkNotifications(ctx context.Context, actor, workspace uuid.UUID, ids []uuid.UUID, read bool) (int64, error) {
	var n int64
	if len(ids) == 0 {
		return n, IssueFieldError{Field: "ids", Code: "required"}
	}
	if len(ids) > 100 {
		return n, IssueFieldError{Field: "ids", Code: "too_many"}
	}
	err := s.inInbox(ctx, actor, workspace, true, func(m issueMutation, projects []uuid.UUID) error {
		q := m.q
		tag, err := q.tx.Exec(ctx, `UPDATE notifications SET read_at = CASE WHEN $5 THEN statement_timestamp() END WHERE workspace_id = $1 AND id IN (
			SELECT n.id `+notificationVisible+` AND n.id = ANY($4::uuid[]) AND (n.read_at IS NULL) = $5)`, workspace, actor, projects, ids, read)
		if n = tag.RowsAffected(); err != nil || n == 0 {
			return err
		}
		// One event about the recipient, as for the whole inbox: their other tabs and devices read it again.
		return q.writer.Append(ctx, q.tx, sqlcdb.AppendTenantEventParams{WorkspaceID: workspace, Type: "notification.all_read",
			ResourceType: "notification", ResourceID: actor})
	})
	return n, err
}

// MarkAllNotificationsRead marks every visible unread notification read, or those of one kind.
func (s *Service) MarkAllNotificationsRead(ctx context.Context, actor, workspace uuid.UUID, kind *string) (int64, error) {
	var n int64
	if kind != nil && !slices.Contains(NotificationKinds, *kind) {
		return n, IssueFieldError{Field: "kind", Code: "invalid_kind"}
	}
	err := s.inInbox(ctx, actor, workspace, true, func(m issueMutation, projects []uuid.UUID) error {
		q := m.q
		tag, err := q.tx.Exec(ctx, `UPDATE notifications SET read_at = statement_timestamp() WHERE workspace_id = $1 AND id IN (
			SELECT n.id `+notificationVisible+` AND n.read_at IS NULL AND ($4::text IS NULL OR n.kind = $4))`, workspace, actor, projects, kind)
		if n = tag.RowsAffected(); err != nil || n == 0 {
			return err
		}
		// One event for the whole inbox, about the recipient (QA A09-3).
		return q.writer.Append(ctx, q.tx, sqlcdb.AppendTenantEventParams{WorkspaceID: workspace, Type: "notification.all_read",
			ResourceType: "notification", ResourceID: actor})
	})
	return n, err
}

func (s *Service) NotificationPreferences(ctx context.Context, actor, workspace uuid.UUID) ([]api.NotificationPreference, error) {
	out := make([]api.NotificationPreference, len(NotificationKinds))
	err := s.inWorkspace(ctx, actor, workspace, false, getWorkspace, func(q *tenantTx, _ Workspace) error {
		for i, kind := range NotificationKinds {
			c, err := preference(ctx, q, workspace, actor, kind)
			if err != nil {
				return err
			}
			out[i] = api.NotificationPreference{Kind: api.NotificationKind(kind), InApp: c.inApp, Email: c.email, Push: &c.push}
		}
		return nil
	})
	return out, err
}

func (s *Service) SetNotificationPreferences(ctx context.Context, actor, workspace uuid.UUID, prefs []api.NotificationPreference) ([]api.NotificationPreference, error) {
	seen := map[api.NotificationKind]bool{}
	for _, p := range prefs {
		if !slices.Contains(NotificationKinds, string(p.Kind)) || seen[p.Kind] {
			return nil, IssueFieldError{Field: "items", Code: "invalid_kind"}
		}
		seen[p.Kind] = true
	}
	err := s.inWorkspace(ctx, actor, workspace, true, getWorkspace, func(q *tenantTx, _ Workspace) error {
		for _, p := range prefs {
			// An omitted push keeps the current setting.
			if _, err := q.tx.Exec(ctx, `INSERT INTO notification_preferences (workspace_id, user_id, kind, in_app, email, push) VALUES ($1, $2, $3, $4, $5, $6)
				ON CONFLICT (workspace_id, user_id, kind) DO UPDATE SET in_app = EXCLUDED.in_app, email = EXCLUDED.email,
				push = COALESCE(EXCLUDED.push, notification_preferences.push), updated_at = statement_timestamp()`,
				workspace, actor, string(p.Kind), p.InApp, p.Email, p.Push); err != nil {
				return err
			}
		}
		return nil
	})
	if err != nil {
		return nil, err
	}
	return s.NotificationPreferences(ctx, actor, workspace)
}

// EmailEnabled reports whether notification email is delivered (an SMTP server is configured).
func (s *Service) EmailEnabled() bool { return s.mail }
