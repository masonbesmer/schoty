package outbox

import (
	"context"
	"errors"
	"time"

	"schoty/internal/access"
	"schoty/internal/db"
	"schoty/internal/db/sqlcdb"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
)

const DeliveryBatchSize = 50

var ErrDeliveryDenied = errors.New("outbox: delivery not authorized")

// Recipient is established by the trusted transport after authenticating a
// connection. Native connections also carry their verified access-token expiry.
type Recipient struct {
	UserID          uuid.UUID
	SessionID       uuid.UUID
	AccessExpiresAt *time.Time
}

// Event is the allowlisted metadata available for delivery. Raw outbox payloads
// and both global database sequences remain internal.
type Event struct {
	ID           uuid.UUID
	Type         string
	ResourceType string
	ResourceID   uuid.UUID
	Version      *int64
	OccurredAt   time.Time
	// Position is the global staging position. It is server-side only: a
	// transport must seal it into a scoped cursor before exposing it.
	Position int64
}

type Delivery struct {
	pool *pgxpool.Pool
}

func NewDelivery(pool *pgxpool.Pool) *Delivery { return &Delivery{pool: pool} }

// Deliver hands off up to DeliveryBatchSize staged events. It holds shared
// organization and identity locks through handoff, so revocation and delivery are
// ordered. send must be synchronous, bounded, and must not re-enter the database.
// A transport must call this at actual delivery, with no intermediary payload queue.
//
// The returned position (including skipped events) is for server-side use only.
// After a sender failure it points before the failed handoff. A transport must bind
// any external cursor to its authorized scope and deduplicate by Event.ID.
func (d *Delivery) Deliver(ctx context.Context, org uuid.UUID, recipient Recipient, after int64, send func(context.Context, Event) error) (int64, error) {
	if org == uuid.Nil || recipient.UserID == uuid.Nil || recipient.SessionID == uuid.Nil || after < 0 {
		return after, ErrDeliveryDenied
	}

	position := after
	err := db.InOrgTx(ctx, d.pool, org, func(tx pgx.Tx) error {
		q := sqlcdb.New(tx)
		policy, session, err := authorizeRecipient(ctx, q, org, recipient)
		if err != nil {
			return err
		}
		rows, err := q.ListStagedOutboxEvents(ctx, sqlcdb.ListStagedOutboxEventsParams{OrgID: org, AfterPosition: after, PageSize: DeliveryBatchSize})
		if err != nil {
			return err
		}
		for _, row := range rows {
			allowed, err := canDeliver(ctx, q, org, recipient.UserID, policy, row)
			if err != nil {
				return err
			}
			if allowed {
				// An idle or absolute deadline can elapse even while row locks are held.
				if _, err := q.LockOutboxRecipient(ctx, session); err != nil {
					return missingDelivery(err)
				}
				if err := send(ctx, deliveryEvent(org, row)); err != nil {
					return err
				}
			}
			position = row.Position
		}
		return nil
	})
	return position, err
}

// Head returns the latest staged position for an authorized recipient. It reads
// under the shared organization lock, so no staging transaction is in flight.
// A snapshot fetched after Head plus delivery after it misses no event.
func (d *Delivery) Head(ctx context.Context, org uuid.UUID, recipient Recipient) (int64, error) {
	if org == uuid.Nil || recipient.UserID == uuid.Nil || recipient.SessionID == uuid.Nil {
		return 0, ErrDeliveryDenied
	}
	var head int64
	err := db.InOrgTx(ctx, d.pool, org, func(tx pgx.Tx) error {
		q := sqlcdb.New(tx)
		if _, _, err := authorizeRecipient(ctx, q, org, recipient); err != nil {
			return err
		}
		var err error
		head, err = q.OutboxHeadPosition(ctx, org)
		return err
	})
	return head, err
}

