package tenancy

import (
	"context"
	"encoding/json"
	"errors"
	"strings"
	"time"
	"unicode/utf8"

	"schoty/internal/api"
	"schoty/internal/db/sqlcdb"
	"schoty/internal/richtext"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"
	"github.com/jackc/pgx/v5/pgtype"
)

// ErrTemplateInUse means a recurrence rule still creates issues from the template.
var ErrTemplateInUse = errors.New("template: in use")

type IssueTemplatePage struct {
	Items      []sqlcdb.IssueTemplate
	NextCursor *string
}

// templateProject authorizes template access: readers who cannot create issues get 403,
// administration needs project admin on an active project.
func (m issueMutation) templateProject(ctx context.Context, id uuid.UUID, manage bool) (Project, error) {
	p, err := getProject(ctx, m.q, m.actor, m.org, id, m.policy)
	if err != nil {
		return p, err
	}
	if manage && (!p.Policy.CanAdminister() || p.Policy.Archived) || !p.Policy.CanMutateIssues() {
		return p, ErrForbidden
	}
	return p, nil
}

func (m issueMutation) template(ctx context.Context, project, id uuid.UUID, lock bool) (sqlcdb.IssueTemplate, error) {
	get := m.q.GetIssueTemplate
	if lock {
		get = func(ctx context.Context, arg sqlcdb.GetIssueTemplateParams) (sqlcdb.IssueTemplate, error) {
			return m.q.LockIssueTemplate(ctx, sqlcdb.LockIssueTemplateParams(arg))
		}
	}
	row, err := get(ctx, sqlcdb.GetIssueTemplateParams{OrgID: m.org, ID: id})
	if errors.Is(err, pgx.ErrNoRows) || err == nil && row.ProjectID != project {
		return row, ErrNotFound
	}
	return row, err
}

// templateValues validates a template as far as it can without an issue: the type is
// bound to the project and references are currently valid. Use revalidates everything.
func (m issueMutation) templateValues(ctx context.Context, project uuid.UUID, in api.IssueTemplateInput) (sqlcdb.CreateIssueTemplateParams, error) {
	out := sqlcdb.CreateIssueTemplateParams{OrgID: m.org, ProjectID: project, TypeKey: string(in.Type), Priority: "none",
		AssigneeIds: []uuid.UUID{}, LabelIds: []uuid.UUID{}, CustomFields: []byte("[]"), CreatedBy: m.actor,
		StartOffsetDays: in.StartOffsetDays, DueOffsetDays: in.DueOffsetDays}
	out.Name = strings.TrimSpace(in.Name)
	if out.Name == "" || strings.ContainsRune(out.Name, 0) || utf8.RuneCountInString(out.Name) > 100 {
		return out, IssueFieldError{Field: "name", Code: "invalid_name"}
	}
	if in.Title != nil {
		out.Title = strings.TrimSpace(*in.Title)
		if strings.ContainsRune(out.Title, 0) || utf8.RuneCountInString(out.Title) > 500 {
			return out, IssueFieldError{Field: "title", Code: "invalid_title"}
		}
	}
	if in.Priority != nil {
		out.Priority = string(*in.Priority)
		if err := applyIssueChanges(&sqlcdb.Issue{Title: "x"}, IssueChanges{Priority: &out.Priority}); err != nil {
			return out, err
		}
	}
	for _, offset := range []*int32{in.StartOffsetDays, in.DueOffsetDays} {
		if offset != nil && (*offset < 0 || *offset > 3650) {
			return out, IssueFieldError{Field: "offsetDays", Code: "invalid_offset"}
		}
	}
	if in.StartOffsetDays != nil && in.DueOffsetDays != nil && *in.DueOffsetDays < *in.StartOffsetDays {
		return out, IssueFieldError{Field: "dueOffsetDays", Code: "before_start_date"}
	}
	if _, err := m.boundWorkflow(ctx, project, out.TypeKey, false); err != nil {
		return out, IssueFieldError{Field: "type", Code: "invalid_type"}
	}
	if in.Description != nil {
		if err := richtext.Validate(*in.Description); err != nil {
			return out, IssueFieldError{Field: "description", Code: "invalid_document"}
		}
		if err := richtext.StripReadOnly(in.Description); err != nil {
			return out, IssueFieldError{Field: "description", Code: "invalid_document"}
		}
		raw, err := json.Marshal(in.Description)
		if err != nil {
			return out, err
		}
		out.Description = raw
	}
	if in.AssigneeIds != nil {
		if err := m.validateAssignees(ctx, project, *in.AssigneeIds); err != nil {
			return out, err
		}
		out.AssigneeIds = *in.AssigneeIds
	}
	if in.LabelIds != nil {
		if err := m.validateLabels(ctx, project, *in.LabelIds); err != nil {
			return out, err
		}
		out.LabelIds = *in.LabelIds
	}
	if in.CustomFields != nil {
		if len(*in.CustomFields) > 50 {
			return out, IssueFieldError{Field: "customFields", Code: "too_many_values"}
		}
		raw, err := json.Marshal(in.CustomFields)
		if err != nil {
			return out, err
		}
		out.CustomFields = raw
	}
	return out, nil
}

