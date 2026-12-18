package tenancy

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"slices"
	"strconv"
	"strings"

	"schoty/internal/api"
	"schoty/internal/customfield"
	"schoty/internal/db/sqlcdb"
	flow "schoty/internal/workflow"

	"github.com/google/uuid"
)

const workflowPublicationLimit = 1000

type workflowPublication struct {
	preview  api.WorkflowPreview
	bindings []sqlcdb.ListWorkflowBindingsRow
	issues   []sqlcdb.ListWorkflowIssuesRow
	mappings map[string]string
	boards   []sqlcdb.ColumnStatusMapping
	disabled map[string]bool
}

func (s *Service) PreviewWorkflowPublication(ctx context.Context, actor, workspace, id uuid.UUID, tag *string, input api.WorkflowMappings) (api.WorkflowPreview, error) {
	var preview api.WorkflowPreview
	err := s.inManagedWorkspace(ctx, actor, workspace, false, func(q *tenantTx, _ Workspace) error {
		row, err := checkedWorkflow(ctx, q, workspace, id, tag)
		if err != nil {
			return err
		}
		plan, err := planWorkflowPublication(ctx, q, row, input.Mappings, input.DisableBoardMappings)
		preview = plan.preview
		return err
	})
	return preview, err
}

func (s *Service) PublishWorkflow(ctx context.Context, actor, workspace, id uuid.UUID, meta AuditMeta, tag *string, key string, input api.WorkflowPublish) (api.Workflow, error) {
	request := struct {
		ID    uuid.UUID
		Tag   *string
		Input api.WorkflowPublish
	}{id, tag, input}
	return s.writeWorkflow(ctx, actor, workspace, meta, "workflow.published", key, request, nil, func(q *tenantTx) (sqlcdb.Workflow, error) {
		row, err := checkedWorkflow(ctx, q, workspace, id, tag)
		if err != nil {
			return row, err
		}
		plan, err := planWorkflowPublication(ctx, q, row, input.Mappings, input.DisableBoardMappings)
		if err != nil {
			return row, err
		}
		if input.PreviewToken != plan.preview.PreviewToken {
			return row, ErrWorkflowPreview
		}
		if len(plan.preview.MissingMappings) > 0 || len(plan.preview.MissingBoardMappings) > 0 {
			return row, ErrWorkflowMapping
		}
		if len(plan.preview.IncompatibleBindings) > 0 {
			return row, ErrWorkflowBinding
		}
		version := row.LatestVersion + 1
		if err := q.CreateWorkflowVersion(ctx, sqlcdb.CreateWorkflowVersionParams{WorkspaceID: workspace, WorkflowID: id, Version: version, Definition: row.Draft}); err != nil {
			return row, err
		}
		projects := map[uuid.UUID][]string{}
		for _, binding := range plan.bindings {
			_, err := q.SetBindingWorkflow(ctx, sqlcdb.SetBindingWorkflowParams{WorkspaceID: workspace, ProjectID: binding.ProjectID,
				TypeKey: binding.TypeKey, WorkflowID: &id, WorkflowVersion: &version})
			if err != nil {
				return row, err
			}
			projects[binding.ProjectID] = append(projects[binding.ProjectID], binding.TypeKey)
		}
		for _, issue := range plan.issues {
			status := issue.Status
			if target, ok := plan.mappings[status]; ok {
				status = target
			}
			if err := updateWorkflowIssue(ctx, q, actor, workspace, issue.ID, meta, status); err != nil {
				return row, err
			}
		}
		if err := applyBoardMappings(ctx, q, actor, workspace, meta, plan); err != nil {
			return row, err
		}
		for project, types := range projects {
			slices.Sort(types)
			if _, err := recordWorkflowProject(ctx, q, actor, workspace, project, meta, map[string]any{"typeKeys": types,
				"workflowId": id, "workflowVersion": version, "reason": "workflow_published"}); err != nil {
				return row, err
			}
		}
		open, err := openAfterPublication(ctx, q, row)
		if err != nil {
			return row, err
		}
		if open != row.OpenTransitions {
			if err := gitAudit(ctx, q, actor, meta, workspace, "workflow.settings_updated", "workflow", id,
				map[string]any{"openTransitions": false, "reason": "rules_published"}); err != nil {
				return row, err
			}
		}
		return q.FinishWorkflowPublication(ctx, sqlcdb.FinishWorkflowPublicationParams{WorkspaceID: workspace, ID: id, LatestVersion: version,
			OpenTransitions: open})
	})
}

