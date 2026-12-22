package tenancy

import (
	"context"
	"encoding/json"
	"errors"
	"strings"
	"time"
	"unicode/utf8"

	"schoty/internal/access"
	"schoty/internal/api"
	"schoty/internal/db/sqlcdb"
	"schoty/internal/plaintext"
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
	p, err := getProject(ctx, m.q, m.actor, m.workspace, id, m.policy)
	if err != nil {
		return p, err
	}
	if manage && (!p.Policy.CanAdminister() || p.Policy.Archived) || !p.Policy.CanMutateIssues() {
		return p, ErrForbidden
	}
	return p, nil
}

// readTemplateProject authorizes reading a project's templates and recurrence rules: the
// people who may use them (managers and contributors) read them in an archived project too,
// which is read-only, not hidden (QA A03-2).
func (m issueMutation) readTemplateProject(ctx context.Context, id uuid.UUID) (Project, error) {
	p, err := getProject(ctx, m.q, m.actor, m.workspace, id, m.policy)
	if err != nil {
		return p, err
	}
	if role := p.Policy.EffectiveRole(); role != access.Manager && role != access.Contributor {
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
	row, err := get(ctx, sqlcdb.GetIssueTemplateParams{WorkspaceID: m.workspace, ID: id})
	if errors.Is(err, pgx.ErrNoRows) || err == nil && row.ProjectID != project {
		return row, ErrNotFound
	}
	return row, err
}

// templateValues validates a template as far as it can without an issue: the type is
// bound to the project and references are currently valid. Use revalidates everything.
// templateValues checks a template; stored is the template it replaces, zero for a new one.
// References of its description the writer cannot read are kept (ADR 0064).
func (m issueMutation) templateValues(ctx context.Context, project uuid.UUID, in api.IssueTemplateInput, stored sqlcdb.IssueTemplate) (sqlcdb.CreateIssueTemplateParams, error) {
	out := sqlcdb.CreateIssueTemplateParams{WorkspaceID: m.workspace, ProjectID: project, TypeKey: string(in.Type), Priority: "none",
		AssigneeIds: []uuid.UUID{}, LabelIds: []uuid.UUID{}, CustomFields: []byte("[]"), CreatedBy: m.actor,
		StartOffsetDays: in.StartOffsetDays, DueOffsetDays: in.DueOffsetDays}
	out.Name = strings.TrimSpace(in.Name)
	if out.Name == "" || strings.ContainsRune(out.Name, 0) || utf8.RuneCountInString(out.Name) > 100 {
		return out, IssueFieldError{Field: "name", Code: "invalid_name"}
	}
	if err := lineText("name", out.Name, stored.Name); err != nil {
		return out, err
	}
	if in.Title != nil {
		out.Title = strings.TrimSpace(*in.Title)
		if utf8.RuneCountInString(out.Title) > maxTitle {
			return out, IssueFieldError{Field: "title", Code: "invalid_title", Message: "Enter a title of at most 500 characters."}
		}
		if out.Title != "" {
			if err := lineText("title", out.Title, stored.Title); err != nil {
				return out, err
			}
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
			return out, invalidDocument("description", err)
		}
		richtext.Canonicalize(in.Description)
		_, err := m.rewriteDocument(ctx, sqlcdb.Issue{ProjectID: project}, in.Description, true, true, nil)
		if errors.Is(err, richtext.ErrDocument) {
			return out, invalidDocument("description", err)
		}
		if err != nil {
			return out, err
		}
		hidden, err := m.hiddenReferences(ctx, sqlcdb.Issue{ProjectID: project}, stored.Description, true)
		if err != nil {
			return out, err
		}
		restoreHidden(in.Description, hidden)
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

// readTemplate is a template description as the caller reads it: issue references resolved
// like an issue's, the ones the caller cannot read replaced (ADR 0064).
func (m issueMutation) readTemplate(ctx context.Context, issue sqlcdb.Issue, raw []byte, cache map[richtext.Reference]documentReference) (api.RichTextDoc, error) {
	var doc api.RichTextDoc
	if err := json.Unmarshal(raw, &doc); err != nil {
		return doc, err
	}
	_, err := m.rewriteDocument(ctx, issue, &doc, false, true, cache)
	return doc, err
}

// projectTemplate replaces a template row's description with what the caller reads; cache
// as for rewriteDocument.
func (m issueMutation) projectTemplate(ctx context.Context, row *sqlcdb.IssueTemplate, cache map[richtext.Reference]documentReference) error {
	if row.Description == nil {
		return nil
	}
	doc, err := m.readTemplate(ctx, sqlcdb.Issue{ProjectID: row.ProjectID}, row.Description, cache)
	if err != nil {
		return err
	}
	row.Description, err = json.Marshal(doc)
	return err
}

// templateEvent announces a change to a project's templates or recurrence rules.
func templateEvent(ctx context.Context, q *tenantTx, actor uuid.UUID, meta AuditMeta, workspace uuid.UUID, project Project, action string) error {
	return recordEvent(ctx, q, actor, meta, workspace, action, "project", project.ID, nil)
}

func (s *Service) ListIssueTemplates(ctx context.Context, actor, workspace, project uuid.UUID, cursor *string, limit int32) (IssueTemplatePage, error) {
	after, err := pageStart(cursor, limit)
	if err != nil {
		return IssueTemplatePage{}, err
	}
	page := IssueTemplatePage{Items: []sqlcdb.IssueTemplate{}}
	err = s.inWorkspace(ctx, actor, workspace, false, getWorkspace, func(q *tenantTx, current Workspace) error {
		m := issueMutation{q: q, actor: actor, workspace: workspace, policy: current.policy()}
		if _, err := m.readTemplateProject(ctx, project); err != nil {
			return err
		}
		rows, err := q.ListIssueTemplates(ctx, sqlcdb.ListIssueTemplatesParams{WorkspaceID: workspace, ProjectID: project, AfterID: after, PageSize: limit + 1})
		if err != nil {
			return err
		}
		if len(rows) > int(limit) {
			rows = rows[:limit]
			page.NextCursor = encodeCursor(rows[limit-1].ID)
		}
		cache := map[richtext.Reference]documentReference{}
		for i := range rows {
			if err := m.projectTemplate(ctx, &rows[i], cache); err != nil {
				return err
			}
		}
		if len(rows) != 0 {
			page.Items = rows
		}
		return nil
	})
	return page, err
}

func (s *Service) GetIssueTemplate(ctx context.Context, actor, workspace, project, id uuid.UUID) (sqlcdb.IssueTemplate, error) {
	var row sqlcdb.IssueTemplate
	err := s.inWorkspace(ctx, actor, workspace, false, getWorkspace, func(q *tenantTx, current Workspace) error {
		m := issueMutation{q: q, actor: actor, workspace: workspace, policy: current.policy()}
		if _, err := m.readTemplateProject(ctx, project); err != nil {
			return err
		}
		var err error
		if row, err = m.template(ctx, project, id, false); err != nil {
			return err
		}
		return m.projectTemplate(ctx, &row, nil)
	})
	return row, err
}

// templateNameFree refuses a second template of a project with the same name, in any letter case (P19-009).
func templateNameFree(ctx context.Context, q *tenantTx, workspace, project, id uuid.UUID, name string) error {
	return checkNameFree(ctx, q, "template", `SELECT FROM issue_templates WHERE workspace_id = $1 AND project_id = $2 AND lower(name) = lower($3) AND id <> $4`, workspace, project, name, id)
}

func (s *Service) CreateIssueTemplate(ctx context.Context, actor, workspace, project uuid.UUID, meta AuditMeta, in api.IssueTemplateInput) (sqlcdb.IssueTemplate, error) {
	var row sqlcdb.IssueTemplate
	err := s.inWorkspace(ctx, actor, workspace, true, getWorkspace, func(q *tenantTx, current Workspace) error {
		m := issueMutation{q: q, actor: actor, workspace: workspace, policy: current.policy()}
		p, err := m.templateProject(ctx, project, true)
		if err != nil {
			return err
		}
		values, err := m.templateValues(ctx, project, in, sqlcdb.IssueTemplate{})
		if err != nil {
			return err
		}
		if err := templateNameFree(ctx, q, workspace, project, uuid.Nil, values.Name); err != nil {
			return err
		}
		if row, err = q.CreateIssueTemplate(ctx, values); err != nil {
			return err
		}
		if err := templateEvent(ctx, q, actor, meta, workspace, p, "project.template_created"); err != nil {
			return err
		}
		return m.projectTemplate(ctx, &row, nil)
	})
	return row, err
}

func (s *Service) UpdateIssueTemplate(ctx context.Context, actor, workspace, project, id uuid.UUID, meta AuditMeta, tag *string, in api.IssueTemplateInput) (sqlcdb.IssueTemplate, error) {
	var row sqlcdb.IssueTemplate
	err := s.inWorkspace(ctx, actor, workspace, true, getWorkspace, func(q *tenantTx, current Workspace) error {
		m := issueMutation{q: q, actor: actor, workspace: workspace, policy: current.policy()}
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
		v, err := m.templateValues(ctx, project, in, row)
		if err != nil {
			return err
		}
		if !strings.EqualFold(v.Name, row.Name) { // names that were already double stay until renamed
			if err := templateNameFree(ctx, q, workspace, project, id, v.Name); err != nil {
				return err
			}
		}
		row, err = q.UpdateIssueTemplate(ctx, sqlcdb.UpdateIssueTemplateParams{WorkspaceID: workspace, ID: id, Name: v.Name, TypeKey: v.TypeKey,
			Title: v.Title, Description: v.Description, Priority: v.Priority, AssigneeIds: v.AssigneeIds, LabelIds: v.LabelIds,
			CustomFields: v.CustomFields, StartOffsetDays: v.StartOffsetDays, DueOffsetDays: v.DueOffsetDays})
		if err != nil {
			return err
		}
		if err := templateEvent(ctx, q, actor, meta, workspace, p, "project.template_updated"); err != nil {
			return err
		}
		return m.projectTemplate(ctx, &row, nil)
	})
	return row, err
}

func (s *Service) DeleteIssueTemplate(ctx context.Context, actor, workspace, project, id uuid.UUID, meta AuditMeta, tag *string) error {
	return s.inWorkspace(ctx, actor, workspace, true, getWorkspace, func(q *tenantTx, current Workspace) error {
		m := issueMutation{q: q, actor: actor, workspace: workspace, policy: current.policy()}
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
		err = q.DeleteIssueTemplate(ctx, sqlcdb.DeleteIssueTemplateParams{WorkspaceID: workspace, ID: id})
		var fk *pgconn.PgError
		if errors.As(err, &fk) && fk.Code == "23503" {
			return ErrTemplateInUse
		}
		if err != nil {
			return err
		}
		return templateEvent(ctx, q, actor, meta, workspace, p, "project.template_deleted")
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
		// A title stored before the rule for titles still makes issues (ADR 0172).
		title := plaintext.Clean(t.Title)
		c.Title = &title
	}
	if c.Priority == nil {
		c.Priority = &t.Priority
	}
	if c.Description == nil && t.Description != nil {
		// The creator gets the template as they would read it; what they cannot read is kept.
		issue := sqlcdb.Issue{ProjectID: input.ProjectID}
		hidden, err := m.hiddenReferences(ctx, issue, t.Description, true)
		if err != nil {
			return err
		}
		doc, err := m.readTemplate(ctx, issue, t.Description, nil)
		if err != nil {
			return err
		}
		c.Description, input.hidden = &doc, hidden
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
	if c.StartDate == nil && !input.NoStartDate && t.StartOffsetDays != nil {
		c.StartDate = &pgtype.Date{Time: day.AddDate(0, 0, int(*t.StartOffsetDays)), Valid: true}
	}
	if c.DueDate == nil && !input.NoDueDate && t.DueOffsetDays != nil {
		c.DueDate = &pgtype.Date{Time: day.AddDate(0, 0, int(*t.DueOffsetDays)), Valid: true}
	}
	return nil
}
