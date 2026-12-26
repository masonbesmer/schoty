package tenancy

import (
	"cmp"
	"context"
	"crypto/rand"
	"crypto/sha256"
	"encoding/base64"
	"errors"
	"slices"
	"strings"
	"time"
	"unicode/utf8"

	"schoty/internal/access"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
)

// Service identities and API tokens (V4-1, ADR 0044). A service identity is a user of
// kind 'service' with a member role in one workspace; it cannot sign in and acts only
// through API tokens or as an automation's runAs. Workspace owners and admins manage
// service identities and their tokens; every member manages their own tokens.

// Token scopes. A token may call only the operations its scopes list (httpserver).
const (
	ScopeIssuesRead  = "issues:read"
	ScopeIssuesWrite = "issues:write"
	ScopeAgent       = "agent"    // agent protocol (V4-3)
	ScopeMCP         = "mcp"      // MCP endpoint (V4-4)
	ScopeSettings    = "settings" // workspace settings, only for a person's own token (ADR 0201)
)

// TokenPrefix starts every API token secret.
const TokenPrefix = "schoty_pat_"

// MaxTokenLifetime bounds an API token's expiry.
const MaxTokenLifetime = 365 * 24 * time.Hour

var ErrServiceIdentityDisabled = errors.New("tenancy: the service identity is disabled")

type ServiceIdentity struct {
	UserID                   uuid.UUID
	Name, Description, Email string
	DisabledAt               *time.Time
	CreatedBy                uuid.UUID
	CreatedAt                time.Time
	Version                  int64
	Plugin                   bool // managed by an installed plugin (ADR 0053)
}

type APIToken struct {
	ID, CreatedBy                    uuid.UUID
	Name, Prefix                     string
	Scopes                           []string
	ExpiresAt, LastUsedAt, RevokedAt *time.Time
	CreatedAt                        time.Time
}

const serviceIdentityColumns = `s.user_id, u.display_name, s.description, u.email, s.disabled_at, s.created_by, s.created_at, s.version,
	EXISTS (SELECT FROM plugin_installs p WHERE p.workspace_id = s.workspace_id AND p.user_id = s.user_id)
	FROM service_identities s JOIN users u ON u.id = s.user_id`

func scanServiceIdentity(row pgx.Row) (ServiceIdentity, error) {
	var v ServiceIdentity
	err := row.Scan(&v.UserID, &v.Name, &v.Description, &v.Email, &v.DisabledAt, &v.CreatedBy, &v.CreatedAt, &v.Version, &v.Plugin)
	if errors.Is(err, pgx.ErrNoRows) {
		err = ErrNotFound
	}
	return v, err
}

func getServiceIdentity(ctx context.Context, q *tenantTx, workspace, id uuid.UUID, lock bool) (ServiceIdentity, error) {
	query := `SELECT ` + serviceIdentityColumns + ` WHERE s.workspace_id = $1 AND s.user_id = $2`
	if lock {
		query += ` FOR UPDATE OF s`
	}
	return scanServiceIdentity(q.tx.QueryRow(ctx, query, workspace, id))
}

func serviceText(name, description, current string) (string, string, error) {
	name = strings.TrimSpace(name)
	if name == "" || utf8.RuneCountInString(name) > 100 || strings.ContainsRune(name, 0) {
		return "", "", IssueFieldError{Field: "name", Code: "invalid_name"}
	}
	if err := lineText("name", name, current); err != nil {
		return "", "", err
	}
	if utf8.RuneCountInString(description) > 1000 || strings.ContainsRune(description, 0) {
		return "", "", IssueFieldError{Field: "description", Code: "too_long"}
	}
	return name, description, nil
}

func (s *Service) ListServiceIdentities(ctx context.Context, actor, workspace uuid.UUID) ([]ServiceIdentity, error) {
	out := []ServiceIdentity{}
	err := s.inManagedWorkspace(ctx, actor, workspace, false, func(q *tenantTx, _ Workspace) error {
		// An uninstalled plugin's identity stays as a tombstone (ADR 0053) but is not listed: nothing can be done with it (A10-12).
		rows, err := q.tx.Query(ctx, `SELECT `+serviceIdentityColumns+` WHERE s.workspace_id = $1
			AND NOT EXISTS (SELECT FROM plugin_installs p WHERE p.workspace_id = s.workspace_id AND p.user_id = s.user_id AND p.uninstalled_at IS NOT NULL)
			ORDER BY u.display_name, s.user_id LIMIT 500`, workspace)
		if err != nil {
			return err
		}
		out, err = pgx.CollectRows(rows, func(r pgx.CollectableRow) (ServiceIdentity, error) { return scanServiceIdentity(r) })
		return err
	})
	return out, err
}