// openAfterPublication is the workflow's open-transitions setting once its draft is published (ADR 0097): a version
// that brings the workflow's first rules turns open transitions off, since a rule guards only its own from→to pair.
// When the previous version already had rules, the setting is the owner's explicit choice and is kept.
func openAfterPublication(ctx context.Context, q *tenantTx, row sqlcdb.Workflow) (bool, error) {
	if !row.OpenTransitions {
		return false, nil
	}
	var draft api.WorkflowDefinition
	if err := json.Unmarshal(row.Draft, &draft); err != nil {
		return false, err
	}
	if !flow.HasRules(draft) {
		return true, nil
	}
	if row.LatestVersion == 0 {
		return false, nil
	}
	previous, err := loadWorkflowVersion(ctx, q, row.WorkspaceID, row.ID, row.LatestVersion)
	return flow.HasRules(previous), err
}

func planWorkflowPublication(ctx context.Context, q *tenantTx, row sqlcdb.Workflow, mappings []api.WorkflowStatusMapping, disable *[]string) (workflowPublication, error) {
	plan := workflowPublication{preview: api.WorkflowPreview{
		RemovedStatuses: []api.WorkflowStatusImpact{}, ChangedRequiredFields: []uuid.UUID{},
		IncompatibleBindings: []api.FieldBindingLocation{}, MissingMappings: []string{},
		BoardMappings: []api.WorkflowStatusImpact{}, MissingBoardMappings: []string{},
	}, mappings: map[string]string{}, disabled: map[string]bool{}}
	if len(row.Draft) == 0 {
		return plan, ErrWorkflowDraft
	}
	var candidate api.WorkflowDefinition
	if err := json.Unmarshal(row.Draft, &candidate); err != nil {
		return plan, err
	}

	bindings, err := q.ListWorkflowBindings(ctx, sqlcdb.ListWorkflowBindingsParams{WorkspaceID: row.WorkspaceID, WorkflowID: &row.ID})
	if err != nil {
		return plan, err
	}
	issues, err := q.ListWorkflowIssues(ctx, sqlcdb.ListWorkflowIssuesParams{WorkspaceID: row.WorkspaceID, WorkflowID: &row.ID})
	if err != nil {
		return plan, err
	}
	if len(bindings) > workflowPublicationLimit || len(issues) > workflowPublicationLimit {
		return plan, ErrConfigLimit
	}
	plan.bindings, plan.issues = bindings, issues
	plan.preview.BindingCount, plan.preview.IssueCount = int32(len(bindings)), int32(len(issues))
	old := map[int64]api.WorkflowDefinition{}
	if row.LatestVersion > 0 {
		previous, err := loadWorkflowVersion(ctx, q, row.WorkspaceID, row.ID, row.LatestVersion)
		if err != nil {
			return plan, err
		}
		old[row.LatestVersion] = previous
		plan.preview.ChangedRequiredFields = changedWorkflowRequirements(previous, candidate)
	} else {
		plan.preview.ChangedRequiredFields = changedWorkflowRequirements(api.WorkflowDefinition{}, candidate)
	}
	m := issueMutation{q: q, workspace: row.WorkspaceID}
	for _, binding := range bindings {
		version := *binding.WorkflowVersion
		if _, exists := old[version]; !exists {
			def, err := loadWorkflowVersion(ctx, q, row.WorkspaceID, row.ID, version)
			if err != nil {
				return plan, err
			}
			old[version] = def
		}
		rules, err := m.fieldRules(ctx, binding.ProjectID, binding.TypeKey)
		if err != nil {
			return plan, err
		}
		if !workflowCompatible(candidate, rules) {
			plan.preview.IncompatibleBindings = append(plan.preview.IncompatibleBindings, api.FieldBindingLocation{ProjectId: binding.ProjectID, Type: binding.TypeKey})
		}
	}
	removed := map[string]int32{}
	for _, previous := range old {
		for _, status := range previous.Statuses {
			if _, ok := flow.Status(candidate, status.Id); !ok {
				removed[status.Id] = 0
			}
		}
	}
	for _, issue := range issues {
		if _, ok := flow.Status(candidate, issue.Status); !ok {
			removed[issue.Status]++
		}
	}
	if len(mappings) > 50 {
		return plan, ErrWorkflowMapping
	}
	for _, mapping := range mappings {
		_, gone := removed[mapping.From]
		_, valid := flow.Status(candidate, mapping.To)
		if !gone || !valid || plan.mappings[mapping.From] != "" {
			return plan, ErrWorkflowMapping
		}
		plan.mappings[mapping.From] = mapping.To
	}
	if err := planBoardMappings(ctx, q, row, candidate, removed, disable, &plan); err != nil {
		return plan, err
	}
	statusIDs := make([]string, 0, len(removed))
	for status := range removed {
		statusIDs = append(statusIDs, status)
	}
	slices.Sort(statusIDs)
	for _, status := range statusIDs {
		plan.preview.RemovedStatuses = append(plan.preview.RemovedStatuses, api.WorkflowStatusImpact{Status: status, Count: removed[status]})
		if removed[status] > 0 && plan.mappings[status] == "" {
			plan.preview.MissingMappings = append(plan.preview.MissingMappings, status)
		}
	}
	snapshot, err := json.Marshal(struct {
		Workspace, ID uuid.UUID
		Revision      int64
		Bindings      []sqlcdb.ListWorkflowBindingsRow
		Issues        []sqlcdb.ListWorkflowIssuesRow
		Mappings      map[string]string
		Boards        []sqlcdb.ColumnStatusMapping
		Disabled      map[string]bool
		Preview       api.WorkflowPreview
	}{row.WorkspaceID, row.ID, row.Revision, bindings, issues, plan.mappings, plan.boards, plan.disabled, plan.preview})
	if err != nil {
		return plan, err
	}
	digest := sha256.Sum256(snapshot)
	plan.preview.PreviewToken = hex.EncodeToString(digest[:])
	return plan, nil
}

