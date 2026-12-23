package tenancy

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"strings"

	"schoty/internal/api"
	"schoty/internal/customfield"
	"schoty/internal/db/sqlcdb"
	flow "schoty/internal/workflow"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
)

var (
	ErrWorkflowDraft            = errors.New("workflow draft conflict")
	ErrWorkflowPreview          = errors.New("workflow preview is stale")
	ErrWorkflowMapping          = errors.New("workflow migration mapping required or invalid")
	ErrWorkflowBinding          = errors.New("workflow incompatible with the project/type binding")
	ErrTransitionUnavailable    = errors.New("workflow transition is unavailable")
	ErrTransitionValidator      = errors.New("workflow transition blocked by a validator")
	ErrTransitionWarning        = errors.New("workflow warnings require acknowledgment")
	ErrMoveStatusUnreachable    = errors.New("the destination workflow's rules do not let the issue arrive in its status")
	ErrBindingStatusUnreachable = errors.New("the workflow's rules do not let the person binding it put issues in their status")
)

// BindingStatusError names the issues (by key) whose status a workflow binding refused, and the kinds of the rules
// that failed on the way there (ADR 0121); never the facts those rules read.
type BindingStatusError struct {
	Issues []string
	Rules  []api.WorkflowRuleKind
}

func (e BindingStatusError) Error() string { return ErrBindingStatusUnreachable.Error() }
func (e BindingStatusError) Unwrap() error { return ErrBindingStatusUnreachable }

func workflowValue(row sqlcdb.Workflow) (api.Workflow, error) {
	result := api.Workflow{Id: row.ID, Name: row.Name, LatestVersion: row.LatestVersion, Revision: row.Revision, OpenTransitions: row.OpenTransitions}
	if len(row.Draft) > 0 {
		if err := json.Unmarshal(row.Draft, &result.Draft); err != nil {
			return result, err
		}
	}
	return result, nil
}

func loadWorkflowVersion(ctx context.Context, q *tenantTx, workspace, id uuid.UUID, version int64) (api.WorkflowDefinition, error) {
	var def api.WorkflowDefinition
	row, err := q.GetWorkflowVersion(ctx, sqlcdb.GetWorkflowVersionParams{WorkspaceID: workspace, WorkflowID: id, Version: version})
	if err != nil {
		return def, missingIssue(err)
	}
	return def, json.Unmarshal(row.Definition, &def)
}

func (s *Service) ListWorkflows(ctx context.Context, actor, workspace uuid.UUID, cursor *string, limit int32) (api.WorkflowPage, error) {
	page := api.WorkflowPage{Items: []api.Workflow{}}
	after, err := pageStart(cursor, limit)
	if err != nil {
		return page, err
	}
	err = s.inManagedWorkspace(ctx, actor, workspace, false, func(q *tenantTx, _ Workspace) error {
		rows, err := q.ListWorkflows(ctx, sqlcdb.ListWorkflowsParams{WorkspaceID: workspace, AfterID: after, PageSize: limit + 1})
		if err != nil {
			return err
		}
		if len(rows) > int(limit) {
			rows = rows[:limit]
			page.NextCursor = encodeCursor(rows[limit-1].ID)
		}
		for _, row := range rows {
			page.Items = append(page.Items, api.Workflow{Id: row.ID, Name: row.Name, Revision: row.Revision, LatestVersion: row.LatestVersion,
				OpenTransitions: row.OpenTransitions})
		}
		return nil
	})
	return page, err
}

func (s *Service) GetWorkflow(ctx context.Context, actor, workspace, id uuid.UUID) (api.Workflow, error) {
	var result api.Workflow
	err := s.inManagedWorkspace(ctx, actor, workspace, false, func(q *tenantTx, _ Workspace) error {
		row, err := q.GetWorkflow(ctx, sqlcdb.GetWorkflowParams{WorkspaceID: workspace, ID: id})
		if err != nil {
			return missingIssue(err)
		}
		result, err = workflowValue(row)
		return err
	})
	return result, err
}

