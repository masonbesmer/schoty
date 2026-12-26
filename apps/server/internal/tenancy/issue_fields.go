package tenancy

import (
	"context"
	"fmt"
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

// maxTitle is the longest issue title, in characters.
const maxTitle = 500

func applyIssueChanges(row *sqlcdb.Issue, changes IssueChanges) error {
	if changes.Title != nil {
		title := strings.TrimSpace(*changes.Title)
		if title != "" {
			if err := lineText("title", title, row.Title); err != nil {
				return err
			}
		}
		row.Title = title
	}
	if row.Title == "" || utf8.RuneCountInString(row.Title) > maxTitle {
		return IssueFieldError{Field: "title", Code: "invalid_title", Message: "Enter a title of 1 to 500 characters."}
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
		if err := plausibleDate("startDate", *changes.StartDate, row.StartDate); err != nil {
			return err
		}
		row.StartDate = *changes.StartDate
	}
	if changes.DueDate != nil {
		if err := plausibleDate("dueDate", *changes.DueDate, row.DueDate); err != nil {
			return err
		}
		row.DueDate = *changes.DueDate
	}
	if row.StartDate.Valid && row.DueDate.Valid && row.DueDate.Time.Before(row.StartDate.Time) {
		return IssueFieldError{Field: "dueDate", Code: "before_start_date"}
	}
	return nil
}

// Issue and milestone dates lie in these years. A year outside them is a slip of the keyboard
// (0271 for 2027) that would stretch the schedule and timeline over centuries (P25-005).
const minDateYear, maxDateYear = 1900, 2200

// plausibleDate refuses a new date outside those years; current, the date it replaces, may stay.
func plausibleDate(field string, date, current pgtype.Date) error {
	if !date.Valid || current.Valid && date.Time.Equal(current.Time) {
		return nil
	}
	if y := date.Time.Year(); date.InfinityModifier != pgtype.Finite || y < minDateYear || y > maxDateYear {
		return IssueFieldError{Field: field, Code: "invalid_date", Message: fmt.Sprintf("Choose a date from %d to %d.", minDateYear, maxDateYear)}
	}
	return nil
}

const invalidAssignees = "Give at most 50 people who can work in this project, each once."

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
	invalid := IssueFieldError{Field: "assigneeIds", Code: "invalid_assignees", Message: invalidAssignees}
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

func (m issueMutation) assignable(ctx context.Context, project, user uuid.UUID) (bool, error) {
	found, _, err := m.assignees(ctx, project, uuid.Nil, []uuid.UUID{user}, 1)
	return len(found) == 1, err
}

// applyDefaultAssignee gives a new issue to the project's default assignee when neither the request nor its template says
// who gets it (ADR 0204); an empty list says nobody. Someone who can no longer be assigned is left out: the setting must
// not stop issues from being made.
func (m issueMutation) applyDefaultAssignee(ctx context.Context, p Project, refs *IssueReferences) error {
	if refs.AssigneeIDs != nil || p.DefaultAssigneeID == nil {
		return nil
	}
	ok, err := m.assignable(ctx, p.ID, *p.DefaultAssigneeID)
	if ok {
		refs.AssigneeIDs = &[]uuid.UUID{*p.DefaultAssigneeID}
	}
	return err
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
	invalid := IssueFieldError{Field: "labelIds", Code: "invalid_labels", Message: "Give at most 50 labels of the workspace or this project, each once."}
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
			return IssueFieldError{Field: "assigneeIds", Code: "invalid_assignees", Message: invalidAssignees}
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