func changedWorkflowRequirements(previous, proposed api.WorkflowDefinition) []uuid.UUID {
	type requirement struct{ transition, field uuid.UUID }
	requirements := func(def api.WorkflowDefinition) map[requirement]bool {
		fields := map[requirement]bool{}
		for _, edge := range def.Transitions {
			flow.Visit(edge.Validator, func(rule *api.WorkflowRule) {
				if rule.Kind == "field-required" {
					fields[requirement{edge.Id, *rule.FieldId}] = true
				}
			})
		}
		return fields
	}
	before, after := requirements(previous), requirements(proposed)
	changed := map[uuid.UUID]bool{}
	for requirement := range before {
		if !after[requirement] {
			changed[requirement.field] = true
		}
	}
	for requirement := range after {
		if !before[requirement] {
			changed[requirement.field] = true
		}
	}
	ids := make([]uuid.UUID, 0, len(changed))
	for id := range changed {
		ids = append(ids, id)
	}
	slices.SortFunc(ids, func(a, b uuid.UUID) int { return strings.Compare(a.String(), b.String()) })
	return ids
}

func workflowCompatible(def api.WorkflowDefinition, fields map[uuid.UUID]issueFieldRule) bool {
	compatible := true
	eachWorkflowRule(def, func(rule *api.WorkflowRule) {
		if !compatible || rule.FieldId == nil {
			return
		}
		field, ok := fields[*rule.FieldId]
		if !ok {
			compatible = false
			return
		}
		if rule.Value != nil {
			_, err := customfield.Value(field.definition, *rule.Value, nil)
			compatible = err == nil
		}
	})
	return compatible
}

