package tenancy

import (
	"cmp"
	"context"
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"slices"
	"strings"
	"time"
	"unicode/utf8"

	"schoty/internal/api"
	"schoty/internal/automation"
	"schoty/internal/db/sqlcdb"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
)

// Automation rules (V3-5, ADR 0043). Project administrators manage rules; a rule runs as
// the person who last published or enabled it, while they can still administer the project.

var (
	ErrAutomationInvalid     = errors.New("automation: the definition has problems")
	ErrAutomationUnpublished = errors.New("automation: publish the rule first")
	ErrAutomationSecrets     = errors.New("automation: webhooks need the instance master key")
	ErrAutomationRunState    = errors.New("automation: the run is not in a state that allows this")
)

// AutomationRule is a stored rule with its draft problems.
type AutomationRule struct {
	ID, ProjectID        uuid.UUID
	Name                 string
	Enabled              bool
	DisabledReason       *string
	Draft                automation.Definition
	DraftProblems        automation.Problems
	PublishedVersion     *int32
	Published            *automation.Definition
	OwnerID              *uuid.UUID
	RunAs                *uuid.UUID // the draft's; takes effect when published
	PublishedRunAs       *uuid.UUID // the published version's
	NextRunAt            *time.Time
	HasSecret            bool
	SkippedRuns          int64
	LastSkipReason       *string
	CreatedAt, UpdatedAt time.Time
	Version              int64
}

const ruleColumns = `r.id, r.project_id, r.name, r.enabled, r.disabled_reason, r.draft, r.published_version, v.definition, r.owner_id,
	r.next_run_at, r.webhook_secret IS NOT NULL, r.skipped_runs, r.last_skip_reason, r.created_at, r.updated_at, r.version, r.run_as, v.run_as`

const ruleFrom = ` FROM automation_rules r LEFT JOIN automation_rule_versions v
	ON (v.workspace_id, v.rule_id, v.number) = (r.workspace_id, r.id, r.published_version)`

func scanRule(row pgx.Row) (AutomationRule, error) {
	var r AutomationRule
	var draft, published []byte
	err := row.Scan(&r.ID, &r.ProjectID, &r.Name, &r.Enabled, &r.DisabledReason, &draft, &r.PublishedVersion, &published, &r.OwnerID,
		&r.NextRunAt, &r.HasSecret, &r.SkippedRuns, &r.LastSkipReason, &r.CreatedAt, &r.UpdatedAt, &r.Version, &r.RunAs, &r.PublishedRunAs)
	if errors.Is(err, pgx.ErrNoRows) {
		return r, ErrNotFound
	}
	if err != nil {
		return r, err
	}
	if err := json.Unmarshal(draft, &r.Draft); err != nil {
		return r, err
	}
	if published != nil {
		var p automation.Definition
		if err := json.Unmarshal(published, &p); err != nil {
			return r, err
		}
		r.Published = &p
	}
	return r, nil
}

// inAutomations runs fn in a project the actor administers.
func (s *Service) inAutomations(ctx context.Context, actor, workspace, project uuid.UUID, write bool, fn func(issueMutation, Project) error) error {
	return s.inWorkspace(ctx, actor, workspace, write, getWorkspace, func(q *tenantTx, current Workspace) error {
		m := issueMutation{q: q, actor: actor, workspace: workspace, policy: current.policy()}
		p, err := getProject(ctx, q, actor, workspace, project, current.policy())
		if err != nil {
			return err
		}
		if !p.Policy.CanAdminister() {
			return ErrNotFound // rules are not visible to others
		}
		if write && p.Policy.Archived {
			return ErrForbidden
		}
		return fn(m, p)
	})
}

func (m issueMutation) rule(ctx context.Context, project, id uuid.UUID, lock bool) (AutomationRule, error) {
	if lock {
		if _, err := m.q.tx.Exec(ctx, `SELECT 1 FROM automation_rules WHERE workspace_id = $1 AND project_id = $2 AND id = $3 FOR UPDATE`, m.workspace, project, id); err != nil {
			return AutomationRule{}, err
		}
	}
	r, err := scanRule(m.q.tx.QueryRow(ctx, `SELECT `+ruleColumns+ruleFrom+` WHERE r.workspace_id = $1 AND r.project_id = $2 AND r.id = $3`, m.workspace, project, id))
	if err != nil {
		return r, err
	}
	r.DraftProblems = m.checkDefinition(ctx, project, r.Draft)
	return r, nil
}