// templateEvent announces a change to a project's templates or recurrence rules.
func templateEvent(ctx context.Context, q *tenantTx, actor uuid.UUID, meta AuditMeta, org uuid.UUID, project Project, action string) error {
	return recordEvent(ctx, q, actor, meta, org, action, "project", project.ID, nil)
}

func (s *Service) ListIssueTemplates(ctx context.Context, actor, org, project uuid.UUID, cursor *string, limit int32) (IssueTemplatePage, error) {
	after, err := pageStart(cursor, limit)
	if err != nil {
		return IssueTemplatePage{}, err
	}
	page := IssueTemplatePage{Items: []sqlcdb.IssueTemplate{}}
	err = s.inOrganization(ctx, actor, org, false, getOrganization, func(q *tenantTx, current Organization) error {
		m := issueMutation{q: q, actor: actor, org: org, policy: current.policy()}
		if _, err := m.templateProject(ctx, project, false); err != nil {
			return err
		}
		rows, err := q.ListIssueTemplates(ctx, sqlcdb.ListIssueTemplatesParams{OrgID: org, ProjectID: project, AfterID: after, PageSize: limit + 1})
		if err != nil {
			return err
		}
		if len(rows) > int(limit) {
			rows = rows[:limit]
			page.NextCursor = encodeCursor(rows[limit-1].ID)
		}
		if len(rows) != 0 {
			page.Items = rows
		}
		return nil
	})
	return page, err
}

func (s *Service) GetIssueTemplate(ctx context.Context, actor, org, project, id uuid.UUID) (sqlcdb.IssueTemplate, error) {
	var row sqlcdb.IssueTemplate
	err := s.inOrganization(ctx, actor, org, false, getOrganization, func(q *tenantTx, current Organization) error {
		m := issueMutation{q: q, actor: actor, org: org, policy: current.policy()}
		if _, err := m.templateProject(ctx, project, false); err != nil {
			return err
		}
		var err error
		row, err = m.template(ctx, project, id, false)
		return err
	})
	return row, err
}

func (s *Service) CreateIssueTemplate(ctx context.Context, actor, org, project uuid.UUID, meta AuditMeta, in api.IssueTemplateInput) (sqlcdb.IssueTemplate, error) {
	var row sqlcdb.IssueTemplate
	err := s.inOrganization(ctx, actor, org, true, getOrganization, func(q *tenantTx, current Organization) error {
		m := issueMutation{q: q, actor: actor, org: org, policy: current.policy()}
		p, err := m.templateProject(ctx, project, true)
		if err != nil {
			return err
		}
		values, err := m.templateValues(ctx, project, in)
		if err != nil {
			return err
		}
		if row, err = q.CreateIssueTemplate(ctx, values); err != nil {
			return err
		}
		return templateEvent(ctx, q, actor, meta, org, p, "project.template_created")
	})
	return row, err
}