func validateWorkflowFieldChange(ctx context.Context, q *tenantTx, workspace, field uuid.UUID, proposed api.FieldDefinitionInput) error {
	bindings, err := q.ListBindingsForField(ctx, sqlcdb.ListBindingsForFieldParams{WorkspaceID: workspace, FieldID: field})
	if err != nil {
		return err
	}
	if len(bindings) > workflowPublicationLimit {
		return ErrConfigLimit
	}
	for _, binding := range bindings {
		config, err := q.GetProjectIssueStatus(ctx, sqlcdb.GetProjectIssueStatusParams{
			WorkspaceID: workspace, ProjectID: binding.ProjectID, TypeKey: binding.TypeKey,
		})
		if err != nil {
			return err
		}
		if config.WorkflowID == nil {
			continue
		}
		def, err := loadWorkflowVersion(ctx, q, workspace, *config.WorkflowID, *config.WorkflowVersion)
		if err != nil {
			return err
		}
		compatible := true
		eachWorkflowRule(def, func(rule *api.WorkflowRule) {
			if !compatible || rule.FieldId == nil || *rule.FieldId != field {
				return
			}
			compatible = proposed.Active
			if compatible && rule.Value != nil {
				_, err := customfield.Value(proposed, *rule.Value, nil)
				compatible = err == nil
			}
		})
		if !compatible {
			return WorkflowBindingError{fmt.Sprintf("A rule of %s, used by issue type %s, needs this field as it is now. Change that rule and publish the workflow first.",
				workflowName(ctx, q, workspace, *config.WorkflowID), binding.TypeKey)}
		}
	}
	return nil
}

func updateWorkflowIssue(ctx context.Context, q *tenantTx, actor, workspace, id uuid.UUID, meta AuditMeta, status string) error {
	row, err := q.SetIssueWorkflowStatus(ctx, sqlcdb.SetIssueWorkflowStatusParams{WorkspaceID: workspace, ID: id, Status: status})
	if err != nil {
		return err
	}
	return record(ctx, q, actor, meta, workspace, "issue.updated", "issue", id, row.Version)
}

func recordWorkflowProject(ctx context.Context, q *tenantTx, actor, workspace, project uuid.UUID, meta AuditMeta, details map[string]any) (int64, error) {
	version, err := q.BumpProjectVersion(ctx, sqlcdb.BumpProjectVersionParams{WorkspaceID: workspace, ID: project})
	if err != nil {
		return 0, err
	}
	return version, recordDetails(ctx, q, actor, meta, workspace, "project.updated", "project", project, &version, details)
}

// checkBoundStatuses refuses a binding that would leave issues in a status of a closed workflow that the person
// binding could not have put them in under its rules in this project (ADR 0121): the binding keeps every issue's
// status, and a later move between two bindings of this version counts the issue's approvals as given. A binding
// that changes nothing, a workflow with open transitions, and workspace owners and admins (who set open
// transitions themselves) are not checked. Approvals count as none: they were given under another workflow.
func (m issueMutation) checkBoundStatuses(ctx context.Context, p Project, config sqlcdb.GetProjectIssueStatusRow, def api.WorkflowDefinition,
	input api.WorkflowBinding, rows []sqlcdb.ListBindingIssuesRow,
) error {
	if p.Policy.Workspace.CanManage() || config.WorkflowID != nil && *config.WorkflowID == input.WorkflowId && *config.WorkflowVersion == input.Version {
		return nil
	}
	open, err := m.q.GetWorkflowOpenTransitions(ctx, sqlcdb.GetWorkflowOpenTransitionsParams{WorkspaceID: m.workspace, ID: input.WorkflowId})
	if err != nil || open {
		return err
	}
	refused := BindingStatusError{}
	for _, row := range rows {
		if row.Status == def.InitialStatus {
			continue
		}
		issue, err := m.q.GetIssue(ctx, sqlcdb.GetIssueParams{WorkspaceID: m.workspace, ID: row.ID})
		if err != nil {
			return err
		}
		reached, kinds, err := m.reaches(ctx, issue, p, def, false)
		if err != nil {
			return err
		}
		if reached {
			continue
		}
		refused.Issues = append(refused.Issues, p.Key+"-"+strconv.FormatInt(issue.Number, 10))
		for _, kind := range kinds {
			if !slices.Contains(refused.Rules, kind) {
				refused.Rules = append(refused.Rules, kind)
			}
		}
	}
	if len(refused.Issues) > 0 {
		return refused
	}
	return nil
}