// checkDefinition validates structure and that every reference exists in the project.
func (m issueMutation) checkDefinition(ctx context.Context, project uuid.UUID, d automation.Definition) automation.Problems {
	if err := automation.Validate(d); err != nil {
		var p automation.Problems
		if errors.As(err, &p) {
			return p
		}
		return automation.Problems{{Message: err.Error()}}
	}
	var out automation.Problems
	for _, missing := range m.missingReferences(ctx, project, d) {
		out = append(out, automation.Problem{Message: "Not found in this project: " + missing + "."})
	}
	return out
}

// missingReferences lists references that do not resolve in the project, as kind:id.
func (m issueMutation) missingReferences(ctx context.Context, project uuid.UUID, d automation.Definition) []string {
	refs := d.Refs()
	var out []string
	check := func(kind string, ok bool, err error, id string) {
		if err != nil || !ok {
			out = append(out, kind+":"+id)
		}
	}
	for _, id := range compact(refs.Labels) {
		n, err := m.q.CountApplicableLabels(ctx, sqlcdb.CountApplicableLabelsParams{WorkspaceID: m.workspace, ProjectID: &project, LabelIds: []uuid.UUID{id}})
		check("label", n == 1, err, id.String())
	}
	for _, id := range compact(refs.Users) {
		member, err := m.q.GetWorkspaceMember(ctx, sqlcdb.GetWorkspaceMemberParams{WorkspaceID: m.workspace, UserID: id})
		check("user", err == nil && member.Active, nil, id.String())
	}
	exists := func(query string, args ...any) bool {
		var ok bool
		_ = m.q.tx.QueryRow(ctx, `SELECT EXISTS (`+query+`)`, args...).Scan(&ok)
		return ok
	}
	for _, id := range compact(refs.Milestones) {
		check("milestone", exists(`SELECT 1 FROM milestones WHERE workspace_id = $1 AND project_id = $2 AND id = $3`, m.workspace, project, id), nil, id.String())
	}
	for _, id := range compact(refs.Templates) {
		check("template", exists(`SELECT 1 FROM issue_templates WHERE workspace_id = $1 AND project_id = $2 AND id = $3`, m.workspace, project, id), nil, id.String())
	}
	// An agent step's profile is the workspace's and its pipeline the project's (QA A16-2).
	for _, id := range compact(refs.AgentProfiles) {
		check("agentProfile", exists(`SELECT 1 FROM agent_profiles WHERE workspace_id = $1 AND id = $2`, m.workspace, id), nil, id.String())
	}
	for _, id := range compact(refs.Pipelines) {
		check("pipeline", exists(`SELECT 1 FROM pipelines WHERE workspace_id = $1 AND project_id = $2 AND id = $3`, m.workspace, project, id), nil, id.String())
	}
	statuses := map[string]bool{}
	types := map[string]bool{}
	rows, err := m.q.tx.Query(ctx, `SELECT t.type_key, s.id FROM project_type_configs t
		LEFT JOIN workflow_versions v ON (v.workspace_id, v.workflow_id, v.version) = (t.workspace_id, t.workflow_id, t.workflow_version)
		LEFT JOIN LATERAL jsonb_to_recordset(v.definition->'statuses') AS s(id text) ON true
		WHERE t.workspace_id = $1 AND t.project_id = $2`, m.workspace, project)
	if err == nil {
		for rows.Next() {
			var typ string
			var status *string
			if rows.Scan(&typ, &status) == nil {
				types[typ] = true
				if status != nil {
					statuses[*status] = true
				}
			}
		}
		rows.Close()
	}
	for _, st := range slices.Compact(slices.Sorted(slices.Values(refs.Statuses))) {
		check("status", statuses[st], nil, st)
	}
	for _, t := range slices.Compact(slices.Sorted(slices.Values(refs.Types))) {
		check("type", types[t], nil, t)
	}
	return out
}