func (s *Service) ListWorkflowVersions(ctx context.Context, actor, workspace, id uuid.UUID, after int64, limit int32) (api.WorkflowVersionPage, error) {
	page := api.WorkflowVersionPage{Items: []api.WorkflowVersion{}}
	if after < 0 || limit < 1 || limit > 100 {
		return page, ErrInvalidPage
	}
	err := s.inManagedWorkspace(ctx, actor, workspace, false, func(q *tenantTx, _ Workspace) error {
		if _, err := q.GetWorkflow(ctx, sqlcdb.GetWorkflowParams{WorkspaceID: workspace, ID: id}); err != nil {
			return missingIssue(err)
		}
		rows, err := q.ListWorkflowVersions(ctx, sqlcdb.ListWorkflowVersionsParams{WorkspaceID: workspace, WorkflowID: id, AfterVersion: after, PageSize: limit + 1})
		if err != nil {
			return err
		}
		if len(rows) > int(limit) {
			rows = rows[:limit]
			page.NextVersion = &rows[limit-1].Version
		}
		for _, row := range rows {
			value := api.WorkflowVersion{Version: row.Version}
			if err := json.Unmarshal(row.Definition, &value.Definition); err != nil {
				return err
			}
			page.Items = append(page.Items, value)
		}
		return nil
	})
	return page, err
}

func checkedWorkflow(ctx context.Context, q *tenantTx, workspace, id uuid.UUID, tag *string) (sqlcdb.Workflow, error) {
	row, err := q.GetWorkflow(ctx, sqlcdb.GetWorkflowParams{WorkspaceID: workspace, ID: id})
	if err != nil {
		return row, missingIssue(err)
	}
	return row, checkVersion(tag, row.Revision)
}

func (s *Service) CreateWorkflow(ctx context.Context, actor, workspace uuid.UUID, meta AuditMeta, key string, input api.WorkflowInput) (api.Workflow, error) {
	return s.writeWorkflow(ctx, actor, workspace, meta, "workflow.created", key, input, nil, func(q *tenantTx) (sqlcdb.Workflow, error) {
		raw, err := encodeWorkflowDraft(ctx, q, workspace, &input, nil)
		if err != nil {
			return sqlcdb.Workflow{}, err
		}
		if err := checkNameFree(ctx, q, "workflow", `SELECT FROM workflows WHERE workspace_id = $1 AND lower(name) = lower($2)`, workspace, input.Name); err != nil {
			return sqlcdb.Workflow{}, err
		}
		// Open transitions by default (ADR 0093), but not for a workflow that starts with rules (ADR 0097).
		return q.CreateWorkflow(ctx, sqlcdb.CreateWorkflowParams{WorkspaceID: workspace, Name: input.Name, Draft: raw,
			OpenTransitions: !flow.HasRules(input.Definition)})
	})
}

func (s *Service) UpdateWorkflowDraft(ctx context.Context, actor, workspace, id uuid.UUID, meta AuditMeta, tag *string, input api.WorkflowInput) (api.Workflow, error) {
	return s.writeWorkflow(ctx, actor, workspace, meta, "workflow.draft_updated", "", nil, nil, func(q *tenantTx) (sqlcdb.Workflow, error) {
		row, err := checkedWorkflow(ctx, q, workspace, id, tag)
		if err != nil {
			return row, err
		}
		if len(row.Draft) == 0 {
			return row, ErrWorkflowDraft
		}
		var draft api.WorkflowDefinition
		if err := json.Unmarshal(row.Draft, &draft); err != nil {
			return row, err
		}
		raw, err := encodeWorkflowDraft(ctx, q, workspace, &input, workflowNames(row.Name, draft))
		if err != nil {
			return row, err
		}
		if err := checkNameFree(ctx, q, "workflow", `SELECT FROM workflows WHERE workspace_id = $1 AND lower(name) = lower($2) AND id <> $3`, workspace, input.Name, id); err != nil {
			return row, err
		}
		return q.SaveWorkflowDraft(ctx, sqlcdb.SaveWorkflowDraftParams{WorkspaceID: workspace, ID: id, Name: input.Name, Draft: raw})
	})
}

func (s *Service) CloneWorkflowDraft(ctx context.Context, actor, workspace, id uuid.UUID, meta AuditMeta, tag *string, key string, input api.WorkflowClone) (api.Workflow, error) {
	request := struct {
		ID    uuid.UUID
		Tag   *string
		Input api.WorkflowClone
	}{id, tag, input}
	return s.writeWorkflow(ctx, actor, workspace, meta, "workflow.draft_cloned", key, request, nil, func(q *tenantTx) (sqlcdb.Workflow, error) {
		row, err := checkedWorkflow(ctx, q, workspace, id, tag)
		if err != nil {
			return row, err
		}
		if len(row.Draft) != 0 || row.LatestVersion == 0 {
			return row, ErrWorkflowDraft
		}
		version := row.LatestVersion
		if input.Version != nil {
			version = *input.Version
		}
		source, err := q.GetWorkflowVersion(ctx, sqlcdb.GetWorkflowVersionParams{WorkspaceID: workspace, WorkflowID: id, Version: version})
		if err != nil {
			return row, missingIssue(err)
		}
		return q.SaveWorkflowDraft(ctx, sqlcdb.SaveWorkflowDraftParams{WorkspaceID: workspace, ID: id, Name: row.Name, Draft: source.Definition})
	})
}