func (s *Service) BindProjectWorkflow(ctx context.Context, actor, workspace, project uuid.UUID, meta AuditMeta, typeKey string, tag *string, input api.WorkflowBinding) (api.ProjectIssueType, int64, error) {
	var result api.ProjectIssueType
	var version int64
	err := s.inProject(ctx, actor, workspace, project, true, func(q *tenantTx, p Project) error {
		if !p.Policy.CanAdminister() || p.Policy.Archived {
			return ErrForbidden
		}
		if err := checkVersion(tag, p.Version); err != nil {
			return err
		}
		config, err := q.GetProjectIssueStatus(ctx, sqlcdb.GetProjectIssueStatusParams{WorkspaceID: workspace, ProjectID: project, TypeKey: typeKey})
		if err != nil {
			return missingIssue(err)
		}
		def, err := loadWorkflowVersion(ctx, q, workspace, input.WorkflowId, input.Version)
		if err != nil {
			return err
		}
		m := issueMutation{q: q, workspace: workspace, actor: actor}
		fields, err := m.fieldRules(ctx, project, typeKey)
		if err != nil {
			return err
		}
		if !workflowCompatible(def, fields) {
			return WorkflowBindingError{fmt.Sprintf("A rule of %s needs a field that is not turned on for this type, or a value the field does not allow.",
				workflowName(ctx, q, workspace, input.WorkflowId))}
		}
		current, err := m.boundWorkflow(ctx, project, typeKey, true)
		if err != nil {
			return err
		}
		rows, err := q.ListBindingIssues(ctx, sqlcdb.ListBindingIssuesParams{WorkspaceID: workspace, ProjectID: project, TypeKey: typeKey})
		if err != nil {
			return err
		}
		if len(rows) > workflowPublicationLimit {
			return ErrConfigLimit
		}
		for _, row := range rows {
			prev, found := flow.Status(current, row.Status)
			next, legal := flow.Status(def, row.Status)
			if !found || !legal || prev.Category != next.Category {
				return WorkflowBindingError{fmt.Sprintf("Issues of this type are in the status %q, which %s does not have in the same category. Add that status to the workflow, or move those issues first.",
					row.Status, workflowName(ctx, q, workspace, input.WorkflowId))}
			}
		}
		if err := m.checkBoundStatuses(ctx, p, config, def, input, rows); err != nil {
			return err
		}
		if _, err := q.SetBindingWorkflow(ctx, sqlcdb.SetBindingWorkflowParams{WorkspaceID: workspace, ProjectID: project, TypeKey: typeKey,
			WorkflowID: &input.WorkflowId, WorkflowVersion: &input.Version}); err != nil {
			return err
		}
		// The default board follows the type's new statuses (ADR 0083).
		if err := q.MapDefaultBoard(ctx, sqlcdb.MapDefaultBoardParams{WorkspaceID: workspace, ProjectID: project, TypeKey: typeKey}); err != nil {
			return err
		}
		for _, row := range rows {
			if err := updateWorkflowIssue(ctx, q, actor, workspace, row.ID, meta, row.Status); err != nil {
				return err
			}
		}
		t, err := q.GetWorkspaceIssueType(ctx, sqlcdb.GetWorkspaceIssueTypeParams{WorkspaceID: workspace, Key: typeKey})
		if err != nil {
			return err
		}
		bindings, err := q.ListTypeFieldBindings(ctx, sqlcdb.ListTypeFieldBindingsParams{WorkspaceID: workspace, ProjectID: project, TypeKey: &typeKey})
		if err != nil {
			return err
		}
		result, err = projectTypeValue(ctx, q, t, config.Active, bindings, true)
		if err != nil {
			return err
		}
		result.Workflow = &input
		// The audit record names what was bound, and what was bound before (nil: the built-in workflow).
		version, err = recordWorkflowProject(ctx, q, actor, workspace, project, meta, map[string]any{"typeKey": typeKey,
			"workflowId": input.WorkflowId, "workflowVersion": input.Version,
			"previousWorkflowId": config.WorkflowID, "previousWorkflowVersion": config.WorkflowVersion})
		return err
	})
	return result, version, err
}

