package tenancy

import (
	"context"
	"slices"
	"strings"
	"unicode/utf8"

	"schoty/internal/access"
	"schoty/internal/api"
	"schoty/internal/automation"
	"schoty/internal/db/sqlcdb"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5/pgtype"
)

func applyIssueChanges(row *sqlcdb.Issue, changes IssueChanges) error {
	if changes.Title != nil {
		row.Title = strings.TrimSpace(*changes.Title)
	}
	if row.Title == "" || strings.ContainsRune(row.Title, 0) || utf8.RuneCountInString(row.Title) > 500 {
		return IssueFieldError{Field: "title", Code: "invalid_title"}
	}
	if changes.Priority != nil {
		switch *changes.Priority {
		case "none", "low", "medium", "high", "urgent":
			row.Priority = *changes.Priority
		default:
			return IssueFieldError{Field: "priority", Code: "invalid_priority"}
		}
	}
	if changes.StartDate != nil {
		if !validIssueDate(*changes.StartDate) {
			return IssueFieldError{Field: "startDate", Code: "invalid_date"}
		}
		row.StartDate = *changes.StartDate
	}
	if changes.DueDate != nil {
		if !validIssueDate(*changes.DueDate) {
			return IssueFieldError{Field: "dueDate", Code: "invalid_date"}
		}
		row.DueDate = *changes.DueDate
	}
	if row.StartDate.Valid && row.DueDate.Valid && row.DueDate.Time.Before(row.StartDate.Time) {
		return IssueFieldError{Field: "dueDate", Code: "before_start_date"}
	}
	return nil
}

func validIssueDate(date pgtype.Date) bool {
	return !date.Valid || (date.InfinityModifier == pgtype.Finite && date.Time.Year() >= 1 && date.Time.Year() <= 9999)
}

func validReferenceIDs(ids []uuid.UUID) bool {
	if len(ids) > 50 {
		return false
	}
	seen := make(map[uuid.UUID]struct{}, len(ids))
	for _, id := range ids {
		if _, found := seen[id]; found || id == uuid.Nil {
			return false
		}
		seen[id] = struct{}{}
	}
	return true
}

func (m issueMutation) validateAssignees(ctx context.Context, project uuid.UUID, ids []uuid.UUID) error {
	invalid := IssueFieldError{Field: "assigneeIds", Code: "invalid_assignees"}
	if !validReferenceIDs(ids) {
		return invalid
	}
	if len(ids) == 0 {
		return nil
	}
	found, _, err := m.assignees(ctx, project, uuid.Nil, ids, len(ids))
	if err != nil {
		return err
	}
	if len(found) != len(ids) {
		return invalid
	}
	return nil
}

// assignees applies the assignee rule (ADR 0059): active members, not guests and not plugin
// identities, who can read the project. It returns, in id order after `after`, at most
// limit of them (only those in ids when ids is not nil) and whether more follow.
func (m issueMutation) assignees(ctx context.Context, project, after uuid.UUID, ids []uuid.UUID, limit int) ([]api.AssignableUser, bool, error) {
	var out []api.AssignableUser
	for {
		rows, err := m.q.ListAssigneeCandidates(ctx, sqlcdb.ListAssigneeCandidatesParams{WorkspaceID: m.workspace, ProjectID: project, AfterID: after, UserIds: ids, PageSize: 100})
		if err != nil {
			return nil, false, err
		}
		for _, row := range rows {
			policy := access.ProjectFromRow(sqlcdb.ListProjectAccessRow{Project: row.Project, UserGrant: row.UserGrant}, access.Workspace{Active: true, Role: access.WorkspaceRole(row.Role)})
			if !policy.CanRead() {
				continue
			}
			if len(out) == limit {
				return out, true, nil
			}
			out = append(out, api.AssignableUser{Id: row.UserID, DisplayName: row.DisplayName})
		}
		if len(rows) < 100 {
			return out, false, nil
		}
		after = rows[len(rows)-1].UserID
	}
}

