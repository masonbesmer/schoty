package tenancy

import (
	"cmp"
	"context"
	"errors"
	"regexp"
	"slices"
	"strings"
	"unicode/utf8"

	"schoty/internal/access"
	"schoty/internal/agentrun"
	"schoty/internal/api"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"
)

// Agent profiles (V4-3, ADR 0046). A profile describes the agent that acts as one service
// identity: display, capabilities, repositories, concurrency and whether runs need a start
// approval. Workspace owners and admins manage profiles; every member reads them.

var (
	ErrAgentProfileExists = errors.New("agent: the service identity already has a profile")
	ErrAgentProfileInUse  = errors.New("agent: the profile has runs")
)

var avatarColor = regexp.MustCompile(`^#[0-9a-f]{6}$`)

const agentProfileColumns = `p.id, p.service_identity_id, u.display_name, s.disabled_at IS NULL AND u.status = 'active', p.display_name, p.avatar_color,
	p.capabilities, p.harness, p.repository_ids, p.concurrency, p.start_approval, p.merge_policy, p.enabled, p.created_at, p.updated_at, p.version
	FROM agent_profiles p JOIN service_identities s ON (s.workspace_id, s.user_id) = (p.workspace_id, p.service_identity_id) JOIN users u ON u.id = p.service_identity_id`

func scanAgentProfile(row pgx.Row) (api.AgentProfile, error) {
	var p api.AgentProfile
	err := row.Scan(&p.Id, &p.ServiceIdentityId, &p.ServiceIdentityName, &p.ServiceIdentityActive, &p.DisplayName, &p.AvatarColor, &p.Capabilities,
		&p.Harness, &p.RepositoryIds, &p.Concurrency, &p.StartApproval, &p.MergePolicy, &p.Enabled, &p.CreatedAt, &p.UpdatedAt, &p.Version)
	if errors.Is(err, pgx.ErrNoRows) {
		err = ErrNotFound
	}
	return p, err
}

func getAgentProfile(ctx context.Context, q *tenantTx, workspace, id uuid.UUID, lock bool) (api.AgentProfile, error) {
	query := `SELECT ` + agentProfileColumns + ` WHERE p.workspace_id = $1 AND p.id = $2`
	if lock {
		query += ` FOR UPDATE OF p`
	}
	return scanAgentProfile(q.tx.QueryRow(ctx, query, workspace, id))
}

// HasAgentProfile reports whether an agent profile belongs to user in the workspace.
func (s *Service) HasAgentProfile(ctx context.Context, user, workspace uuid.UUID) (bool, error) {
	var ok bool
	err := s.inWorkspace(ctx, user, workspace, false, getWorkspace, func(q *tenantTx, _ Workspace) error {
		return q.tx.QueryRow(ctx, `SELECT EXISTS (SELECT FROM agent_profiles WHERE workspace_id = $1 AND service_identity_id = $2)`, workspace, user).Scan(&ok)
	})
	return ok, err
}

// agentProfileFields validates the editable fields of a profile; current is its stored name.
func (q *tenantTx) agentProfileFields(ctx context.Context, workspace uuid.UUID, p api.AgentProfile, current string) error {
	if n := utf8.RuneCountInString(strings.TrimSpace(p.DisplayName)); n < 1 || n > 100 || strings.ContainsRune(p.DisplayName, 0) {
		return IssueFieldError{Field: "displayName", Code: "invalid_name"}
	}
	if err := lineText("displayName", p.DisplayName, current); err != nil {
		return err
	}
	if !avatarColor.MatchString(p.AvatarColor) {
		return IssueFieldError{Field: "avatarColor", Code: "invalid"}
	}
	if len(p.Capabilities) > 20 {
		return IssueFieldError{Field: "capabilities", Code: "too_many"}
	}
	for i, c := range p.Capabilities {
		if !agentrun.ValidCapability(c) || slices.Contains(p.Capabilities[:i], c) {
			return IssueFieldError{Field: "capabilities", Code: "invalid"}
		}
	}
	if utf8.RuneCountInString(p.Harness) > 100 || strings.ContainsRune(p.Harness, 0) {
		return IssueFieldError{Field: "harness", Code: "too_long"}
	}
	if !p.MergePolicy.Valid() {
		return IssueFieldError{Field: "mergePolicy", Code: "invalid"}
	}
	if p.Concurrency < 1 || p.Concurrency > 10 {
		return IssueFieldError{Field: "concurrency", Code: "out_of_range"}
	}
	repos := compact(p.RepositoryIds)
	if len(repos) != len(p.RepositoryIds) || len(repos) > 50 {
		return IssueFieldError{Field: "repositoryIds", Code: "invalid"}
	}
	if len(repos) > 0 {
		var n int
		if err := q.tx.QueryRow(ctx, `SELECT count(*) FROM git_repositories WHERE workspace_id = $1 AND id = ANY($2)`, workspace, repos).Scan(&n); err != nil {
			return err
		}
		if n != len(repos) {
			return IssueFieldError{Field: "repositoryIds", Code: "not_found"}
		}
	}
	return nil
}