// checkRunAs accepts an active service identity of the workspace that can edit issues
// in the project (ADR 0044). The caller is a project administrator (inAutomations).
func (m issueMutation) checkRunAs(ctx context.Context, project uuid.UUID, runAs *uuid.UUID) error {
	if runAs == nil {
		return nil
	}
	invalid := IssueFieldError{Field: "runAs", Code: "invalid_service_identity"}
	var active bool
	err := m.q.tx.QueryRow(ctx, `SELECT s.disabled_at IS NULL AND u.status = 'active' FROM service_identities s JOIN users u ON u.id = s.user_id
		WHERE s.workspace_id = $1 AND s.user_id = $2`, m.workspace, *runAs).Scan(&active)
	if errors.Is(err, pgx.ErrNoRows) || err == nil && !active {
		return invalid
	} else if err != nil {
		return err
	}
	// A plugin's identity acts only through its own token (ADR 0053).
	if managed, err := pluginIdentity(ctx, m.q, m.workspace, *runAs); err != nil || managed {
		return cmp.Or(err, error(invalid))
	}
	if ok, err := canEditIssuesAs(ctx, m.q, *runAs, m.workspace, project); err != nil || !ok {
		if err == nil {
			err = IssueFieldError{Field: "runAs", Code: "no_project_access"}
		}
		return err
	}
	return nil
}

// canEditIssuesAs reports whether user may create and edit issues in the project.
func canEditIssuesAs(ctx context.Context, q *tenantTx, user, workspace, project uuid.UUID) (bool, error) {
	o, err := getWorkspace(ctx, q, user, workspace)
	if errors.Is(err, ErrNotFound) {
		return false, nil
	} else if err != nil {
		return false, err
	}
	p, err := getProject(ctx, q, user, workspace, project, o.policy())
	if errors.Is(err, ErrNotFound) || errors.Is(err, ErrForbidden) {
		return false, nil
	} else if err != nil {
		return false, err
	}
	return p.Policy.CanMutateIssues(), nil
}

func compact(ids []uuid.UUID) []uuid.UUID {
	out := slices.Clone(ids)
	slices.SortFunc(out, func(a, b uuid.UUID) int { return strings.Compare(a.String(), b.String()) })
	return slices.Compact(out)
}

func automationEvent(ctx context.Context, q *tenantTx, actor uuid.UUID, meta AuditMeta, workspace, project uuid.UUID) error {
	return recordEvent(ctx, q, actor, meta, workspace, "project.automations_changed", "project", project, nil)
}

func validRuleName(name string) (string, error) {
	n := strings.TrimSpace(name)
	if n == "" || utf8.RuneCountInString(n) > 100 || strings.ContainsRune(n, 0) {
		return n, IssueFieldError{Field: "name", Code: "invalid_name"}
	}
	return n, nil
}

// draftJSON accepts any structurally parseable draft (editors save work in progress),
// bounded in size.
func draftJSON(d automation.Definition) ([]byte, error) {
	raw, err := json.Marshal(d)
	if err != nil || len(raw) > 256<<10 || len(d.Nodes) > automation.MaxNodes || len(d.Edges) > automation.MaxEdges {
		return nil, IssueFieldError{Field: "draft", Code: "too_large"}
	}
	if d.SchemaVersion != automation.SchemaVersion {
		return nil, IssueFieldError{Field: "draft", Code: "unsupported_schema"}
	}
	return raw, nil
}