func (m issueMutation) validateLabels(ctx context.Context, project uuid.UUID, ids []uuid.UUID) error {
	invalid := IssueFieldError{Field: "labelIds", Code: "invalid_labels"}
	if !validReferenceIDs(ids) {
		return invalid
	}
	count, err := m.q.CountApplicableLabels(ctx, sqlcdb.CountApplicableLabelsParams{WorkspaceID: m.workspace, ProjectID: &project, LabelIds: ids})
	if err != nil {
		return err
	}
	if count != int64(len(ids)) {
		return invalid
	}
	return nil
}

func (m issueMutation) replaceReferences(ctx context.Context, issue, project uuid.UUID, refs IssueReferences) error {
	if refs.AssigneeIDs != nil {
		before, err := m.q.GetStoredIssueAssignees(ctx, sqlcdb.GetStoredIssueAssigneesParams{WorkspaceID: m.workspace, IssueID: issue})
		if err != nil {
			return err
		}
		// Assignees already on the issue may stay though they could not be added now, such as a
		// disabled account (A12-2); only the added ones must be assignable.
		if !validReferenceIDs(*refs.AssigneeIDs) {
			return IssueFieldError{Field: "assigneeIds", Code: "invalid_assignees"}
		}
		if err := m.validateAssignees(ctx, project, slices.DeleteFunc(slices.Clone(*refs.AssigneeIDs), func(id uuid.UUID) bool { return slices.Contains(before, id) })); err != nil {
			return err
		}
		if err := m.q.DeleteIssueAssignees(ctx, sqlcdb.DeleteIssueAssigneesParams{WorkspaceID: m.workspace, IssueID: issue}); err != nil {
			return err
		}
		if err := m.q.AddIssueAssignees(ctx, sqlcdb.AddIssueAssigneesParams{WorkspaceID: m.workspace, IssueID: issue, UserIds: *refs.AssigneeIDs}); err != nil {
			return err
		}
		added := slices.DeleteFunc(slices.Clone(*refs.AssigneeIDs), func(id uuid.UUID) bool { return slices.Contains(before, id) })
		if err := m.notify(ctx, "assigned", issue, project, nil, added); err != nil {
			return err
		}
		if len(added) > 0 {
			if err := matchAutomations(ctx, m.q, m.workspace, &m.actor, automation.IssueAssigned, issue, ""); err != nil {
				return err
			}
		}
	}
	if refs.LabelIDs != nil {
		if err := m.validateLabels(ctx, project, *refs.LabelIDs); err != nil {
			return err
		}
		if err := m.q.DeleteIssueLabels(ctx, sqlcdb.DeleteIssueLabelsParams{WorkspaceID: m.workspace, IssueID: issue}); err != nil {
			return err
		}
		if err := m.q.AddIssueLabels(ctx, sqlcdb.AddIssueLabelsParams{WorkspaceID: m.workspace, IssueID: issue, LabelIds: *refs.LabelIDs}); err != nil {
			return err
		}
	}
	return nil
}

func (m issueMutation) validateMoveReferences(ctx context.Context, row sqlcdb.Issue, target uuid.UUID, refs IssueReferences) error {
	if refs.AssigneeIDs == nil {
		ids, err := m.q.GetStoredIssueAssignees(ctx, sqlcdb.GetStoredIssueAssigneesParams{WorkspaceID: m.workspace, IssueID: row.ID})
		if err != nil {
			return err
		}
		if err := m.validateAssignees(ctx, target, ids); err != nil {
			return err
		}
	}
	if refs.LabelIDs == nil {
		labels, err := m.q.ListIssueLabelIDs(ctx, sqlcdb.ListIssueLabelIDsParams{WorkspaceID: m.workspace, IssueIds: []uuid.UUID{row.ID}})
		if err != nil {
			return err
		}
		ids := make([]uuid.UUID, len(labels))
		for i, label := range labels {
			ids[i] = label.LabelID
		}
		if err := m.validateLabels(ctx, target, ids); err != nil {
			return err
		}
	}
	return m.replaceReferences(ctx, row.ID, target, refs)
}