// planBoardMappings finds board column mappings on this workflow's bindings
// whose status the candidate removes. Each needs an issue status mapping
// (re-point) or an explicit disable; disable takes precedence.
func planBoardMappings(ctx context.Context, q *tenantTx, row sqlcdb.Workflow, candidate api.WorkflowDefinition,
	removed map[string]int32, disable *[]string, plan *workflowPublication,
) error {
	if disable != nil {
		if len(*disable) > 50 {
			return ErrWorkflowMapping
		}
		for _, status := range *disable {
			if _, gone := removed[status]; !gone || plan.disabled[status] {
				return ErrWorkflowMapping
			}
			plan.disabled[status] = true
		}
	}
	rows, err := q.ListWorkflowBoardMappings(ctx, sqlcdb.ListWorkflowBoardMappingsParams{WorkspaceID: row.WorkspaceID, WorkflowID: row.ID})
	if err != nil {
		return err
	}
	counts := map[string]int32{}
	for _, mapping := range rows {
		if _, ok := flow.Status(candidate, mapping.Status); ok {
			continue
		}
		plan.boards = append(plan.boards, mapping)
		counts[mapping.Status]++
	}
	if len(plan.boards) > workflowPublicationLimit {
		return ErrConfigLimit
	}
	statuses := make([]string, 0, len(counts))
	for status := range counts {
		statuses = append(statuses, status)
	}
	slices.Sort(statuses)
	for _, status := range statuses {
		plan.preview.BoardMappings = append(plan.preview.BoardMappings, api.WorkflowStatusImpact{Status: status, Count: counts[status]})
		if !plan.disabled[status] && plan.mappings[status] == "" {
			plan.preview.MissingBoardMappings = append(plan.preview.MissingBoardMappings, status)
		}
	}
	return nil
}

func applyBoardMappings(ctx context.Context, q *tenantTx, actor, workspace uuid.UUID, meta AuditMeta, plan workflowPublication) error {
	views := map[uuid.UUID]bool{}
	for _, mapping := range plan.boards {
		views[mapping.ViewID] = true
		if target := plan.mappings[mapping.Status]; target != "" && !plan.disabled[mapping.Status] {
			changed, err := q.RepointColumnMapping(ctx, sqlcdb.RepointColumnMappingParams{WorkspaceID: workspace, ViewID: mapping.ViewID,
				ProjectID: mapping.ProjectID, TypeKey: mapping.TypeKey, Source: mapping.Status, Target: target})
			if err != nil {
				return err
			}
			if changed == 1 {
				continue
			}
		}
		if err := q.DeleteColumnMapping(ctx, sqlcdb.DeleteColumnMappingParams{WorkspaceID: workspace, ViewID: mapping.ViewID,
			ProjectID: mapping.ProjectID, TypeKey: mapping.TypeKey, Status: mapping.Status}); err != nil {
			return err
		}
	}
	for view := range views {
		row, err := q.BumpViewVersion(ctx, sqlcdb.BumpViewVersionParams{WorkspaceID: workspace, ID: view})
		if err != nil {
			return err
		}
		if err := record(ctx, q, actor, meta, workspace, "view.updated", "view", view, row.Version); err != nil {
			return err
		}
	}
	return nil
}