// DiscardWorkflowDraft drops the draft of a published workflow (ADR 0179); its versions and its name stay.
func (s *Service) DiscardWorkflowDraft(ctx context.Context, actor, workspace, id uuid.UUID, meta AuditMeta, tag *string) (api.Workflow, error) {
	return s.writeWorkflow(ctx, actor, workspace, meta, "workflow.draft_discarded", "", nil, nil, func(q *tenantTx) (sqlcdb.Workflow, error) {
		row, err := checkedWorkflow(ctx, q, workspace, id, tag)
		if err != nil {
			return row, err
		}
		if len(row.Draft) == 0 || row.LatestVersion == 0 {
			return row, ErrWorkflowDraft
		}
		return q.SaveWorkflowDraft(ctx, sqlcdb.SaveWorkflowDraftParams{WorkspaceID: workspace, ID: id, Name: row.Name})
	})
}

// UpdateWorkflowSettings changes settings that belong to the workflow rather than to a
// version, so they apply at once to every binding (ADR 0093).
func (s *Service) UpdateWorkflowSettings(ctx context.Context, actor, workspace, id uuid.UUID, meta AuditMeta, tag *string, input api.WorkflowSettings) (api.Workflow, error) {
	// The audit details name the old and new value (A07-2), like the automatic change on publication (ADR 0097).
	details := map[string]any{}
	return s.writeWorkflow(ctx, actor, workspace, meta, "workflow.settings_updated", "", nil, details, func(q *tenantTx) (sqlcdb.Workflow, error) {
		row, err := checkedWorkflow(ctx, q, workspace, id, tag)
		if err != nil {
			return row, err
		}
		details["openTransitions"], details["previousOpenTransitions"] = input.OpenTransitions, row.OpenTransitions
		return q.SetWorkflowOpenTransitions(ctx, sqlcdb.SetWorkflowOpenTransitionsParams{WorkspaceID: workspace, ID: id, OpenTransitions: input.OpenTransitions})
	})
}

// The workspace lock also serializes issue, grant, type and field changes.
// details, filled by change, become the audit record's details.
func (s *Service) writeWorkflow(ctx context.Context, actor, workspace uuid.UUID, meta AuditMeta, action, key string, request any,
	details map[string]any, change func(*tenantTx) (sqlcdb.Workflow, error)) (api.Workflow, error) {
	var result api.Workflow
	var digest [32]byte
	if request != nil {
		var err error
		digest, err = issueRequestDigest(key, request)
		if err != nil {
			return result, err
		}
	}
	err := s.inManagedWorkspace(ctx, actor, workspace, true, func(q *tenantTx, _ Workspace) error {
		if request != nil {
			receipt, err := q.FindWorkflowReceipt(ctx, sqlcdb.FindWorkflowReceiptParams{WorkspaceID: workspace, ActorID: actor, Operation: action, RequestKey: key})
			if err == nil {
				row, err := q.GetWorkflow(ctx, sqlcdb.GetWorkflowParams{WorkspaceID: workspace, ID: receipt.WorkflowID})
				if err != nil {
					return err
				}
				if row.Revision != receipt.Revision || !bytes.Equal(digest[:], receipt.Digest) {
					return ErrIssueIdempotency
				}
				result, err = workflowValue(row)
				return err
			}
			if !errors.Is(err, pgx.ErrNoRows) {
				return err
			}
		}
		row, err := change(q)
		if err != nil {
			return err
		}
		if request != nil {
			if err := q.SaveWorkflowReceipt(ctx, sqlcdb.SaveWorkflowReceiptParams{WorkspaceID: workspace, ActorID: actor, Operation: action,
				RequestKey: key, Digest: digest[:], WorkflowID: row.ID, Revision: row.Revision}); err != nil {
				return err
			}
		}
		if err := recordDetails(ctx, q, actor, meta, workspace, action, "workflow", row.ID, &row.Revision, details); err != nil {
			return err
		}
		result, err = workflowValue(row)
		return err
	})
	return result, err
}

