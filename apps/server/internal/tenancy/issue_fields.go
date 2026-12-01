package tenancy

import (
	"context"
	"encoding/json"
	"errors"
	"strings"
	"unicode/utf8"

	"atlas/internal/access"
	"atlas/internal/api"
	"atlas/internal/db/sqlcdb"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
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
	if changes.Description != nil {
		if !validIssueDescription(changes.Description) {
			return IssueFieldError{Field: "description", Code: "invalid_description"}
		}
		row.Description = changes.Description
	}
	return nil
}

func validIssueDate(date pgtype.Date) bool {
	return !date.Valid || (date.InfinityModifier == pgtype.Finite && date.Time.Year() >= 1 && date.Time.Year() <= 9999)
}

// P2-1 supports the editor's paragraph, text and hard-break nodes. The shared
// validator, links, embeds and permission-checked references arrive in P2-5.
func validIssueDescription(raw []byte) bool {
	if len(raw) > 100_000 {
		return false
	}
	var doc api.RichTextDoc
	if err := json.Unmarshal(raw, &doc); err != nil || doc.Type != "doc" || doc.SchemaVersion != 1 || doc.Content == nil {
		return false
	}
	for _, paragraph := range doc.Content {
		if paragraph.Type != "paragraph" || paragraph.Text != nil || paragraph.Attrs != nil || paragraph.Marks != nil {
			return false
		}
		if paragraph.Content == nil {
			continue
		}
		for _, node := range *paragraph.Content {
			if node.Attrs != nil || node.Content != nil || node.Marks != nil {
				return false
			}
			switch node.Type {
			case "text":
				if node.Text == nil || *node.Text == "" || strings.ContainsRune(*node.Text, 0) {
					return false
				}
			case "hardBreak":
				if node.Text != nil {
					return false
				}
			default:
				return false
			}
		}
	}
	return true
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
	for _, id := range ids {
		member, err := m.q.GetOrgMember(ctx, sqlcdb.GetOrgMemberParams{OrgID: m.org, UserID: id})
		if errors.Is(err, pgx.ErrNoRows) {
			return invalid
		}
		if err != nil {
			return err
		}
		if !member.Active || member.Role == string(access.Guest) {
			return invalid
		}
		policy := access.Organization{Active: true, Role: access.OrgRole(member.Role)}
		if _, err := getProject(ctx, m.q, id, m.org, project, policy); errors.Is(err, ErrNotFound) {
			return invalid
		} else if err != nil {
			return err
		}
	}
	return nil
}

func (m issueMutation) validateLabels(ctx context.Context, project uuid.UUID, ids []uuid.UUID) error {
	invalid := IssueFieldError{Field: "labelIds", Code: "invalid_labels"}
	if !validReferenceIDs(ids) {
		return invalid
	}
	count, err := m.q.CountApplicableLabels(ctx, sqlcdb.CountApplicableLabelsParams{OrgID: m.org, ProjectID: &project, LabelIds: ids})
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
		if err := m.validateAssignees(ctx, project, *refs.AssigneeIDs); err != nil {
			return err
		}
		if err := m.q.DeleteIssueAssignees(ctx, sqlcdb.DeleteIssueAssigneesParams{OrgID: m.org, IssueID: issue}); err != nil {
			return err
		}
		if err := m.q.AddIssueAssignees(ctx, sqlcdb.AddIssueAssigneesParams{OrgID: m.org, IssueID: issue, UserIds: *refs.AssigneeIDs}); err != nil {
			return err
		}
	}
	if refs.LabelIDs != nil {
		if err := m.validateLabels(ctx, project, *refs.LabelIDs); err != nil {
			return err
		}
		if err := m.q.DeleteIssueLabels(ctx, sqlcdb.DeleteIssueLabelsParams{OrgID: m.org, IssueID: issue}); err != nil {
			return err
		}
		if err := m.q.AddIssueLabels(ctx, sqlcdb.AddIssueLabelsParams{OrgID: m.org, IssueID: issue, LabelIds: *refs.LabelIDs}); err != nil {
			return err
		}
	}
	return nil
}

func (m issueMutation) validateMoveReferences(ctx context.Context, row sqlcdb.Issue, target uuid.UUID, refs IssueReferences) error {
	if refs.AssigneeIDs == nil {
		ids, err := m.q.GetStoredIssueAssignees(ctx, sqlcdb.GetStoredIssueAssigneesParams{OrgID: m.org, IssueID: row.ID})
		if err != nil {
			return err
		}
		if err := m.validateAssignees(ctx, target, ids); err != nil {
			return err
		}
	}
	if refs.LabelIDs == nil {
		labels, err := m.q.ListIssueLabelIDs(ctx, sqlcdb.ListIssueLabelIDsParams{OrgID: m.org, IssueIds: []uuid.UUID{row.ID}})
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