// CreateServiceIdentity adds a service user with a member role in the workspace.
func (s *Service) CreateServiceIdentity(ctx context.Context, actor, workspace uuid.UUID, meta AuditMeta, name, description string) (ServiceIdentity, error) {
	name, description, err := serviceText(name, description, "")
	if err != nil {
		return ServiceIdentity{}, err
	}
	var out ServiceIdentity
	err = s.inManagedWorkspace(ctx, actor, workspace, true, func(q *tenantTx, _ Workspace) error {
		if err := serviceNameFree(ctx, q, workspace, name, uuid.Nil); err != nil {
			return err
		}
		id, err := insertServiceIdentity(ctx, q, actor, meta, workspace, name, description)
		if err != nil {
			return err
		}
		out, err = getServiceIdentity(ctx, q, workspace, id, false)
		return err
	})
	return out, err
}

// serviceNameFree refuses a name another listed service identity has in any letter case (A11-8); uninstalled plugins'
// tombstones are not listed, so they do not count.
func serviceNameFree(ctx context.Context, q *tenantTx, workspace uuid.UUID, name string, self uuid.UUID) error {
	return checkNameFree(ctx, q, "service identity", `SELECT FROM service_identities s JOIN users u ON u.id = s.user_id
		WHERE s.workspace_id = $1 AND lower(u.display_name) = lower($2) AND s.user_id <> $3
		AND NOT EXISTS (SELECT FROM plugin_installs p WHERE p.workspace_id = s.workspace_id AND p.user_id = s.user_id AND p.uninstalled_at IS NOT NULL)`,
		workspace, name, self)
}

func insertServiceIdentity(ctx context.Context, q *tenantTx, actor uuid.UUID, meta AuditMeta, workspace uuid.UUID, name, description string) (uuid.UUID, error) {
	id := uuid.Must(uuid.NewV7())
	email := "svc-" + id.String() + "@service.invalid" // reserved TLD (RFC 2606): never routable
	handle := make([]byte, 32)
	_, _ = rand.Read(handle)
	if _, err := q.tx.Exec(ctx, `INSERT INTO users (id, email, email_normalized, display_name, kind, webauthn_handle)
		VALUES ($1, $2, $2, $3, 'service', $4)`, id, email, name, handle); err != nil {
		return id, err
	}
	if _, err := q.tx.Exec(ctx, `INSERT INTO workspace_memberships (workspace_id, user_id, role) VALUES ($1, $2, $3)`, workspace, id, string(access.Member)); err != nil {
		return id, err
	}
	if _, err := q.tx.Exec(ctx, `INSERT INTO service_identities (workspace_id, user_id, description, created_by) VALUES ($1, $2, $3, $4)`,
		workspace, id, description, actor); err != nil {
		return id, err
	}
	_, err := recordMembershipChange(ctx, q, actor, meta, workspace, id, "service_identity.created", nil)
	return id, err
}

// ErrPluginManaged: the service identity belongs to a plugin install, which manages its
// state, grants and token (ADR 0053).
var ErrPluginManaged = errors.New("tenancy: managed by a plugin install")

func pluginIdentity(ctx context.Context, q *tenantTx, workspace, user uuid.UUID) (bool, error) {
	var managed bool
	err := q.tx.QueryRow(ctx, `SELECT EXISTS (SELECT FROM plugin_installs WHERE workspace_id = $1 AND user_id = $2)`, workspace, user).Scan(&managed)
	return managed, err
}