func eachWorkflowRule(def api.WorkflowDefinition, visit func(*api.WorkflowRule)) {
	for _, edge := range def.Transitions {
		flow.Visit(edge.Condition, visit)
		flow.Visit(edge.Validator, visit)
	}
}

// workflowNames are the names a workflow shows: its own and its statuses' and transitions'.
func workflowNames(name string, def api.WorkflowDefinition) []string {
	names := []string{name}
	for _, status := range def.Statuses {
		names = append(names, status.Name)
	}
	for _, edge := range def.Transitions {
		names = append(names, edge.Name)
	}
	return names
}

// encodeWorkflowDraft checks a draft; stored are the names the workflow already has.
func encodeWorkflowDraft(ctx context.Context, q *tenantTx, workspace uuid.UUID, input *api.WorkflowInput, stored []string) ([]byte, error) {
	if err := flow.Validate(input); err != nil {
		return nil, err
	}
	if err := lineTexts("name", workflowNames(input.Name, input.Definition), stored); err != nil {
		return nil, err
	}
	// Pickers show a status by its name alone (P18-010).
	statuses := map[string]bool{}
	for _, status := range input.Definition.Statuses {
		name := strings.ToLower(strings.TrimSpace(status.Name))
		if statuses[name] {
			return nil, IssueFieldError{Field: "definition.statuses", Code: "duplicate",
				Message: "Two statuses are named “" + strings.TrimSpace(status.Name) + "”. Give each status a name of its own"}
		}
		statuses[name] = true
	}
	var ruleError error
	defs := map[uuid.UUID]api.FieldDefinitionInput{}
	eachWorkflowRule(input.Definition, func(rule *api.WorkflowRule) {
		if ruleError != nil || rule.FieldId == nil {
			return
		}
		id := *rule.FieldId
		def, ok := defs[id]
		if !ok {
			row, err := q.GetFieldDefinition(ctx, sqlcdb.GetFieldDefinitionParams{WorkspaceID: workspace, ID: id})
			if errors.Is(err, pgx.ErrNoRows) {
				ruleError = flow.ErrDefinition
				return
			}
			if err != nil {
				ruleError = err
				return
			}
			value, err := fieldDefinition(row)
			if err != nil {
				ruleError = err
				return
			}
			def = value.Definition
			defs[id] = def
		}
		if rule.Value != nil {
			if _, err := customfield.Value(def, *rule.Value, nil); err != nil {
				ruleError = flow.ErrDefinition
			}
		}
	})
	if ruleError != nil {
		return nil, ruleError
	}
	return json.Marshal(input.Definition)
}

func (m issueMutation) boundWorkflow(ctx context.Context, project uuid.UUID, typeKey string, allowInactive bool) (api.WorkflowDefinition, error) {
	def, _, err := m.boundFlow(ctx, project, typeKey, allowInactive)
	return def, err
}

// boundFlow is boundWorkflow with the workflow's open-transitions setting (ADR 0093). The
// built-in workflow of a type without a bound one always has open transitions.
func (m issueMutation) boundFlow(ctx context.Context, project uuid.UUID, typeKey string, allowInactive bool) (api.WorkflowDefinition, bool, error) {
	config, err := m.q.GetProjectIssueStatus(ctx, sqlcdb.GetProjectIssueStatusParams{WorkspaceID: m.workspace, ProjectID: project, TypeKey: typeKey})
	if errors.Is(err, pgx.ErrNoRows) || err == nil && !config.Active && !allowInactive {
		return api.WorkflowDefinition{}, false, ErrIssueWorkflow
	}
	if err != nil {
		return api.WorkflowDefinition{}, false, err
	}
	if config.WorkflowID == nil {
		return flow.Default(), true, nil
	}
	open, err := m.q.GetWorkflowOpenTransitions(ctx, sqlcdb.GetWorkflowOpenTransitionsParams{WorkspaceID: m.workspace, ID: *config.WorkflowID})
	if err != nil {
		return api.WorkflowDefinition{}, false, missingIssue(err)
	}
	def, err := loadWorkflowVersion(ctx, m.q, m.workspace, *config.WorkflowID, *config.WorkflowVersion)
	return def, open, err
}