func (s *Service) ListAutomations(ctx context.Context, actor, workspace, project uuid.UUID) ([]AutomationRule, error) {
	out := []AutomationRule{}
	err := s.inAutomations(ctx, actor, workspace, project, false, func(m issueMutation, _ Project) error {
		rows, err := m.q.tx.Query(ctx, `SELECT `+ruleColumns+ruleFrom+` WHERE r.workspace_id = $1 AND r.project_id = $2 ORDER BY r.name, r.id LIMIT 500`, workspace, project)
		if err != nil {
			return err
		}
		list, err := pgx.CollectRows(rows, func(r pgx.CollectableRow) (AutomationRule, error) { return scanRule(r) })
		if err != nil {
			return err
		}
		for i := range list {
			list[i].DraftProblems = m.checkDefinition(ctx, project, list[i].Draft)
		}
		out = list
		return nil
	})
	return out, err
}

func (s *Service) GetAutomation(ctx context.Context, actor, workspace, project, id uuid.UUID) (AutomationRule, error) {
	var out AutomationRule
	err := s.inAutomations(ctx, actor, workspace, project, false, func(m issueMutation, _ Project) error {
		var err error
		out, err = m.rule(ctx, project, id, false)
		return err
	})
	return out, err
}

func (s *Service) CreateAutomation(ctx context.Context, actor, workspace, project uuid.UUID, meta AuditMeta, name string, draft automation.Definition, runAs *uuid.UUID) (AutomationRule, error) {
	name, err := validRuleName(name)
	if err != nil {
		return AutomationRule{}, err
	}
	raw, err := draftJSON(draft)
	if err != nil {
		return AutomationRule{}, err
	}
	if err := lineText("name", name, ""); err != nil {
		return AutomationRule{}, err
	}
	var out AutomationRule
	err = s.inAutomations(ctx, actor, workspace, project, true, func(m issueMutation, _ Project) error {
		if err := m.checkRunAs(ctx, project, runAs); err != nil {
			return err
		}
		var id uuid.UUID
		if err := m.q.tx.QueryRow(ctx, `INSERT INTO automation_rules (workspace_id, project_id, name, draft, run_as) VALUES ($1, $2, $3, $4, $5) RETURNING id`,
			workspace, project, name, raw, runAs).Scan(&id); err != nil {
			return err
		}
		if err := gitAudit(ctx, m.q, actor, meta, workspace, "automation.created", "automation_rule", id, map[string]any{"name": name}); err != nil {
			return err
		}
		if out, err = m.rule(ctx, project, id, false); err != nil {
			return err
		}
		return automationEvent(ctx, m.q, actor, meta, workspace, project)
	})
	return out, err
}

func (s *Service) UpdateAutomation(ctx context.Context, actor, workspace, project, id uuid.UUID, meta AuditMeta, tag *string, name string, draft automation.Definition, runAs *uuid.UUID) (AutomationRule, error) {
	name, err := validRuleName(name)
	if err != nil {
		return AutomationRule{}, err
	}
	raw, err := draftJSON(draft)
	if err != nil {
		return AutomationRule{}, err
	}
	var out AutomationRule
	err = s.inAutomations(ctx, actor, workspace, project, true, func(m issueMutation, _ Project) error {
		current, err := m.rule(ctx, project, id, true)
		if err != nil {
			return err
		}
		if err := checkVersion(tag, current.Version); err != nil {
			return err
		}
		if err := lineText("name", name, current.Name); err != nil {
			return err
		}
		if (runAs == nil) != (current.RunAs == nil) || runAs != nil && *runAs != *current.RunAs {
			if err := m.checkRunAs(ctx, project, runAs); err != nil {
				return err
			}
			if err := gitAudit(ctx, m.q, actor, meta, workspace, "automation.run_as_changed", "automation_rule", id, map[string]any{"runAs": runAs}); err != nil {
				return err
			}
		}
		if _, err := m.q.tx.Exec(ctx, `UPDATE automation_rules SET name = $3, draft = $4, run_as = $5, updated_at = now(), version = version + 1
			WHERE workspace_id = $1 AND id = $2`, workspace, id, name, raw, runAs); err != nil {
			return err
		}
		if out, err = m.rule(ctx, project, id, false); err != nil {
			return err
		}
		return automationEvent(ctx, m.q, actor, meta, workspace, project)
	})
	return out, err
}