// UpdateServiceIdentity renames, describes, disables or enables an identity. Disabling
// deactivates the user and revokes every token it holds.
func (s *Service) UpdateServiceIdentity(ctx context.Context, actor, workspace, id uuid.UUID, meta AuditMeta, tag *string, name, description *string, active *bool) (ServiceIdentity, error) {
	var out ServiceIdentity
	err := s.inManagedWorkspace(ctx, actor, workspace, true, func(q *tenantTx, _ Workspace) error {
		current, err := getServiceIdentity(ctx, q, workspace, id, true)
		if err != nil {
			return err
		}
		if managed, err := pluginIdentity(ctx, q, workspace, id); err != nil || managed {
			return cmp.Or(err, ErrPluginManaged)
		}
		if err := checkVersion(tag, current.Version); err != nil {
			return err
		}
		nextName, nextDescription := current.Name, current.Description
		if name != nil {
			nextName = *name
		}
		if description != nil {
			nextDescription = *description
		}
		if nextName, nextDescription, err = serviceText(nextName, nextDescription, current.Name); err != nil {
			return err
		}
		if err := serviceNameFree(ctx, q, workspace, nextName, id); err != nil {
			return err
		}
		action := "service_identity.updated"
		disabled := current.DisabledAt != nil
		if active != nil && *active == disabled {
			disabled = !*active
			action = "service_identity.enabled"
			if disabled {
				action = "service_identity.disabled"
				if _, err := q.tx.Exec(ctx, `UPDATE api_tokens SET revoked_at = now() WHERE workspace_id = $1 AND user_id = $2 AND revoked_at IS NULL`, workspace, id); err != nil {
					return err
				}
			}
		}
		status := "active"
		if disabled {
			status = "disabled"
		}
		if _, err := q.tx.Exec(ctx, `UPDATE users SET display_name = $2, status = $3, updated_at = now() WHERE id = $1 AND kind = 'service'`, id, nextName, status); err != nil {
			return err
		}
		if _, err := q.tx.Exec(ctx, `UPDATE service_identities SET description = $3, updated_at = now(), version = version + 1,
			disabled_at = CASE WHEN $4 THEN coalesce(disabled_at, now()) END WHERE workspace_id = $1 AND user_id = $2`, workspace, id, nextDescription, disabled); err != nil {
			return err
		}
		if _, err := recordMembershipChange(ctx, q, actor, meta, workspace, id, action, nil); err != nil {
			return err
		}
		out, err = getServiceIdentity(ctx, q, workspace, id, false)
		return err
	})
	return out, err
}

// inTokenOwner authorizes access to owner's tokens: a service identity's for workspace
// owners and admins, otherwise only a person's own (owner must be the actor).
func (s *Service) inTokenOwner(ctx context.Context, actor, workspace, owner uuid.UUID, service, write bool, fn func(*tenantTx, *ServiceIdentity) error) error {
	if !service {
		if owner != actor {
			return ErrNotFound
		}
		return s.inWorkspace(ctx, actor, workspace, write, getWorkspace, func(q *tenantTx, _ Workspace) error {
			var kind string
			if err := q.tx.QueryRow(ctx, `SELECT kind FROM users WHERE id = $1`, actor).Scan(&kind); err != nil {
				return err
			}
			if kind != "person" {
				return ErrForbidden
			}
			return fn(q, nil)
		})
	}
	return s.inManagedWorkspace(ctx, actor, workspace, write, func(q *tenantTx, _ Workspace) error {
		identity, err := getServiceIdentity(ctx, q, workspace, owner, write)
		if err != nil {
			return err
		}
		if write {
			if managed, err := pluginIdentity(ctx, q, workspace, owner); err != nil || managed {
				return cmp.Or(err, ErrPluginManaged)
			}
		}
		return fn(q, &identity)
	})
}

func scanToken(row pgx.CollectableRow) (APIToken, error) {
	var t APIToken
	err := row.Scan(&t.ID, &t.Name, &t.Prefix, &t.Scopes, &t.ExpiresAt, &t.LastUsedAt, &t.RevokedAt, &t.CreatedBy, &t.CreatedAt)
	return t, err
}

const tokenColumns = `id, name, prefix, scopes, expires_at, last_used_at, revoked_at, created_by, created_at`