func (s *Service) ListAgentProfiles(ctx context.Context, actor, workspace uuid.UUID) ([]api.AgentProfile, error) {
	out := []api.AgentProfile{}
	err := s.inWorkspace(ctx, actor, workspace, false, getWorkspace, func(q *tenantTx, current Workspace) error {
		if current.policy().Role == access.Guest {
			return ErrForbidden // guests see agents only through the runs of projects they read
		}
		rows, err := q.tx.Query(ctx, `SELECT `+agentProfileColumns+` WHERE p.workspace_id = $1 ORDER BY p.display_name, p.id LIMIT 500`, workspace)
		if err != nil {
			return err
		}
		out, err = pgx.CollectRows(rows, func(r pgx.CollectableRow) (api.AgentProfile, error) { return scanAgentProfile(r) })
		return err
	})
	return out, err
}

func (s *Service) CreateAgentProfile(ctx context.Context, actor, workspace uuid.UUID, meta AuditMeta, in api.AgentProfileInput) (api.AgentProfile, error) {
	p := api.AgentProfile{DisplayName: strings.TrimSpace(in.DisplayName), AvatarColor: in.AvatarColor, Capabilities: in.Capabilities,
		Harness: deref(in.Harness), RepositoryIds: derefSlice(in.RepositoryIds), Concurrency: 1, StartApproval: true, MergePolicy: api.AgentMergePolicyManual, Enabled: true}
	if in.MergePolicy != nil {
		p.MergePolicy = *in.MergePolicy
	}
	if in.Concurrency != nil {
		p.Concurrency = *in.Concurrency
	}
	if in.StartApproval != nil {
		p.StartApproval = *in.StartApproval
	}
	if in.Enabled != nil {
		p.Enabled = *in.Enabled
	}
	if p.Capabilities == nil {
		p.Capabilities = []string{}
	}
	var out api.AgentProfile
	err := s.inManagedWorkspace(ctx, actor, workspace, true, func(q *tenantTx, _ Workspace) error {
		if err := q.agentProfileFields(ctx, workspace, p, ""); err != nil {
			return err
		}
		if _, err := getServiceIdentity(ctx, q, workspace, in.ServiceIdentityId, false); errors.Is(err, ErrNotFound) {
			return IssueFieldError{Field: "serviceIdentityId", Code: "not_found"}
		} else if err != nil {
			return err
		}
		if managed, err := pluginIdentity(ctx, q, workspace, in.ServiceIdentityId); err != nil || managed {
			return cmp.Or(err, error(IssueFieldError{Field: "serviceIdentityId", Code: "managed_by_plugin"}))
		}
		var id uuid.UUID
		err := q.tx.QueryRow(ctx, `INSERT INTO agent_profiles (workspace_id, service_identity_id, display_name, avatar_color, capabilities, harness,
			repository_ids, concurrency, start_approval, enabled, created_by, merge_policy) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12) RETURNING id`,
			workspace, in.ServiceIdentityId, p.DisplayName, p.AvatarColor, p.Capabilities, p.Harness, p.RepositoryIds, p.Concurrency, p.StartApproval,
			p.Enabled, actor, p.MergePolicy).Scan(&id)
		var pg *pgconn.PgError
		if errors.As(err, &pg) && pg.Code == "23505" {
			return ErrAgentProfileExists
		} else if err != nil {
			return err
		}
		if err := gitAudit(ctx, q, actor, meta, workspace, "agent_profile.created", "agent_profile", id, map[string]any{"serviceIdentityId": in.ServiceIdentityId,
			"capabilities": p.Capabilities, "concurrency": p.Concurrency, "startApproval": p.StartApproval, "mergePolicy": p.MergePolicy}); err != nil {
			return err
		}
		if out, err = getAgentProfile(ctx, q, workspace, id, false); err != nil {
			return err
		}
		return agentProfilesEvent(ctx, q, workspace)
	})
	return out, err
}