func (s *Service) DeleteAutomation(ctx context.Context, actor, workspace, project, id uuid.UUID, meta AuditMeta, tag *string) error {
	return s.inAutomations(ctx, actor, workspace, project, true, func(m issueMutation, _ Project) error {
		current, err := m.rule(ctx, project, id, true)
		if err != nil {
			return err
		}
		if err := checkVersion(tag, current.Version); err != nil {
			return err
		}
		if _, err := m.q.tx.Exec(ctx, `DELETE FROM automation_rules WHERE workspace_id = $1 AND id = $2`, workspace, id); err != nil {
			return err
		}
		if err := gitAudit(ctx, m.q, actor, meta, workspace, "automation.deleted", "automation_rule", id, nil); err != nil {
			return err
		}
		return automationEvent(ctx, m.q, actor, meta, workspace, project)
	})
}

// nextScheduled is the first occurrence of a schedule trigger after now.
func nextScheduled(d automation.Definition, now time.Time) (*time.Time, error) {
	if d.Trigger.Type != automation.Schedule || d.Trigger.Schedule == nil {
		return nil, nil
	}
	rule, err := d.Trigger.Schedule.Rule()
	if err != nil {
		return nil, err
	}
	_, at := upcoming(rule, now)
	return at, nil
}

// PublishAutomation stores the draft, with its runAs, as a new immutable version. The
// publisher becomes the rule's owner.
func (s *Service) PublishAutomation(ctx context.Context, actor, workspace, project, id uuid.UUID, meta AuditMeta, tag *string) (AutomationRule, error) {
	var out AutomationRule
	err := s.inAutomations(ctx, actor, workspace, project, true, func(m issueMutation, _ Project) error {
		current, err := m.rule(ctx, project, id, true)
		if err != nil {
			return err
		}
		if err := checkVersion(tag, current.Version); err != nil {
			return err
		}
		if len(current.DraftProblems) > 0 {
			return current.DraftProblems
		}
		for _, node := range current.Draft.Nodes {
			if node.Action != nil && node.Action.Type == automation.ActionWebhook && s.selfWebhook(node.Action.URL) {
				return automation.Problems{{NodeID: node.ID, Message: "a rule cannot send webhooks to this server"}}
			}
		}
		if needsSecret(current.Draft) && s.git == nil {
			return ErrAutomationSecrets
		}
		next := int32(1)
		if current.PublishedVersion != nil {
			next = *current.PublishedVersion + 1
		}
		if err := m.checkRunAs(ctx, project, current.RunAs); err != nil {
			return err
		}
		raw, _ := json.Marshal(current.Draft)
		if _, err := m.q.tx.Exec(ctx, `INSERT INTO automation_rule_versions (workspace_id, rule_id, number, definition, published_by, run_as) VALUES ($1, $2, $3, $4, $5, $6)`,
			workspace, id, next, raw, actor, current.RunAs); err != nil {
			return err
		}
		at, err := nextScheduled(current.Draft, time.Now())
		if err != nil {
			return err
		}
		if _, err := m.q.tx.Exec(ctx, `UPDATE automation_rules SET published_version = $3, trigger_type = $4, owner_id = $5, next_run_at = $6,
			disabled_reason = CASE WHEN enabled THEN NULL ELSE disabled_reason END, updated_at = now(), version = version + 1
			WHERE workspace_id = $1 AND id = $2`, workspace, id, next, current.Draft.Trigger.Type, actor, at); err != nil {
			return err
		}
		if needsSecret(current.Draft) && !current.HasSecret {
			if _, err := s.rotateSecret(ctx, m, id); err != nil {
				return err
			}
		}
		if err := gitAudit(ctx, m.q, actor, meta, workspace, "automation.published", "automation_rule", id, map[string]any{"version": next, "runAs": current.RunAs}); err != nil {
			return err
		}
		if out, err = m.rule(ctx, project, id, false); err != nil {
			return err
		}
		return automationEvent(ctx, m.q, actor, meta, workspace, project)
	})
	return out, err
}

func needsSecret(d automation.Definition) bool {
	if d.Trigger.Type == automation.Webhook {
		return true
	}
	return slices.ContainsFunc(d.Nodes, func(n automation.Node) bool { return n.Action != nil && n.Action.Type == automation.ActionWebhook })
}