// ListAPITokens lists owner's tokens, newest first.
func (s *Service) ListAPITokens(ctx context.Context, actor, workspace, owner uuid.UUID, service bool) ([]APIToken, error) {
	out := []APIToken{}
	err := s.inTokenOwner(ctx, actor, workspace, owner, service, false, func(q *tenantTx, _ *ServiceIdentity) error {
		rows, err := q.tx.Query(ctx, `SELECT `+tokenColumns+` FROM api_tokens WHERE workspace_id = $1 AND user_id = $2 AND run_id IS NULL ORDER BY id DESC LIMIT 200`, workspace, owner)
		if err != nil {
			return err
		}
		out, err = pgx.CollectRows(rows, scanToken)
		return err
	})
	return out, err
}

// CreateAPIToken issues a token for owner and returns its secret once. The caller must
// have authenticated recently (checked by the HTTP layer).
func (s *Service) CreateAPIToken(ctx context.Context, actor, workspace, owner uuid.UUID, service bool, meta AuditMeta, name string, scopes []string, expiresAt *time.Time) (APIToken, string, error) {
	name = strings.TrimSpace(name)
	if name == "" || utf8.RuneCountInString(name) > 100 || strings.ContainsRune(name, 0) {
		return APIToken{}, "", IssueFieldError{Field: "name", Code: "invalid_name"}
	}
	if err := lineText("name", name, ""); err != nil {
		return APIToken{}, "", err
	}
	scopes = slices.Compact(slices.Sorted(slices.Values(scopes)))
	if len(scopes) == 0 || slices.ContainsFunc(scopes, func(sc string) bool {
		return sc != ScopeIssuesRead && sc != ScopeIssuesWrite && sc != ScopeAgent && sc != ScopeMCP && sc != ScopeSettings
	}) {
		return APIToken{}, "", IssueFieldError{Field: "scopes", Code: "invalid", Message: "Choose at least one scope: issues:read, issues:write, agent, mcp or settings."}
	}
	if service && slices.Contains(scopes, ScopeSettings) {
		return APIToken{}, "", IssueFieldError{Field: "scopes", Code: "not_allowed", Message: "Only a person's own token can have the settings scope."}
	}
	if expiresAt != nil && (!expiresAt.After(time.Now()) || expiresAt.After(time.Now().Add(MaxTokenLifetime))) {
		return APIToken{}, "", IssueFieldError{Field: "expiresAt", Code: "out_of_range", Message: "Choose an expiry in the future, at most a year away."}
	}
	raw := make([]byte, 32)
	_, _ = rand.Read(raw)
	secret := TokenPrefix + base64.RawURLEncoding.EncodeToString(raw)
	hash := sha256.Sum256([]byte(secret))
	var out APIToken
	err := s.inTokenOwner(ctx, actor, workspace, owner, service, true, func(q *tenantTx, identity *ServiceIdentity) error {
		if identity != nil && identity.DisabledAt != nil {
			return ErrServiceIdentityDisabled
		}
		rows, err := q.tx.Query(ctx, `INSERT INTO api_tokens (workspace_id, user_id, name, prefix, token_hash, scopes, expires_at, created_by)
			VALUES ($1, $2, $3, $4, $5, $6, $7, $8) RETURNING `+tokenColumns, workspace, owner, name, secret[:len(TokenPrefix)+6], hash[:], scopes, expiresAt, actor)
		if err != nil {
			return err
		}
		if out, err = pgx.CollectExactlyOneRow(rows, scanToken); err != nil {
			return err
		}
		return gitAudit(ctx, q, actor, meta, workspace, "api_token.created", "api_token", out.ID, map[string]any{"owner": owner, "scopes": scopes})
	})
	return out, secret, err
}

// RevokeAPIToken revokes one of owner's tokens.
func (s *Service) RevokeAPIToken(ctx context.Context, actor, workspace, owner, token uuid.UUID, service bool, meta AuditMeta) error {
	return s.inTokenOwner(ctx, actor, workspace, owner, service, true, func(q *tenantTx, _ *ServiceIdentity) error {
		tag, err := q.tx.Exec(ctx, `UPDATE api_tokens SET revoked_at = coalesce(revoked_at, now()) WHERE workspace_id = $1 AND user_id = $2 AND id = $3`, workspace, owner, token)
		if err != nil {
			return err
		}
		if tag.RowsAffected() == 0 {
			return ErrNotFound
		}
		return gitAudit(ctx, q, actor, meta, workspace, "api_token.revoked", "api_token", token, map[string]any{"owner": owner})
	})
}