// authorizeRecipient takes the shared organization lock and verifies the active
// membership and the recipient's current session or native credential.
func authorizeRecipient(ctx context.Context, q *sqlcdb.Queries, org uuid.UUID, recipient Recipient) (access.Organization, sqlcdb.LockOutboxRecipientParams, error) {
	session := sqlcdb.LockOutboxRecipientParams{UserID: recipient.UserID, SessionID: recipient.SessionID, AccessExpiresAt: recipient.AccessExpiresAt}
	member := sqlcdb.GetMyOrganizationParams{UserID: recipient.UserID, OrgID: org}
	if _, err := q.GetMyOrganization(ctx, member); err != nil {
		return access.Organization{}, session, missingDelivery(err)
	}
	if _, err := q.ShareOrganizationLock(ctx, org); err != nil {
		return access.Organization{}, session, missingDelivery(err)
	}
	membership, err := q.GetMyOrganization(ctx, member)
	if err != nil {
		return access.Organization{}, session, missingDelivery(err)
	}
	policy := access.Organization{Active: true, Role: access.OrgRole(membership.Role)}
	if !policy.CanRead() {
		return policy, session, ErrDeliveryDenied
	}
	if _, err := q.LockOutboxRecipient(ctx, session); err != nil {
		return policy, session, missingDelivery(err)
	}
	return policy, session, nil
}

func deliveryEvent(org uuid.UUID, row sqlcdb.ListStagedOutboxEventsRow) Event {
	event := Event{ID: row.EventID, Type: row.Type, ResourceType: row.ResourceType,
		ResourceID: row.ResourceID, Version: row.Version, OccurredAt: row.OccurredAt, Position: row.Position}
	// These events invalidate organization collections. The underlying user
	// might already have left, and invite identifiers are unnecessary.
	if row.ResourceType == "organization_invite" || row.ResourceType == "organization_membership" {
		event.ResourceType, event.ResourceID = "organization", org
	}
	return event
}

func missingDelivery(err error) error {
	if errors.Is(err, pgx.ErrNoRows) {
		return ErrDeliveryDenied
	}
	return err
}