// SetAutomationState enables (as the caller) or disables the published version.
func (s *Service) SetAutomationState(ctx context.Context, actor, workspace, project, id uuid.UUID, meta AuditMeta, tag *string, enabled bool) (AutomationRule, error) {
	var out AutomationRule
	err := s.inAutomations(ctx, actor, workspace, project, true, func(m issueMutation, _ Project) error {
		current, err := m.rule(ctx, project, id, true)
		if err != nil {
			return err
		}
		if err := checkVersion(tag, current.Version); err != nil {
			return err
		}
		if enabled && current.PublishedVersion == nil {
			return ErrAutomationUnpublished
		}
		var at *time.Time
		if enabled {
			if err := m.checkRunAs(ctx, project, current.PublishedRunAs); err != nil {
				return err
			}
			if at, err = nextScheduled(*current.Published, time.Now()); err != nil {
				return err
			}
		}
		if _, err := m.q.tx.Exec(ctx, `UPDATE automation_rules SET enabled = $3, owner_id = CASE WHEN $3 THEN $4 ELSE owner_id END,
			disabled_reason = CASE WHEN $3 THEN NULL ELSE 'manual' END, next_run_at = $5, updated_at = now(), version = version + 1
			WHERE workspace_id = $1 AND id = $2`, workspace, id, enabled, actor, at); err != nil {
			return err
		}
		action := "automation.disabled"
		if enabled {
			action = "automation.enabled"
		}
		if err := gitAudit(ctx, m.q, actor, meta, workspace, action, "automation_rule", id, nil); err != nil {
			return err
		}
		if out, err = m.rule(ctx, project, id, false); err != nil {
			return err
		}
		return automationEvent(ctx, m.q, actor, meta, workspace, project)
	})
	return out, err
}

func secretAAD(workspace, id uuid.UUID) string {
	return "automation-secret:" + workspace.String() + ":" + id.String()
}

func (s *Service) rotateSecret(ctx context.Context, m issueMutation, id uuid.UUID) (string, error) {
	if s.git == nil {
		return "", ErrAutomationSecrets
	}
	raw := make([]byte, 32)
	_, _ = rand.Read(raw)
	secret := hex.EncodeToString(raw)
	sealed, err := s.git.seal([]byte(secret), secretAAD(m.workspace, id))
	if err != nil {
		return "", err
	}
	_, err = m.q.tx.Exec(ctx, `UPDATE automation_rules SET webhook_secret = $3, updated_at = now(), version = version + 1 WHERE workspace_id = $1 AND id = $2`, m.workspace, id, sealed)
	return secret, err
}

// RotateAutomationSecret replaces the rule's webhook signing secret and returns it once.
func (s *Service) RotateAutomationSecret(ctx context.Context, actor, workspace, project, id uuid.UUID, meta AuditMeta) (string, error) {
	var secret string
	err := s.inAutomations(ctx, actor, workspace, project, true, func(m issueMutation, _ Project) error {
		if _, err := m.rule(ctx, project, id, true); err != nil {
			return err
		}
		var err error
		if secret, err = s.rotateSecret(ctx, m, id); err != nil {
			return err
		}
		return gitAudit(ctx, m.q, actor, meta, workspace, "automation.secret_rotated", "automation_rule", id, nil)
	})
	return secret, err
}

func (s *Service) ruleSecret(workspace, id uuid.UUID, sealed []byte) ([]byte, error) {
	if s.git == nil || sealed == nil {
		return nil, ErrAutomationSecrets
	}
	return s.git.open(sealed, secretAAD(workspace, id))
}

type AutomationVersion struct {
	Number      int32
	Definition  automation.Definition
	PublishedBy uuid.UUID
	PublishedAt time.Time
}

