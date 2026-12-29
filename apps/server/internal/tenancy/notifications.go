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
	ReadAt                     *time.Time // nil while unread, also when a snooze ended after it was read (ADR 0212)
	SnoozedUntil               *time.Time // while snoozed
	ArchivedAt                 *time.Time // while archived
}

type NotificationPage struct {
	Items      []Notification
	NextCursor *string
	Unread     int64      // in the inbox, of every kind
	KindUnread *int64     // in the inbox, of the filter's kind, when it has one
	Total      int64      // matching the filter, in all pages (ADR 0210)
	NextReturn *time.Time // when the next snoozed one comes back (ADR 0212)
}

type NotificationFilter struct {
	UnreadOnly bool
	Kind       *string
	State      *string // inbox (the default), snoozed or archived (ADR 0212)
}

// Where a notification is (ADR 0212), as SQL on the row n, read against the statement's clock: a snooze ends by time alone.
const (
	// notificationUnread: never read, or a snooze ended after it was last read, which makes it unread again.
	notificationUnread = `(n.read_at IS NULL OR (n.snoozed_until > n.read_at AND n.snoozed_until <= statement_timestamp()))`
	// notificationSnoozed: snoozed until a time still to come.
	notificationSnoozed = `(n.snoozed_until > statement_timestamp())`
	// notificationInInbox: neither archived nor snoozed now.
	notificationInInbox = `(n.archived_at IS NULL AND (n.snoozed_until IS NULL OR n.snoozed_until <= statement_timestamp()))`
	// notificationInboxUnread is what every unread count counts: the badge, My work, a push's badge.
	notificationInboxUnread = ` AND ` + notificationInInbox + ` AND ` + notificationUnread
)

// NotificationStates are the values of the list's `state` filter.
var NotificationStates = []string{"inbox", "snoozed", "archived"}

// notificationState is the SQL condition of a `state` filter value; nil is the inbox.
func notificationState(state *string) (string, error) {
	switch {
	case state == nil || *state == "inbox":
		return notificationInInbox, nil
	case *state == "snoozed":
		return notificationSnoozed, nil
	case *state == "archived":
		return `n.archived_at IS NOT NULL`, nil
	}
	return "", IssueFieldError{Field: "state", Code: "invalid_state"}
}

const notificationColumns = `n.id, n.issue_id, n.actor_id, n.kind, p.key || '-' || i.number, i.title, u.display_name, n.comment_id, n.created_at,
	CASE WHEN ` + notificationUnread + ` THEN NULL ELSE n.read_at END, n.message, CASE WHEN ` + notificationSnoozed + ` THEN n.snoozed_until END, n.archived_at`

// visible limits notifications to the recipient's in-app rows on issues they can read now.
const notificationVisible = `FROM notifications n
	JOIN issues i ON (i.workspace_id, i.id) = (n.workspace_id, n.issue_id) AND i.deleted_at IS NULL
	JOIN projects p ON (p.workspace_id, p.id) = (i.workspace_id, i.project_id)
	JOIN users u ON u.id = n.actor_id
	WHERE n.workspace_id = $1 AND n.recipient_id = $2 AND n.in_app AND i.project_id = ANY($3::uuid[])`