func canDeliver(ctx context.Context, q *sqlcdb.Queries, org, user uuid.UUID, current access.Organization, event sqlcdb.ListStagedOutboxEventsRow) (bool, error) {
	switch event.Type {
	case "organization.created", "organization.updated":
		return event.ResourceType == "organization" && event.ResourceID == org, nil
	case "issue_type.created", "issue_type.updated":
		// Those who may list profiles: members other than guests.
		return event.ResourceType == "organization" && event.ResourceID == org && current.CanRead() && current.Role != access.Guest, nil
	case "view.created", "view.updated", "view.deleted", "view.board_updated":
		if event.ResourceType != "view" {
			return false, nil
		}
		row, err := q.GetView(ctx, sqlcdb.GetViewParams{OrgID: org, ID: event.ResourceID})
		if errors.Is(err, pgx.ErrNoRows) {
			return false, nil
		}
		if err != nil || (row.DeletedAt != nil) != (event.Type == "view.deleted") {
			return false, err
		}
		read, _, err := access.ViewPermissions(ctx, q, user, current, row)
		return read, err
	case "dashboard.created", "dashboard.updated", "dashboard.deleted":
		if event.ResourceType != "dashboard" {
			return false, nil
		}
		row, err := q.GetDashboard(ctx, sqlcdb.GetDashboardParams{OrgID: org, ID: event.ResourceID})
		if errors.Is(err, pgx.ErrNoRows) {
			return false, nil
		}
		if err != nil || (row.DeletedAt != nil) != (event.Type == "dashboard.deleted") {
			return false, err
		}
		read, _, err := access.DashboardPermissions(ctx, q, user, current, row)
		return read, err
	case "publication.created", "publication.updated", "publication.deleted", "publication.token_rotated":
		// Publications concern those who may read them: organization owners and admins, and
		// whoever may publish in the project under the current setting (V6-1, ADR 0052).
		if event.ResourceType != "publication" {
			return false, nil
		}
		row, err := q.GetPublication(ctx, sqlcdb.GetPublicationParams{OrgID: org, ID: event.ResourceID})
		if errors.Is(err, pgx.ErrNoRows) {
			return false, nil
		}
		if err != nil || (row.DeletedAt != nil) != (event.Type == "publication.deleted") {
			return false, err
		}
		if current.CanManage() {
			return true, nil
		}
		setting, err := q.GetMyOrganization(ctx, sqlcdb.GetMyOrganizationParams{OrgID: org, UserID: user})
		if errors.Is(err, pgx.ErrNoRows) {
			return false, nil
		} else if err != nil {
			return false, err
		}
		policy, err := deliveryProject(ctx, q, org, user, row.ProjectID, current)
		return policy.CanPublish(setting.PublicBoards), err
	case "workflow.created", "workflow.draft_updated", "workflow.draft_cloned", "workflow.published":
		return event.ResourceType == "workflow" && current.CanManage(), nil
	case "field.created", "field.updated":
		return event.ResourceType == "field" && current.CanManage(), nil
	case "organization.member_added", "organization.member_removed", "organization.member_role_changed":
		return event.ResourceType == "organization_membership" && current.CanManage(), nil
	case "organization.invite_created", "organization.invite_revoked", "organization.invite_redeemed":
		return event.ResourceType == "organization_invite" && current.CanManage(), nil
	case "team.created", "team.updated", "team.member_set", "team.member_removed":
		if event.ResourceType != "team" {
			return false, nil
		}
		policy := access.Team{Organization: current}
		if !policy.CanRead() {
			return false, nil
		}
		if _, err := q.GetTeam(ctx, sqlcdb.GetTeamParams{OrgID: org, ID: event.ResourceID}); err != nil {
			if errors.Is(err, pgx.ErrNoRows) {
				return false, nil
			}
			return false, err
		}
		if event.Type == "team.created" || event.Type == "team.updated" {
			return true, nil
		}
		role, err := q.GetTeamRole(ctx, sqlcdb.GetTeamRoleParams{OrgID: org, TeamID: event.ResourceID, UserID: user})
		if err != nil && !errors.Is(err, pgx.ErrNoRows) {
			return false, err
		}
		policy.Role = role
		return policy.CanReadRoster(), nil
	case "issue.created", "issue.updated", "issue.transitioned", "issue.moved", "issue.trashed", "issue.restored", "issue.git_links_changed", "issue.approvals_changed":
		if event.ResourceType != "issue" {
			return false, nil
		}
		issue, err := q.GetIssue(ctx, sqlcdb.GetIssueParams{OrgID: org, ID: event.ResourceID})
		if errors.Is(err, pgx.ErrNoRows) {
			return false, nil
		}
		if err != nil {
			return false, err
		}
		policy, err := deliveryProject(ctx, q, org, user, issue.ProjectID, current)
		if err != nil {
			return false, err
		}
		allowed := policy.CanRead()
		if issue.DeletedAt != nil || event.Type == "issue.trashed" {
			allowed = policy.CanMutateIssues()
		}
		// An event from before a move also needs read access to the project it happened in.
		if allowed && event.ProjectID != nil && *event.ProjectID != issue.ProjectID {
			then, err := deliveryProject(ctx, q, org, user, *event.ProjectID, current)
			return then.CanRead(), err
		}
		return allowed, nil
	case "issue_relation.created", "issue_relation.removed":
		if event.ResourceType != "issue_relation" {
			return false, nil
		}
		scope, err := q.GetRelationDeliveryScope(ctx, sqlcdb.GetRelationDeliveryScopeParams{OrgID: org, ID: event.ResourceID})
		if errors.Is(err, pgx.ErrNoRows) {
			return false, nil
		}
		if err != nil || (scope.RemovedAt == nil) != (event.Type == "issue_relation.created") {
			return false, err
		}
		from, err := deliveryProject(ctx, q, org, user, scope.FromProjectID, current)
		if err != nil || !from.CanRead() || scope.FromProjectID == scope.ToProjectID {
			return from.CanRead(), err
		}
		to, err := deliveryProject(ctx, q, org, user, scope.ToProjectID, current)
		return to.CanRead(), err
	case "comment.created", "comment.updated", "comment.deleted":
		if event.ResourceType != "comment" {
			return false, nil
		}
		scope, err := q.GetCommentDeliveryScope(ctx, sqlcdb.GetCommentDeliveryScopeParams{OrgID: org, ID: event.ResourceID})
		if errors.Is(err, pgx.ErrNoRows) {
			return false, nil
		}
		if err != nil || (scope.DeletedAt != nil) != (event.Type == "comment.deleted") {
			return false, err
		}
		policy, err := deliveryProject(ctx, q, org, user, scope.ProjectID, current)
		return policy.CanRead(), err
	case "attachment.created", "attachment.deleted":
		if event.ResourceType != "attachment" {
			return false, nil
		}
		scope, err := q.GetAttachmentDeliveryScope(ctx, sqlcdb.GetAttachmentDeliveryScopeParams{OrgID: org, ID: event.ResourceID})
		if errors.Is(err, pgx.ErrNoRows) {
			return false, nil
		}
		if err != nil {
			return false, err
		}
		if event.Type == "attachment.created" && scope.State != "ready" || event.Type == "attachment.deleted" && scope.State != "deleting" && scope.State != "deleted" {
			return false, nil
		}
		policy, err := deliveryProject(ctx, q, org, user, scope.ProjectID, current)
		return policy.CanRead(), err
	case "label.created":
		if event.ResourceType != "label" {
			return false, nil
		}
		label, err := q.GetIssueLabel(ctx, sqlcdb.GetIssueLabelParams{OrgID: org, ID: event.ResourceID})
		if errors.Is(err, pgx.ErrNoRows) {
			return false, nil
		}
		if err != nil {
			return false, err
		}
		if label.ProjectID == nil {
			// Guests list org labels only through readable projects (search rule).
			return current.CanRead() && current.Role != access.Guest, nil
		}
		policy, err := deliveryProject(ctx, q, org, user, *label.ProjectID, current)
		return policy.CanRead(), err
	case "notification.created":
		// Only the recipient, and only while the issue is still readable.
		if event.ResourceType != "notification" {
			return false, nil
		}
		scope, err := q.GetNotificationDeliveryScope(ctx, sqlcdb.GetNotificationDeliveryScopeParams{OrgID: org, ID: event.ResourceID})
		if errors.Is(err, pgx.ErrNoRows) || err == nil && (scope.RecipientID != user || scope.Trashed) {
			return false, nil
		}
		if err != nil {
			return false, err
		}
		project := scope.ProjectID
		policy, err := deliveryProject(ctx, q, org, user, project, current)
		return policy.CanRead(), err
	case "project.template_created", "project.template_updated", "project.template_deleted",
		"project.recurrence_created", "project.recurrence_updated", "project.recurrence_deleted", "project.recurrence_paused", "project.recurrence_resumed":
		if event.ResourceType != "project" {
			return false, nil
		}
		policy, err := deliveryProject(ctx, q, org, user, event.ResourceID, current)
		return policy.CanMutateIssues(), err
	case "agent_run.changed":
		// Readers of the run's project (V4-3); the event carries no run content.
		if event.ResourceType != "agent_run" {
			return false, nil
		}
		project, err := q.GetAgentRunDeliveryScope(ctx, sqlcdb.GetAgentRunDeliveryScopeParams{OrgID: org, ID: event.ResourceID})
		if errors.Is(err, pgx.ErrNoRows) {
			return false, nil
		}
		if err != nil {
			return false, err
		}
		policy, err := deliveryProject(ctx, q, org, user, project, current)
		return policy.CanRead(), err
	case "project.pipelines_changed":
		if event.ResourceType != "project" {
			return false, nil
		}
		policy, err := deliveryProject(ctx, q, org, user, event.ResourceID, current)
		return policy.CanMutateIssues() || policy.CanAdminister(), err
	case "organization.agent_profiles_changed":
		// Those who may list profiles: members other than guests.
		return event.ResourceType == "organization" && event.ResourceID == org && current.CanRead() && current.Role != access.Guest, nil
	case "project.automations_changed":
		if event.ResourceType != "project" {
			return false, nil
		}
		policy, err := deliveryProject(ctx, q, org, user, event.ResourceID, current)
		return policy.CanAdminister(), err
	case "project.created", "project.updated", "project.archived", "project.restored", "project.grant_created", "project.grant_revoked",
		"project.milestones_changed":
		if event.ResourceType != "project" {
			return false, nil
		}
		policy, err := deliveryProject(ctx, q, org, user, event.ResourceID, current)
		if event.Type == "project.grant_created" || event.Type == "project.grant_revoked" {
			return policy.CanAdminister(), err
		}
		return policy.CanRead(), err
	default:
		return false, nil
	}
}

func deliveryProject(ctx context.Context, q *sqlcdb.Queries, org, user, project uuid.UUID, current access.Organization) (access.Project, error) {
	rows, err := q.ListProjectAccess(ctx, sqlcdb.ListProjectAccessParams{OrgID: org, ActorID: user,
		ProjectID: &project, IncludeArchived: true, PageSize: 1})
	if err != nil || len(rows) == 0 {
		return access.Project{}, err
	}
	return access.ProjectFromRow(rows[0], current), nil
}
