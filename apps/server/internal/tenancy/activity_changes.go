package tenancy

import (
	"encoding/json"
	"time"

	"schoty/internal/api"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5/pgtype"
)

// activityChanges names what an issue edit changed, for its issue.updated activity entry
// (ADR 0111), in a fixed order. A value is kept only where it is not content: the priority, a
// date, the parent's or milestone's id; a cleared field has none.
func activityChanges(c IssueChanges) []api.IssueActivityChange {
	var out []api.IssueActivityChange
	add := func(field string, to *string) { out = append(out, api.IssueActivityChange{Field: field, To: to}) }
	day := func(d pgtype.Date) *string {
		if !d.Valid {
			return nil
		}
		return new(d.Time.Format(time.DateOnly))
	}
	id := func(v *uuid.UUID) *string {
		if v == nil {
			return nil
		}
		return new(v.String())
	}
	if c.Title != nil {
		add("title", nil)
	}
	if c.Description != nil {
		add("description", nil)
	}
	if c.Priority != nil {
		add("priority", new(*c.Priority))
	}
	if c.StartDate != nil {
		add("startDate", day(*c.StartDate))
	}
	if c.DueDate != nil {
		add("dueDate", day(*c.DueDate))
	}
	if c.AssigneeIDs != nil {
		add("assignees", nil)
	}
	if c.LabelIDs != nil {
		add("labels", nil)
	}
	if c.CustomFields != nil {
		add("customFields", nil)
	}
	if c.ParentChange != nil {
		add("parent", id(c.ParentChange.ID))
	}
	if c.Milestone != nil {
		add("milestone", id(c.Milestone.ID))
	}
	return out
}

// bulkActivity is what a bulk edit's field changes do to each issue (ADR 0111); a status change
// has its own record (ADR 0093), and other bulk actions none.
func bulkActivity(c BulkChanges) []api.IssueActivityChange {
	if bulkAction(c) != "issue.updated" {
		return nil
	}
	changes := IssueChanges{Priority: c.Priority, StartDate: c.StartDate, DueDate: c.DueDate, Milestone: c.Milestone, CustomFields: c.CustomFields}
	if c.AddLabels != nil || c.RemoveLabels != nil {
		changes.LabelIDs = &[]uuid.UUID{}
	}
	if c.AddAssignees != nil || c.RemoveAssignees != nil {
		changes.AssigneeIDs = &[]uuid.UUID{}
	}
	return activityChanges(changes)
}

// changeFields lists the changed fields' names, for audit details (never values).
func changeFields(changes []api.IssueActivityChange) []string {
	names := make([]string, len(changes))
	for i, c := range changes {
		names[i] = c.Field
	}
	return names
}

func encodeChanges(changes []api.IssueActivityChange) ([]byte, error) {
	if len(changes) == 0 {
		return nil, nil
	}
	return json.Marshal(changes)
}