func (s *Service) UpdateIssueTemplate(ctx context.Context, actor, org, project, id uuid.UUID, meta AuditMeta, tag *string, in api.IssueTemplateInput) (sqlcdb.IssueTemplate, error) {
	var row sqlcdb.IssueTemplate
	err := s.inOrganization(ctx, actor, org, true, getOrganization, func(q *tenantTx, current Organization) error {
		m := issueMutation{q: q, actor: actor, org: org, policy: current.policy()}
		p, err := m.templateProject(ctx, project, true)
		if err != nil {
			return err
		}
		if row, err = m.template(ctx, project, id, true); err != nil {
			return err
		}
		if err := checkVersion(tag, row.Version); err != nil {
			return err
		}
		v, err := m.templateValues(ctx, project, in)
		if err != nil {
			return err
		}
		row, err = q.UpdateIssueTemplate(ctx, sqlcdb.UpdateIssueTemplateParams{OrgID: org, ID: id, Name: v.Name, TypeKey: v.TypeKey,
			Title: v.Title, Description: v.Description, Priority: v.Priority, AssigneeIds: v.AssigneeIds, LabelIds: v.LabelIds,
			CustomFields: v.CustomFields, StartOffsetDays: v.StartOffsetDays, DueOffsetDays: v.DueOffsetDays})
		if err != nil {
			return err
		}
		return templateEvent(ctx, q, actor, meta, org, p, "project.template_updated")
	})
	return row, err
}

func (s *Service) DeleteIssueTemplate(ctx context.Context, actor, org, project, id uuid.UUID, meta AuditMeta, tag *string) error {
	return s.inOrganization(ctx, actor, org, true, getOrganization, func(q *tenantTx, current Organization) error {
		m := issueMutation{q: q, actor: actor, org: org, policy: current.policy()}
		p, err := m.templateProject(ctx, project, true)
		if err != nil {
			return err
		}
		row, err := m.template(ctx, project, id, true)
		if err != nil {
			return err
		}
		if err := checkVersion(tag, row.Version); err != nil {
			return err
		}
		err = q.DeleteIssueTemplate(ctx, sqlcdb.DeleteIssueTemplateParams{OrgID: org, ID: id})
		var fk *pgconn.PgError
		if errors.As(err, &fk) && fk.Code == "23503" {
			return ErrTemplateInUse
		}
		if err != nil {
			return err
		}
		return templateEvent(ctx, q, actor, meta, org, p, "project.template_deleted")
	})
}

// applyTemplate fills the create request from a template of the target project. Values the
// caller sent win; nothing from the template skips the normal create validation.
func (m issueMutation) applyTemplate(ctx context.Context, input *IssueCreate) error {
	if input.TemplateID == nil {
		return nil
	}
	t, err := m.template(ctx, input.ProjectID, *input.TemplateID, false)
	if errors.Is(err, ErrNotFound) {
		return IssueFieldError{Field: "templateId", Code: "unknown_template"}
	} else if err != nil {
		return err
	}
	if input.TypeKey != nil && *input.TypeKey != t.TypeKey {
		return IssueFieldError{Field: "type", Code: "template_type_mismatch"}
	}
	input.TypeKey = &t.TypeKey
	c := &input.Changes
	if c.Title == nil && t.Title != "" {
		c.Title = &t.Title
	}
	if c.Priority == nil {
		c.Priority = &t.Priority
	}
	if c.Description == nil && t.Description != nil {
		var doc api.RichTextDoc
		if err := json.Unmarshal(t.Description, &doc); err != nil {
			return err
		}
		c.Description = &doc
	}
	if c.AssigneeIDs == nil && len(t.AssigneeIds) > 0 {
		c.AssigneeIDs = &t.AssigneeIds
	}
	if c.LabelIDs == nil && len(t.LabelIds) > 0 {
		c.LabelIDs = &t.LabelIds
	}
	if c.CustomFields == nil {
		var values api.IssueFieldValues
		if err := json.Unmarshal(t.CustomFields, &values); err != nil {
			return err
		}
		if len(values) > 0 {
			c.CustomFields = &values
		}
	}
	base := input.BaseDate
	if base.IsZero() {
		base = time.Now().UTC()
	}
	day := time.Date(base.Year(), base.Month(), base.Day(), 0, 0, 0, 0, time.UTC)
	if c.StartDate == nil && t.StartOffsetDays != nil {
		c.StartDate = &pgtype.Date{Time: day.AddDate(0, 0, int(*t.StartOffsetDays)), Valid: true}
	}
	if c.DueDate == nil && t.DueOffsetDays != nil {
		c.DueDate = &pgtype.Date{Time: day.AddDate(0, 0, int(*t.DueOffsetDays)), Valid: true}
	}
	return nil
}