func (s *Service) UpdateAgentProfile(ctx context.Context, actor, workspace, id uuid.UUID, meta AuditMeta, tag *string, in api.AgentProfileUpdate) (api.AgentProfile, error) {
	var out api.AgentProfile
	err := s.inManagedWorkspace(ctx, actor, workspace, true, func(q *tenantTx, _ Workspace) error {
		p, err := getAgentProfile(ctx, q, workspace, id, true)
		if err != nil {
			return err
		}
		if err := checkVersion(tag, p.Version); err != nil {
			return err
		}
		current := p.DisplayName
		if in.DisplayName != nil {
			p.DisplayName = strings.TrimSpace(*in.DisplayName)
		}
		if in.AvatarColor != nil {
			p.AvatarColor = *in.AvatarColor
		}
		if in.Capabilities != nil {
			p.Capabilities = *in.Capabilities
		}
		if in.Harness != nil {
			p.Harness = *in.Harness
		}
		if in.RepositoryIds != nil {
			p.RepositoryIds = *in.RepositoryIds
		}
		if in.Concurrency != nil {
			p.Concurrency = *in.Concurrency
		}
		if in.StartApproval != nil {
			p.StartApproval = *in.StartApproval
		}
		if in.Enabled != nil {
			p.Enabled = *in.Enabled
		}
		oldMerge := p.MergePolicy
		if in.MergePolicy != nil {
			p.MergePolicy = *in.MergePolicy
		}
		if err := q.agentProfileFields(ctx, workspace, p, current); err != nil {
			return err
		}
		if _, err := q.tx.Exec(ctx, `UPDATE agent_profiles SET display_name = $3, avatar_color = $4, capabilities = $5, harness = $6, repository_ids = $7,
			concurrency = $8, start_approval = $9, enabled = $10, merge_policy = $11, updated_at = now(), version = version + 1 WHERE workspace_id = $1 AND id = $2`,
			workspace, id, p.DisplayName, p.AvatarColor, p.Capabilities, p.Harness, p.RepositoryIds, p.Concurrency, p.StartApproval, p.Enabled, p.MergePolicy); err != nil {
			return err
		}
		if err := gitAudit(ctx, q, actor, meta, workspace, "agent_profile.updated", "agent_profile", id, map[string]any{"capabilities": p.Capabilities,
			"concurrency": p.Concurrency, "startApproval": p.StartApproval, "enabled": p.Enabled, "repositoryIds": p.RepositoryIds,
			"mergePolicy": map[string]any{"old": oldMerge, "new": p.MergePolicy}}); err != nil {
			return err
		}
		if out, err = getAgentProfile(ctx, q, workspace, id, false); err != nil {
			return err
		}
		return agentProfilesEvent(ctx, q, workspace)
	})
	return out, err
}

func (s *Service) DeleteAgentProfile(ctx context.Context, actor, workspace, id uuid.UUID, meta AuditMeta, tag *string) error {
	return s.inManagedWorkspace(ctx, actor, workspace, true, func(q *tenantTx, _ Workspace) error {
		p, err := getAgentProfile(ctx, q, workspace, id, true)
		if err != nil {
			return err
		}
		if err := checkVersion(tag, p.Version); err != nil {
			return err
		}
		var used bool
		if err := q.tx.QueryRow(ctx, `SELECT EXISTS (SELECT 1 FROM agent_runs WHERE workspace_id = $1 AND profile_id = $2)`, workspace, id).Scan(&used); err != nil {
			return err
		}
		if used {
			return ErrAgentProfileInUse
		}
		if _, err := q.tx.Exec(ctx, `DELETE FROM agent_profiles WHERE workspace_id = $1 AND id = $2`, workspace, id); err != nil {
			return err
		}
		if err := gitAudit(ctx, q, actor, meta, workspace, "agent_profile.deleted", "agent_profile", id, nil); err != nil {
			return err
		}
		return agentProfilesEvent(ctx, q, workspace)
	})
}

// agentProfilesEvent tells every member's client to refetch the profile list.
func agentProfilesEvent(ctx context.Context, q *tenantTx, workspace uuid.UUID) error {
	return q.writer.Append(ctx, q.tx, appendEvent(workspace, "workspace.agent_profiles_changed", "workspace", workspace))
}

func deref[T any](p *T) T {
	var zero T
	if p == nil {
		return zero
	}
	return *p
}

func derefSlice[T any](p *[]T) []T {
	if p == nil {
		return []T{}
	}
	return *p
}