func (s *Service) ListAutomationVersions(ctx context.Context, actor, workspace, project, id uuid.UUID) ([]AutomationVersion, error) {
	out := []AutomationVersion{}
	err := s.inAutomations(ctx, actor, workspace, project, false, func(m issueMutation, _ Project) error {
		if _, err := m.rule(ctx, project, id, false); err != nil {
			return err
		}
		rows, err := m.q.tx.Query(ctx, `SELECT number, definition, published_by, published_at FROM automation_rule_versions
			WHERE workspace_id = $1 AND rule_id = $2 ORDER BY number DESC LIMIT 100`, workspace, id)
		if err != nil {
			return err
		}
		out, err = pgx.CollectRows(rows, func(r pgx.CollectableRow) (AutomationVersion, error) {
			var v AutomationVersion
			var raw []byte
			if err := r.Scan(&v.Number, &raw, &v.PublishedBy, &v.PublishedAt); err != nil {
				return v, err
			}
			return v, json.Unmarshal(raw, &v.Definition)
		})
		return err
	})
	return out, err
}

// ImportAutomation creates a disabled rule from an export and reports unresolved references.
func (s *Service) ImportAutomation(ctx context.Context, actor, workspace, project uuid.UUID, meta AuditMeta, name string, d automation.Definition) (AutomationRule, []string, error) {
	if err := automation.Validate(d); err != nil {
		var p automation.Problems
		if errors.As(err, &p) {
			return AutomationRule{}, nil, p
		}
		return AutomationRule{}, nil, IssueFieldError{Field: "definition", Code: "unsupported_schema"}
	}
	name, err := validRuleName(name)
	if err != nil {
		return AutomationRule{}, nil, err
	}
	// Imported beside a rule of the same name, it is the copy (P19-009).
	if err := s.inAutomations(ctx, actor, workspace, project, false, func(m issueMutation, _ Project) error {
		rows, err := m.q.tx.Query(ctx, `SELECT lower(name) FROM automation_rules WHERE workspace_id = $1 AND project_id = $2`, workspace, project)
		if err != nil {
			return err
		}
		taken, err := pgx.CollectRows(rows, pgx.RowTo[string])
		name = copyName(name, taken)
		return err
	}); err != nil {
		return AutomationRule{}, nil, err
	}
	rule, err := s.CreateAutomation(ctx, actor, workspace, project, meta, name, d, nil)
	if err != nil {
		return rule, nil, err
	}
	var missing []string
	err = s.inAutomations(ctx, actor, workspace, project, false, func(m issueMutation, _ Project) error {
		missing = m.missingReferences(ctx, project, d)
		return nil
	})
	if missing == nil {
		missing = []string{}
	}
	return rule, missing, err
}

// copyName is name, or "name (copy)", "name (copy 2)" and so on while a lower-case name in taken has it; at most 100 characters.
func copyName(name string, taken []string) string {
	free := name
	for n := 1; slices.Contains(taken, strings.ToLower(free)); n++ {
		suffix := " (copy)"
		if n > 1 {
			suffix = fmt.Sprintf(" (copy %d)", n)
		}
		free = strings.TrimSpace(truncate(name, 100-len(suffix))) + suffix
	}
	return free
}

// DryRunStep is what one step would do.
type DryRunStep struct{ NodeID, Type, Outcome, Description string }