func (m issueMutation) scanNotification(row pgx.Row) (Notification, error) {
	var n Notification
	err := row.Scan(&n.ID, &n.IssueID, &n.ActorID, &n.Kind, &n.IssueKey, &n.IssueTitle, &n.ActorName, &n.CommentID, &n.CreatedAt, &n.ReadAt, &n.Message,
		&n.SnoozedUntil, &n.ArchivedAt)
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
	err := s.inInbox(ctx, actor, workspace, false, func(m issueMutation, projects []uuid.UUID) error {
		if filter.Kind != nil && !slices.Contains(NotificationKinds, *filter.Kind) {
			return IssueFieldError{Field: "kind", Code: "invalid_kind"}
		}
		state, err := notificationState(filter.State)
		if err != nil {
			return err
		}
		q := m.q
		rows, err := q.tx.Query(ctx, `SELECT `+notificationColumns+` `+notificationVisible+`
			AND ($4::uuid IS NULL OR n.id < $4) AND (NOT $5 OR `+notificationUnread+`) AND ($6::text IS NULL OR n.kind = $6) AND `+state+`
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
		// The counts in one pass over the recipient's visible notifications, under the same rules as the items: the inbox's
		// unread ones (of every kind and of the filter's), what the filter matches in all pages, and the next snooze to end.
		var kind int64
		if err := q.tx.QueryRow(ctx, `SELECT count(*) FILTER (WHERE `+notificationInInbox+` AND `+notificationUnread+`),
			count(*) FILTER (WHERE `+notificationInInbox+` AND `+notificationUnread+` AND n.kind = $4),
			count(*) FILTER (WHERE `+state+` AND (NOT $5 OR `+notificationUnread+`) AND ($4::text IS NULL OR n.kind = $4)),
			min(n.snoozed_until) FILTER (WHERE `+notificationSnoozed+`) `+notificationVisible, workspace, actor, projects, filter.Kind, filter.UnreadOnly).
			Scan(&page.Unread, &kind, &page.Total, &page.NextReturn); err != nil {
			return err
		}
		if filter.Kind != nil {
			page.KindUnread = &kind
		}
		return nil
	})
	return page, err
}

// UnreadNotifications counts the unread in-app notifications in the caller's inbox that they can still see.
func (s *Service) UnreadNotifications(ctx context.Context, actor, workspace uuid.UUID) (int64, error) {
	var n int64
	err := s.inInbox(ctx, actor, workspace, false, func(m issueMutation, projects []uuid.UUID) error {
		q := m.q
		return q.tx.QueryRow(ctx, `SELECT count(*) `+notificationVisible+notificationInboxUnread, workspace, actor, projects).Scan(&n)
	})
	return n, err
}

// NotificationChange is what a person changes about their notifications (ADR 0212); nil fields stay as they are.
type NotificationChange struct {
	Read *bool
	// Snooze, when set, snoozes until Until, or ends the snooze when Until is nil.
	Snooze   bool
	Until    *time.Time
	Archived *bool
}

// notificationRow is what is stored about a notification's state.
type notificationRow struct{ read, snoozed, archived *time.Time }

// maxSnooze is how far ahead a snooze may end.
const maxSnooze = 366 * 24 * time.Hour

// check refuses a change that changes nothing or contradicts itself, and a snooze that ends in the past or too far ahead.
func (c NotificationChange) check(now time.Time) error {
	if c.Read == nil && !c.Snooze && c.Archived == nil {
		return IssueFieldError{Field: "read", Code: "required", Message: "Say what to change: read, snoozedUntil or archived."}
	}
	if c.Snooze && c.Until != nil {
		if c.Archived != nil && *c.Archived {
			return IssueFieldError{Field: "archived", Code: "conflict", Message: "A notification is either snoozed or archived."}
		}
		if !c.Until.After(now) {
			return IssueFieldError{Field: "snoozedUntil", Code: "in_past", Message: "Choose a time still to come."}
		}
		if c.Until.After(now.Add(maxSnooze)) {
			return IssueFieldError{Field: "snoozedUntil", Code: "too_far", Message: "Choose a time within a year."}
		}
	}
	return nil
}

// apply is the stored state after the change, at now. A snooze that has ended is folded in first (it made the notification
// unread if it ended after the last read), so nothing that ended stays stored. Archiving ends a snooze and snoozing ends an
// archive; marking read stamps now, so a snooze still to come makes it unread again when it ends.
func (c NotificationChange) apply(row notificationRow, now time.Time) notificationRow {
	out := row
	if out.snoozed != nil && !out.snoozed.After(now) {
		if out.read != nil && out.snoozed.After(*out.read) {
			out.read = nil
		}
		out.snoozed = nil
	}
	if c.Archived != nil {
		if !*c.Archived {
			out.archived = nil
		} else if out.archived == nil {
			out.archived = &now
			out.snoozed = nil
		} else {
			out.snoozed = nil
		}
	}
	if c.Snooze {
		out.snoozed = c.Until
		if c.Until != nil {
			out.archived = nil
		}
	}
	if c.Read != nil {
		switch {
		case !*c.Read:
			out.read = nil
		case out.read == nil:
			out.read = &now
		}
	}
	return out
}

// same reports whether two stored states are the same.
func (r notificationRow) same(o notificationRow) bool {
	eq := func(a, b *time.Time) bool { return a == nil && b == nil || a != nil && b != nil && a.Equal(*b) }
	return eq(r.read, o.read) && eq(r.snoozed, o.snoozed) && eq(r.archived, o.archived)
}

// changeNotifications applies the change to the caller's visible notifications among ids, locked, and returns how many
// changed and whether only their read state did.
func (m issueMutation) changeNotifications(ctx context.Context, projects, ids []uuid.UUID, change NotificationChange) (int64, bool, error) {
	q := m.q
	var now time.Time
	if err := q.tx.QueryRow(ctx, `SELECT statement_timestamp()`).Scan(&now); err != nil {
		return 0, false, err
	}
	if err := change.check(now); err != nil {
		return 0, false, err
	}
	rows, err := q.tx.Query(ctx, `SELECT n.id, n.read_at, n.snoozed_until, n.archived_at `+notificationVisible+` AND n.id = ANY($4::uuid[]) ORDER BY n.id FOR UPDATE OF n`,
		m.workspace, m.actor, projects, ids)
	if err != nil {
		return 0, false, err
	}
	type found struct {
		id  uuid.UUID
		row notificationRow
	}
	list, err := pgx.CollectRows(rows, func(r pgx.CollectableRow) (found, error) {
		var f found
		return f, r.Scan(&f.id, &f.row.read, &f.row.snoozed, &f.row.archived)
	})
	if err != nil {
		return 0, false, err
	}
	var changed int64
	for _, f := range list {
		next := change.apply(f.row, now)
		if next.same(f.row) {
			continue
		}
		if _, err := q.tx.Exec(ctx, `UPDATE notifications SET read_at = $3, snoozed_until = $4, archived_at = $5 WHERE workspace_id = $1 AND id = $2`,
			m.workspace, f.id, next.read, next.snoozed, next.archived); err != nil {
			return 0, false, err
		}
		changed++
	}
	return changed, !change.Snooze && change.Archived == nil, nil
}

// ChangeNotification marks one of the caller's notifications read or unread, snoozes it or ends its snooze, archives it or
// moves it back to the inbox (ADR 0212). A change that changes nothing answers the notification as it is, without an event.
func (s *Service) ChangeNotification(ctx context.Context, actor, workspace, id uuid.UUID, change NotificationChange) (Notification, error) {
	var n Notification
	err := s.inInbox(ctx, actor, workspace, true, func(m issueMutation, projects []uuid.UUID) error {
		q := m.q
		changed, readOnly, err := m.changeNotifications(ctx, projects, []uuid.UUID{id}, change)
		if err != nil {
			return err
		}
		n, err = m.scanNotification(q.tx.QueryRow(ctx, `SELECT `+notificationColumns+` `+notificationVisible+` AND n.id = $4`, workspace, actor, projects, id))
		if errors.Is(err, pgx.ErrNoRows) {
			return ErrNotFound
		}
		if err != nil || changed == 0 {
			return err
		}
		// The recipient's other tabs and devices update their inbox and badge (QA A09-3); a snooze or archive says so by name.
		kind := "notification.state_changed"
		if readOnly {
			kind = "notification.read_changed"
		}
		return q.writer.Append(ctx, q.tx, sqlcdb.AppendTenantEventParams{WorkspaceID: workspace, Type: kind, ResourceType: "notification", ResourceID: id})
	})
	return n, err
}

// ChangeNotifications changes up to 100 of the caller's visible notifications in one step; the others are left out.
func (s *Service) ChangeNotifications(ctx context.Context, actor, workspace uuid.UUID, ids []uuid.UUID, change NotificationChange) (int64, error) {
	var n int64
	err := s.inInbox(ctx, actor, workspace, true, func(m issueMutation, projects []uuid.UUID) error {
		if len(ids) == 0 {
			return IssueFieldError{Field: "ids", Code: "required"}
		}
		if len(ids) > 100 {
			return IssueFieldError{Field: "ids", Code: "too_many"}
		}
		var err error
		if n, _, err = m.changeNotifications(ctx, projects, ids, change); err != nil || n == 0 {
			return err
		}
		// One event about the recipient, as for the whole inbox: their other tabs and devices read it again.
		return m.q.writer.Append(ctx, m.q.tx, sqlcdb.AppendTenantEventParams{WorkspaceID: workspace, Type: "notification.all_read",
			ResourceType: "notification", ResourceID: actor})
	})
	return n, err
}

// MarkAllNotificationsRead marks every visible unread notification in one state (the inbox unless said) read, or those of
// one kind. A snooze that has ended is folded in as it is marked.
func (s *Service) MarkAllNotificationsRead(ctx context.Context, actor, workspace uuid.UUID, kind, state *string) (int64, error) {
	var n int64
	err := s.inInbox(ctx, actor, workspace, true, func(m issueMutation, projects []uuid.UUID) error {
		if kind != nil && !slices.Contains(NotificationKinds, *kind) {
			return IssueFieldError{Field: "kind", Code: "invalid_kind"}
		}
		where, err := notificationState(state)
		if err != nil {
			return err
		}
		q := m.q
		tag, err := q.tx.Exec(ctx, `UPDATE notifications SET read_at = statement_timestamp(),
			snoozed_until = CASE WHEN snoozed_until <= statement_timestamp() THEN NULL ELSE snoozed_until END WHERE workspace_id = $1 AND id IN (
			SELECT n.id `+notificationVisible+` AND `+notificationUnread+` AND `+where+` AND ($4::text IS NULL OR n.kind = $4))`, workspace, actor, projects, kind)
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