// DryRunAutomation walks the graph against an issue the caller can read. Conditions see
// the issue as it is now; actions are validated and described, never applied.
func (s *Service) DryRunAutomation(ctx context.Context, actor, workspace, project, id uuid.UUID, issueID *uuid.UUID, published bool) (automation.Problems, []DryRunStep, error) {
	var problems automation.Problems
	steps := []DryRunStep{}
	err := s.inAutomations(ctx, actor, workspace, project, false, func(m issueMutation, _ Project) error {
		rule, err := m.rule(ctx, project, id, false)
		if err != nil {
			return err
		}
		d := rule.Draft
		problems = rule.DraftProblems
		if published {
			if rule.Published == nil {
				return ErrAutomationUnpublished
			}
			d, problems = *rule.Published, m.checkDefinition(ctx, project, *rule.Published)
		}
		if len(problems) > 0 {
			return nil
		}
		var snap *issueSnapshot
		if issueID != nil {
			row, p, err := m.readIssue(ctx, *issueID)
			if err != nil {
				return err
			}
			if p.ID != project {
				return IssueFieldError{Field: "issueId", Code: "other_project"}
			}
			sn, err := m.snapshot(ctx, row, p)
			if err != nil {
				return err
			}
			snap = &sn
		} else if d.Trigger.IssueScoped() {
			return IssueFieldError{Field: "issueId", Code: "required"}
		}
		finished, started := map[string]string{}, map[string]bool{}
		for range automation.MaxNodes {
			ready := automation.Ready(d, finished, started)
			if len(ready) == 0 {
				break
			}
			for _, nodeID := range ready {
				node, _ := d.Node(nodeID)
				started[nodeID] = true
				step := DryRunStep{NodeID: nodeID, Type: node.Type}
				switch node.Type {
				case "condition":
					if snap == nil {
						step.Outcome, step.Description = "would_fail", "No issue to test."
						break
					}
					ok := automation.Evaluate(*node.Condition, snap.Issue)
					step.Outcome = fmt.Sprint(ok)
					step.Description = "The condition is " + step.Outcome + " for " + snap.Key + "."
					finished[nodeID] = step.Outcome
				case "delay":
					step.Outcome, step.Description = "would_wait", "Would wait "+delayText(node.DelaySeconds)+"."
					finished[nodeID] = "done"
				default:
					desc, err := m.describeAction(ctx, project, *node.Action, snap)
					if err != nil {
						step.Outcome, step.Description = "would_fail", desc+" It would fail: "+describeFailure(err)
						break
					}
					step.Outcome, step.Description = "would_run", desc
					finished[nodeID] = "done"
				}
				steps = append(steps, step)
			}
		}
		return nil
	})
	return problems, steps, err
}

// delayText is a delay as the rule's form shows it: "2 hours", "90 minutes", "1 day".
func delayText(seconds int) string {
	count, unit := seconds, "second"
	switch {
	case seconds%86400 == 0:
		count, unit = seconds/86400, "day"
	case seconds%3600 == 0:
		count, unit = seconds/3600, "hour"
	case seconds%60 == 0:
		count, unit = seconds/60, "minute"
	}
	if count != 1 {
		unit += "s"
	}
	return fmt.Sprintf("%d %s", count, unit)
}

// unexpectedFailure is describeFailure's text for an error it does not know; the caller logs the error.
const unexpectedFailure = "unexpected error."

// describeFailure says why a step failed, in words fit for the run history: never the facts a workflow rule read.
func describeFailure(err error) string {
	var field IssueFieldError
	var rules TransitionRuleError
	switch {
	case errors.As(err, &field):
		return "invalid " + field.Field + " (" + field.Code + ")."
	case errors.As(err, &rules) && len(rules.Rules) > 0 && errors.Is(err, ErrTransitionValidator):
		return "the issue does not meet the transition's rules (" + ruleKinds(rules.Rules) + ")."
	case errors.As(err, &rules) && len(rules.Rules) > 0:
		return "the transition's condition is not met (" + ruleKinds(rules.Rules) + ")."
	case errors.Is(err, ErrTransitionValidator):
		return "the issue does not meet the transition's rules."
	case errors.Is(err, ErrTransitionWarning):
		return "the issue has open blockers, which a rule cannot acknowledge."
	case errors.Is(err, ErrTransitionUnavailable):
		return "no transition leads there from the current status."
	case errors.Is(err, ErrNotFound), errors.Is(err, ErrForbidden):
		return "not allowed or not found."
	case errors.Is(err, ErrBudgetExceeded):
		return "a budget would be exceeded."
	case errors.Is(err, ErrAgentRunActive):
		return "the issue already has an unfinished run of this pipeline by this agent."
	case errors.Is(err, ErrBudgetCurrency):
		return "a budget that applies is in another currency than the run."
	}
	return unexpectedFailure
}

func ruleKinds(kinds []api.WorkflowRuleKind) string {
	names := make([]string, len(kinds))
	for i, kind := range kinds {
		names[i] = string(kind)
	}
	return strings.Join(names, ", ")
}
