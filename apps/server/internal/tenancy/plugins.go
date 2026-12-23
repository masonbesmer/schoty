package tenancy

import (
	"bytes"
	"context"
	"crypto/rand"
	"crypto/sha256"
	"encoding/base64"
	"encoding/json"
	"errors"
	"log/slog"
	"net"
	"net/http"
	"net/netip"
	"net/url"
	"slices"
	"strconv"
	"time"

	"schoty/internal/api"
	"schoty/internal/db"
	"schoty/internal/db/sqlcdb"
	"schoty/internal/git"
	"schoty/internal/plugin"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"
	"github.com/riverqueue/river"
)

// Plugins (V6-2, ADR 0053): reviewed manifest installs, each with its own service identity
// limited to its granted projects, a scoped API token and a sealed webhook secret; signed
// webhook deliveries with IDs only.

var (
	ErrPluginsUnavailable  = errors.New("tenancy: plugins need the instance master key")
	ErrReviewMismatch      = errors.New("tenancy: scopes or events differ from the manifest")
	ErrPluginInstalled     = errors.New("tenancy: plugin already installed")
	ErrPluginOutdated      = errors.New("tenancy: plugin built for an older API version")
	ErrPluginDisabled      = errors.New("tenancy: plugin disabled")
	ErrPluginTokenRequired = errors.New("tenancy: only a plugin install's token may call this")
	ErrEndpointNotAllowed  = errors.New("tenancy: plugin endpoint address not allowed")
)

// PluginConfig enables plugins. HTTP is plugin.HTTPClient with PrivateHosts
// (SCHOTY_PLUGIN_PRIVATE_HOSTS); RetryBase is the first retry delay (zero: 30 s), doubled
// for each further attempt.
type PluginConfig struct {
	MasterKey    []byte
	HTTP         *http.Client
	PrivateHosts []string
	RetryBase    time.Duration
	// Lookup resolves an endpoint's host for the reviewer's warning; nil means the system resolver.
	Lookup func(ctx context.Context, host string) ([]netip.Addr, error)
}

func (s *Service) EnablePlugins(c PluginConfig) { s.plugins = &c }

func pluginSecretAAD(workspace, id uuid.UUID) string {
	return "plugin-webhook-secret:" + workspace.String() + ":" + id.String()
}

const maxPluginProjects = 100

// pluginManifest parses a pasted manifest and applies the endpoint address policy.
func (s *Service) pluginManifest(in map[string]any) (plugin.Manifest, []byte, error) {
	if s.plugins == nil || len(s.plugins.MasterKey) != 32 {
		return plugin.Manifest{}, nil, ErrPluginsUnavailable
	}
	raw, err := json.Marshal(in)
	if err != nil {
		return plugin.Manifest{}, nil, err
	}
	m, normal, err := plugin.ParseManifest(raw)
	if err == nil && plugin.PrivateHostRefused(m.Endpoint, s.plugins.PrivateHosts) {
		err = ErrEndpointNotAllowed
	}
	return m, normal, err
}

func grantableProjects(ctx context.Context, q *tenantTx, workspace uuid.UUID) ([]api.PluginProject, error) {
	rows, err := q.tx.Query(ctx, `SELECT id, key, name FROM projects WHERE workspace_id = $1 AND archived_at IS NULL AND deleted_at IS NULL ORDER BY key LIMIT 1000`, workspace)
	if err != nil {
		return nil, err
	}
	return pgx.CollectRows(rows, func(r pgx.CollectableRow) (api.PluginProject, error) {
		var p api.PluginProject
		return p, r.Scan(&p.Id, &p.Key, &p.Name)
	})
}

// ReviewPlugin validates a manifest and lists what an install would grant.
func (s *Service) ReviewPlugin(ctx context.Context, actor, workspace uuid.UUID, manifest map[string]any) (api.PluginReview, error) {
	var review api.PluginReview
	err := s.inManagedWorkspace(ctx, actor, workspace, false, func(q *tenantTx, _ Workspace) error {
		_, normal, err := s.pluginManifest(manifest)
		if err != nil {
			return err
		}
		if err := json.Unmarshal(normal, &review.Manifest); err != nil {
			return err
		}
		u, _ := url.Parse(review.Manifest.Endpoint)
		review.EndpointHost = u.Host
		review.Projects, err = grantableProjects(ctx, q, workspace)
		return err
	})
	if err != nil {
		return review, err
	}
	if warning := s.endpointWarning(ctx, review.Manifest.Endpoint); warning != "" {
		review.EndpointWarning = new(api.PluginReviewEndpointWarning(warning))
	}
	return review, nil
}

// endpointWarning is plugin.EndpointWarning with the server's own resolver, outside any transaction and for at most 3 s.
func (s *Service) endpointWarning(ctx context.Context, endpoint string) string {
	ctx, cancel := context.WithTimeout(ctx, 3*time.Second)
	defer cancel()
	lookup := s.plugins.Lookup
	if lookup == nil {
		lookup = func(ctx context.Context, host string) ([]netip.Addr, error) {
			return net.DefaultResolver.LookupNetIP(ctx, "ip", host)
		}
	}
	return plugin.EndpointWarning(ctx, lookup, endpoint, s.plugins.PrivateHosts)
}

const pluginColumns = `p.id, p.plugin_id, p.manifest, p.scopes, p.events, p.grant_role, p.config, p.enabled, p.user_id, p.token_id, t.prefix,
	p.secret, p.created_by, p.created_at, p.updated_at, p.version,
	(SELECT coalesce(jsonb_agg(jsonb_build_object('id', pr.id, 'key', pr.key, 'name', pr.name) ORDER BY pr.key), '[]')
		FROM project_grants g JOIN projects pr ON (pr.workspace_id, pr.id) = (g.workspace_id, g.project_id)
		WHERE g.workspace_id = p.workspace_id AND g.user_id = p.user_id)
	FROM plugin_installs p JOIN api_tokens t ON (t.workspace_id, t.id) = (p.workspace_id, p.token_id)`

type pluginRow struct {
	api.PluginInstall
	manifest plugin.Manifest
	tokenID  uuid.UUID
	secret   []byte
}

func scanPlugin(row pgx.Row) (pluginRow, error) {
	var p pluginRow
	var manifest, config, projects []byte
	var scopes, events []string
	var grant string
	err := row.Scan(&p.Id, &p.PluginId, &manifest, &scopes, &events, &grant, &config, &p.Enabled, &p.ServiceIdentityId, &p.tokenID,
		&p.TokenPrefix, &p.secret, &p.CreatedBy, &p.CreatedAt, &p.UpdatedAt, &p.Version, &projects)
	if errors.Is(err, pgx.ErrNoRows) {
		return p, ErrNotFound
	} else if err != nil {
		return p, err
	}
	p.Grant = api.PluginGrant(grant)
	for _, sc := range scopes {
		p.Scopes = append(p.Scopes, api.APITokenScope(sc))
	}
	p.Events = []api.PluginEvent{}
	for _, e := range events {
		p.Events = append(p.Events, api.PluginEvent(e))
	}
	for _, step := range []struct {
		raw []byte
		v   any
	}{{manifest, &p.Manifest}, {manifest, &p.manifest}, {config, &p.Config}, {projects, &p.Projects}} {
		if err := json.Unmarshal(step.raw, step.v); err != nil {
			return p, err
		}
	}
	return p, nil
}

// getPlugin loads a live (not uninstalled) install.
func getPlugin(ctx context.Context, q *tenantTx, workspace, id uuid.UUID, lock bool) (pluginRow, error) {
	query := `SELECT ` + pluginColumns + ` WHERE p.workspace_id = $1 AND p.id = $2 AND p.uninstalled_at IS NULL`
	if lock {
		query += ` FOR UPDATE OF p`
	}
	return scanPlugin(q.tx.QueryRow(ctx, query, workspace, id))
}

func (s *Service) ListPlugins(ctx context.Context, actor, workspace uuid.UUID) ([]api.PluginInstall, error) {
	out := []api.PluginInstall{}
	err := s.inManagedWorkspace(ctx, actor, workspace, false, func(q *tenantTx, _ Workspace) error {
		rows, err := q.tx.Query(ctx, `SELECT `+pluginColumns+` WHERE p.workspace_id = $1 AND p.uninstalled_at IS NULL ORDER BY p.id LIMIT 200`, workspace)
		if err != nil {
			return err
		}
		defer rows.Close()
		for rows.Next() {
			p, err := scanPlugin(rows)
			if err != nil {
				return err
			}
			out = append(out, p.PluginInstall)
		}
		return rows.Err()
	})
	return out, err
}

func (s *Service) GetPlugin(ctx context.Context, actor, workspace, id uuid.UUID) (api.PluginInstall, error) {
	var out pluginRow
	err := s.inManagedWorkspace(ctx, actor, workspace, false, func(q *tenantTx, _ Workspace) error {
		var err error
		out, err = getPlugin(ctx, q, workspace, id, false)
		return err
	})
	return out.PluginInstall, err
}

func sameSet[T ~string](want []string, got []T) bool {
	values := make([]string, len(got))
	for i, v := range got {
		values[i] = string(v)
	}
	return slices.Equal(slices.Sorted(slices.Values(want)), slices.Compact(slices.Sorted(slices.Values(values)))) && len(values) == len(want)
}

func pluginGrant(g api.PluginGrant) error {
	if g != api.PluginGrantViewer && g != api.PluginGrantContributor {
		return &plugin.FieldError{Field: "grant", Code: "invalid"}
	}
	return nil
}

// checkPluginProjects requires distinct, existing, unarchived projects.
func checkPluginProjects(ctx context.Context, q *tenantTx, workspace uuid.UUID, projects []uuid.UUID) error {
	if len(projects) > maxPluginProjects || len(slices.Compact(slices.SortedFunc(slices.Values(projects), func(a, b uuid.UUID) int {
		return bytes.Compare(a[:], b[:])
	}))) != len(projects) {
		return &plugin.FieldError{Field: "projects", Code: "invalid"}
	}
	var n int
	if err := q.tx.QueryRow(ctx, `SELECT count(*) FROM projects WHERE workspace_id = $1 AND id = ANY ($2) AND archived_at IS NULL AND deleted_at IS NULL`, workspace, projects).Scan(&n); err != nil {
		return err
	}
	if n != len(projects) {
		return &plugin.FieldError{Field: "projects", Code: "unknown"}
	}
	return nil
}

// setPluginGrants makes the identity's direct grants exactly projects with role,
// recording each project's grant change.
func setPluginGrants(ctx context.Context, q *tenantTx, actor uuid.UUID, meta AuditMeta, workspace, user uuid.UUID, projects []uuid.UUID, role string) error {
	rows, err := q.tx.Query(ctx, `DELETE FROM project_grants WHERE workspace_id = $1 AND user_id = $2 AND (NOT project_id = ANY ($3) OR role <> $4) RETURNING project_id, role`,
		workspace, user, projects, role)
	if err != nil {
		return err
	}
	type grant struct {
		Project uuid.UUID
		Role    string
	}
	removed, err := pgx.CollectRows(rows, pgx.RowToStructByPos[grant])
	if err != nil {
		return err
	}
	for _, g := range removed {
		if _, err := recordGrantChange(ctx, q, actor, meta, workspace, g.Project, "project.grant_revoked", user, g.Role); err != nil {
			return err
		}
	}
	rows, err = q.tx.Query(ctx, `INSERT INTO project_grants (workspace_id, project_id, user_id, role) SELECT $1, p, $2, $4 FROM unnest($3::uuid[]) p
		WHERE NOT EXISTS (SELECT FROM project_grants g WHERE g.workspace_id = $1 AND g.project_id = p AND g.user_id = $2) RETURNING project_id`, workspace, user, projects, role)
	if err != nil {
		return err
	}
	added, err := pgx.CollectRows(rows, pgx.RowTo[uuid.UUID])
	if err != nil {
		return err
	}
	for _, project := range added {
		if _, err := recordGrantChange(ctx, q, actor, meta, workspace, project, "project.grant_created", user, role); err != nil {
			return err
		}
	}
	return nil
}

func pluginAudit(ctx context.Context, q *tenantTx, actor uuid.UUID, meta AuditMeta, workspace uuid.UUID, action string, p pluginRow, details map[string]any) error {
	if details == nil {
		details = map[string]any{}
	}
	details["pluginId"] = p.PluginId
	return gitAudit(ctx, q, actor, meta, workspace, action, "plugin_install", p.Id, details)
}

// InstallPlugin installs a reviewed manifest and returns the install's token and webhook
// secret, which are not stored. The caller must have authenticated recently (HTTP layer).
func (s *Service) InstallPlugin(ctx context.Context, actor, workspace uuid.UUID, meta AuditMeta, in api.PluginInstallInput) (api.PluginInstall, string, string, error) {
	var out pluginRow
	m, normal, err := s.pluginManifest(in.Manifest)
	if err != nil {
		return out.PluginInstall, "", "", err
	}
	if !sameSet(m.Scopes, in.Scopes) || !sameSet(m.Events, in.Events) {
		return out.PluginInstall, "", "", ErrReviewMismatch
	}
	config := map[string]any{}
	if in.Config != nil {
		config = *in.Config
	}
	if err := pluginGrant(in.Grant); err != nil {
		return out.PluginInstall, "", "", err
	}
	if err := plugin.ValidateConfig(m.ConfigSchema, config); err != nil {
		return out.PluginInstall, "", "", err
	}
	raw := make([]byte, 32)
	_, _ = rand.Read(raw)
	token := TokenPrefix + base64.RawURLEncoding.EncodeToString(raw)
	hash := sha256.Sum256([]byte(token))
	secret := plugin.NewSecret()
	id := uuid.Must(uuid.NewV7())
	sealed, err := sealSecret(s.plugins.MasterKey, []byte(secret), pluginSecretAAD(workspace, id), ErrPluginsUnavailable)
	if err != nil {
		return out.PluginInstall, "", "", err
	}
	err = s.inManagedWorkspace(ctx, actor, workspace, true, func(q *tenantTx, _ Workspace) error {
		if err := checkPluginProjects(ctx, q, workspace, in.Projects); err != nil {
			return err
		}
		user, err := insertServiceIdentity(ctx, q, actor, meta, workspace, git.Truncate(m.Name, 100), "Plugin "+m.ID)
		if err != nil {
			return err
		}
		if err := setPluginGrants(ctx, q, actor, meta, workspace, user, in.Projects, string(in.Grant)); err != nil {
			return err
		}
		var tokenID uuid.UUID
		if err := q.tx.QueryRow(ctx, `INSERT INTO api_tokens (workspace_id, user_id, name, prefix, token_hash, scopes, created_by)
			VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING id`, workspace, user, git.Truncate("Plugin "+m.Name, 100), token[:len(TokenPrefix)+6], hash[:],
			slices.Sorted(slices.Values(m.Scopes)), actor).Scan(&tokenID); err != nil {
			return err
		}
		configJSON, _ := json.Marshal(config)
		// A manifest may subscribe to no events (ADR 0053): stored as '{}', not NULL.
		_, err = q.tx.Exec(ctx, `INSERT INTO plugin_installs (workspace_id, id, plugin_id, manifest, scopes, events, grant_role, config, user_id, token_id, secret, created_by)
			VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)`, workspace, id, m.ID, normal, slices.Sorted(slices.Values(m.Scopes)),
			append([]string{}, slices.Sorted(slices.Values(m.Events))...), string(in.Grant), configJSON, user, tokenID, sealed, actor)
		var pgErr *pgconn.PgError
		if errors.As(err, &pgErr) && pgErr.ConstraintName == "plugin_installs_plugin" {
			return ErrPluginInstalled
		} else if err != nil {
			return err
		}
		if out, err = getPlugin(ctx, q, workspace, id, false); err != nil {
			return err
		}
		u, _ := url.Parse(m.Endpoint)
		return pluginAudit(ctx, q, actor, meta, workspace, "plugin.installed", out, map[string]any{"version": m.Version, "endpointHost": u.Host,
			"scopes": out.Scopes, "events": out.Events, "projects": in.Projects, "grant": in.Grant, "serviceIdentity": user})
	})
	return out.PluginInstall, token, secret, err
}

// UpdatePlugin enables or disables the install, replaces its configuration, or replaces
// its projects and grant level. Disabling suspends the identity (so its token) at once.
func (s *Service) UpdatePlugin(ctx context.Context, actor, workspace, id uuid.UUID, meta AuditMeta, tag *string, in api.PluginInstallPatch) (api.PluginInstall, error) {
	var out pluginRow
	err := s.inManagedWorkspace(ctx, actor, workspace, true, func(q *tenantTx, _ Workspace) error {
		current, err := getPlugin(ctx, q, workspace, id, true)
		if err != nil {
			return err
		}
		if err := checkVersion(tag, current.Version); err != nil {
			return err
		}
		enabled, config := current.Enabled, current.Config
		if in.Config != nil {
			if err := plugin.ValidateConfig(current.manifest.ConfigSchema, *in.Config); err != nil {
				return err
			}
			config = *in.Config
		}
		grant := current.Grant
		if in.Grant != nil {
			if err := pluginGrant(*in.Grant); err != nil {
				return err
			}
			grant = *in.Grant
		}
		if in.Projects != nil || in.Grant != nil {
			projects := make([]uuid.UUID, len(current.Projects))
			for i, p := range current.Projects {
				projects[i] = p.Id
			}
			if in.Projects != nil {
				if err := checkPluginProjects(ctx, q, workspace, *in.Projects); err != nil {
					return err
				}
				projects = *in.Projects
			}
			if err := setPluginGrants(ctx, q, actor, meta, workspace, current.ServiceIdentityId, projects, string(grant)); err != nil {
				return err
			}
		}
		action := "plugin.updated"
		if in.Enabled != nil && *in.Enabled != enabled {
			if *in.Enabled && current.manifest.APIVersion != 4 {
				return ErrPluginOutdated
			}
			enabled = *in.Enabled
			status := "active"
			if action = "plugin.enabled"; !enabled {
				status, action = "disabled", "plugin.disabled"
			}
			if _, err := q.tx.Exec(ctx, `UPDATE users SET status = $2, updated_at = now() WHERE id = $1 AND kind = 'service'`, current.ServiceIdentityId, status); err != nil {
				return err
			}
		}
		configJSON, _ := json.Marshal(config)
		if _, err := q.tx.Exec(ctx, `UPDATE plugin_installs SET enabled = $3, config = $4, grant_role = $5, version = version + 1, updated_at = now()
			WHERE workspace_id = $1 AND id = $2`, workspace, id, enabled, configJSON, string(grant)); err != nil {
			return err
		}
		if out, err = getPlugin(ctx, q, workspace, id, false); err != nil {
			return err
		}
		return pluginAudit(ctx, q, actor, meta, workspace, action, out, map[string]any{"enabled": enabled, "configChanged": in.Config != nil,
			"projects": out.Projects, "grant": grant})
	})
	return out.PluginInstall, err
}

// UninstallPlugin revokes the token, deactivates the identity and removes its grants,
// deletes the secret, configuration and deliveries (their jobs find nothing to send),
// and keeps a tombstone so the identity stays plugin-managed.
func (s *Service) UninstallPlugin(ctx context.Context, actor, workspace, id uuid.UUID, meta AuditMeta, tag *string) error {
	return s.inManagedWorkspace(ctx, actor, workspace, true, func(q *tenantTx, _ Workspace) error {
		current, err := getPlugin(ctx, q, workspace, id, true)
		if err != nil {
			return err
		}
		if err := checkVersion(tag, current.Version); err != nil {
			return err
		}
		user := current.ServiceIdentityId
		for _, stmt := range []struct {
			sql  string
			args []any
		}{
			{`UPDATE api_tokens SET revoked_at = coalesce(revoked_at, now()) WHERE workspace_id = $1 AND user_id = $2`, []any{workspace, user}},
			{`UPDATE service_identities SET disabled_at = coalesce(disabled_at, now()), version = version + 1, updated_at = now()
				WHERE workspace_id = $1 AND user_id = $2`, []any{workspace, user}},
			{`UPDATE users SET status = 'disabled', updated_at = now() WHERE id = $1 AND kind = 'service'`, []any{user}},
			{`DELETE FROM plugin_deliveries WHERE workspace_id = $1 AND install_id = $2`, []any{workspace, id}},
			{`UPDATE plugin_installs SET secret = NULL, config = '{}', enabled = false, uninstalled_at = now(), version = version + 1, updated_at = now()
				WHERE workspace_id = $1 AND id = $2`, []any{workspace, id}},
		} {
			if _, err := q.tx.Exec(ctx, stmt.sql, stmt.args...); err != nil {
				return err
			}
		}
		if err := setPluginGrants(ctx, q, actor, meta, workspace, current.ServiceIdentityId, []uuid.UUID{}, string(current.Grant)); err != nil {
			return err
		}
		return pluginAudit(ctx, q, actor, meta, workspace, "plugin.uninstalled", current, nil)
	})
}

// RotatePluginSecret replaces the webhook secret and returns the new one once.
func (s *Service) RotatePluginSecret(ctx context.Context, actor, workspace, id uuid.UUID, meta AuditMeta, tag *string) (api.PluginInstall, string, error) {
	var out pluginRow
	if s.plugins == nil || len(s.plugins.MasterKey) != 32 {
		return out.PluginInstall, "", ErrPluginsUnavailable
	}
	secret := plugin.NewSecret()
	sealed, err := sealSecret(s.plugins.MasterKey, []byte(secret), pluginSecretAAD(workspace, id), ErrPluginsUnavailable)
	if err != nil {
		return out.PluginInstall, "", err
	}
	err = s.inManagedWorkspace(ctx, actor, workspace, true, func(q *tenantTx, _ Workspace) error {
		current, err := getPlugin(ctx, q, workspace, id, true)
		if err != nil {
			return err
		}
		if err := checkVersion(tag, current.Version); err != nil {
			return err
		}
		if _, err := q.tx.Exec(ctx, `UPDATE plugin_installs SET secret = $3, version = version + 1, updated_at = now() WHERE workspace_id = $1 AND id = $2`,
			workspace, id, sealed); err != nil {
			return err
		}
		if out, err = getPlugin(ctx, q, workspace, id, false); err != nil {
			return err
		}
		return pluginAudit(ctx, q, actor, meta, workspace, "plugin.secret_rotated", out, nil)
	})
	return out.PluginInstall, secret, err
}

const deliveryColumns = `id, event_type, status, drop_reason, attempts, response_code, last_error, created_at, updated_at`

func scanDelivery(row pgx.CollectableRow) (api.PluginDelivery, error) {
	var d api.PluginDelivery
	var kind, status string
	err := row.Scan(&d.Id, &kind, &status, &d.DropReason, &d.Attempts, &d.ResponseCode, &d.LastError, &d.CreatedAt, &d.UpdatedAt)
	d.EventType, d.Status = api.PluginEvent(kind), api.PluginDeliveryStatus(status)
	return d, err
}

// PingPlugin queues a plugin.ping delivery.
func (s *Service) PingPlugin(ctx context.Context, actor, workspace, id uuid.UUID) (api.PluginDelivery, error) {
	var out api.PluginDelivery
	err := s.inManagedWorkspace(ctx, actor, workspace, true, func(q *tenantTx, _ Workspace) error {
		current, err := getPlugin(ctx, q, workspace, id, false)
		if err != nil {
			return err
		}
		if !current.Enabled {
			return ErrPluginDisabled
		}
		rows, err := q.tx.Query(ctx, `INSERT INTO plugin_deliveries (workspace_id, install_id, event_type, event_id, occurred_at)
			VALUES ($1, $2, 'plugin.ping', uuidv7(), now()) RETURNING `+deliveryColumns, workspace, id)
		if err != nil {
			return err
		}
		if out, err = pgx.CollectExactlyOneRow(rows, scanDelivery); err != nil {
			return err
		}
		_, err = inserter().InsertTx(ctx, q.tx, plugin.DeliveryArgs{Workspace: workspace, Delivery: out.Id}, nil)
		return err
	})
	return out, err
}

// ListPluginDeliveries returns the install's last 100 deliveries, newest first.
func (s *Service) ListPluginDeliveries(ctx context.Context, actor, workspace, id uuid.UUID) ([]api.PluginDelivery, error) {
	out := []api.PluginDelivery{}
	err := s.inManagedWorkspace(ctx, actor, workspace, false, func(q *tenantTx, _ Workspace) error {
		if _, err := getPlugin(ctx, q, workspace, id, false); err != nil {
			return err
		}
		rows, err := q.tx.Query(ctx, `SELECT `+deliveryColumns+` FROM plugin_deliveries WHERE workspace_id = $1 AND install_id = $2 ORDER BY id DESC LIMIT 100`, workspace, id)
		if err != nil {
			return err
		}
		out, err = pgx.CollectRows(rows, scanDelivery)
		return err
	})
	return out, err
}

// PluginSelf returns the install that token belongs to; user is the token's owner.
func (s *Service) PluginSelf(ctx context.Context, user, workspace, token uuid.UUID) (api.PluginSelf, error) {
	var out api.PluginSelf
	err := s.inWorkspace(ctx, user, workspace, false, getWorkspace, func(q *tenantTx, _ Workspace) error {
		p, err := scanPlugin(q.tx.QueryRow(ctx, `SELECT `+pluginColumns+` WHERE p.workspace_id = $1 AND p.user_id = $2 AND p.token_id = $3
			AND p.enabled AND p.uninstalled_at IS NULL`, workspace, user, token))
		if errors.Is(err, ErrNotFound) {
			return ErrPluginTokenRequired
		}
		out = api.PluginSelf{InstallId: p.Id, Manifest: p.Manifest, Scopes: p.Scopes, Events: p.Events, Projects: p.Projects, Grant: p.Grant, Config: p.Config}
		return err
	})
	return out, err
}

// PluginIssueLinks lists the links of enabled installs granted the issue's project, built
// from ids only.
func (s *Service) PluginIssueLinks(ctx context.Context, actor, workspace, issue uuid.UUID) ([]api.PluginIssueLink, error) {
	out := []api.PluginIssueLink{}
	err := s.inWorkspace(ctx, actor, workspace, false, getWorkspace, func(q *tenantTx, current Workspace) error {
		row, _, err := getReadableIssue(ctx, q, actor, workspace, issue, current.policy())
		if err != nil {
			return err
		}
		rows, err := q.tx.Query(ctx, `SELECT `+pluginColumns+` WHERE p.workspace_id = $1 AND p.enabled AND p.uninstalled_at IS NULL
			AND EXISTS (SELECT FROM project_grants g WHERE g.workspace_id = p.workspace_id AND g.user_id = p.user_id AND g.project_id = $2) ORDER BY p.id`, workspace, row.ProjectID)
		if err != nil {
			return err
		}
		defer rows.Close()
		for rows.Next() {
			p, err := scanPlugin(rows)
			if err != nil {
				return err
			}
			for _, l := range p.manifest.Links {
				out = append(out, api.PluginIssueLink{InstallId: p.Id, PluginId: p.PluginId, PluginName: p.manifest.Name, Label: l.Label,
					Url: plugin.LinkURL(l.URL, workspace, row.ProjectID, row.ID)})
			}
		}
		return rows.Err()
	})
	return out, err
}

// --- webhook delivery ---

type webhookSend struct {
	endpoint, secret string
	id               uuid.UUID
	body             []byte
}

// prepareWebhook loads a pending delivery and, if it may still be sent, its endpoint,
// secret and body. Deliveries of disabled installs, and events the install's identity
// can no longer read (or whose comment is gone), are skipped.
func (s *Service) prepareWebhook(ctx context.Context, conn db.Beginner, a plugin.DeliveryArgs) (*webhookSend, error) {
	var send *webhookSend
	err := db.InWorkspaceTx(ctx, conn, a.Workspace, func(tx pgx.Tx) error {
		q := s.tenantTx(tx)
		var d struct {
			install, user           uuid.UUID
			kind, status, endpoint  string
			occurred                time.Time
			project, issue, comment *uuid.UUID
			enabled                 bool
			sealed                  []byte
		}
		err := tx.QueryRow(ctx, `SELECT d.install_id, p.user_id, d.event_type, d.status, p.manifest->>'endpoint', d.occurred_at, d.project_id, d.issue_id, d.comment_id,
			p.enabled AND p.uninstalled_at IS NULL, p.secret
			FROM plugin_deliveries d JOIN plugin_installs p ON (p.workspace_id, p.id) = (d.workspace_id, d.install_id)
			WHERE d.workspace_id = $1 AND d.id = $2 FOR UPDATE OF d`, a.Workspace, a.Delivery).
			Scan(&d.install, &d.user, &d.kind, &d.status, &d.endpoint, &d.occurred, &d.project, &d.issue, &d.comment, &d.enabled, &d.sealed)
		if errors.Is(err, pgx.ErrNoRows) {
			return nil // uninstalled or pruned
		} else if err != nil {
			return err
		}
		if d.status != "pending" && d.status != "retrying" {
			return nil // already finished: a duplicate job
		}
		readable := d.enabled
		if readable && d.kind != plugin.EventPing {
			readable, err = webhookReadable(ctx, q, a.Workspace, d.user, d.kind, d.project, d.issue, d.comment)
			if err != nil {
				return err
			}
		}
		if !readable {
			_, err := tx.Exec(ctx, `UPDATE plugin_deliveries SET status = 'skipped', updated_at = now() WHERE workspace_id = $1 AND id = $2`, a.Workspace, a.Delivery)
			return err
		}
		secret, err := openSecret(s.plugins.MasterKey, d.sealed, pluginSecretAAD(a.Workspace, d.install), ErrPluginsUnavailable)
		if err != nil {
			return err
		}
		body, err := json.Marshal(plugin.Payload{ID: a.Delivery, Type: d.kind, OccurredAt: d.occurred.UTC(), Workspace: a.Workspace, Project: d.project, Issue: d.issue, Comment: d.comment})
		send = &webhookSend{endpoint: d.endpoint, secret: string(secret), id: a.Delivery, body: body}
		return err
	})
	return send, err
}

// webhookReadable rechecks that the identity is an active member that can read the
// project the event happened in and the issue's current project; a comment event also
// needs the comment and its issue not deleted (the event stream's rule).
func webhookReadable(ctx context.Context, q *tenantTx, workspace, user uuid.UUID, kind string, project, issue, comment *uuid.UUID) (bool, error) {
	current, err := getWorkspace(ctx, q, user, workspace)
	if errors.Is(err, ErrNotFound) {
		return false, nil
	} else if err != nil || project == nil || issue == nil {
		return false, err
	}
	row, err := q.GetIssue(ctx, sqlcdb.GetIssueParams{WorkspaceID: workspace, ID: *issue})
	if errors.Is(err, pgx.ErrNoRows) {
		return false, nil
	} else if err != nil {
		return false, err
	}
	// A trashed issue is only announced by issue.deleted.
	if row.DeletedAt != nil && kind != plugin.EventIssueDeleted {
		return false, nil
	}
	for _, p := range []uuid.UUID{*project, row.ProjectID} {
		if _, err := getProject(ctx, q, user, workspace, p, current.policy()); errors.Is(err, ErrNotFound) {
			return false, nil
		} else if err != nil {
			return false, err
		}
	}
	if kind == plugin.EventCommentCreated {
		if comment == nil {
			return false, nil
		}
		scope, err := q.GetCommentDeliveryScope(ctx, sqlcdb.GetCommentDeliveryScopeParams{WorkspaceID: workspace, ID: *comment})
		if errors.Is(err, pgx.ErrNoRows) {
			return false, nil
		}
		return err == nil && scope.DeletedAt == nil, err
	}
	return true, nil
}

// deliverWebhook sends one attempt and records its outcome. 2xx is delivered; 429, 5xx
// and transport errors are retried until the last attempt (then failed); other answers,
// redirects included, and endpoints the address policy refuses are dropped.
//
// At most one delivery per install is in flight across all workers and servers (a
// session advisory lock; others are snoozed with backoff), so one slow endpoint holds one
// worker. The delivery is loaded and access rechecked under that lock right before
// sending; a disable, uninstall or grant removal committed while the request is in
// flight (at most 10 s) cannot recall it.
//
// A job uses exactly one pooled connection (V6-7 F1): the lock is a session lock, so the
// connection that took it must stay checked out until the request has finished and the
// lock is released; every query of the job runs on it. Taking a second connection while
// holding the first could wait forever once every pooled connection is held this way.
func (s *Service) deliverWebhook(ctx context.Context, log *slog.Logger, job *river.Job[plugin.DeliveryArgs]) error {
	a := job.Args
	conn, err := s.pool.Acquire(ctx)
	if err != nil {
		return lastAttemptFailed(ctx, s.pool, job, err) // no connection is held here
	}
	defer conn.Release()
	var install uuid.UUID
	err = db.InWorkspaceTx(ctx, conn, a.Workspace, func(tx pgx.Tx) error {
		return tx.QueryRow(ctx, `SELECT install_id FROM plugin_deliveries WHERE workspace_id = $1 AND id = $2`, a.Workspace, a.Delivery).Scan(&install)
	})
	if errors.Is(err, pgx.ErrNoRows) {
		return nil // uninstalled or pruned
	} else if err != nil {
		return lastAttemptFailed(ctx, conn, job, err)
	}
	var locked bool
	if err := conn.QueryRow(ctx, `SELECT pg_try_advisory_lock($1, hashtext($2))`, pluginLockClass, install.String()).Scan(&locked); err != nil {
		return lastAttemptFailed(ctx, conn, job, err)
	}
	if !locked {
		return river.JobSnooze(lockMissSnooze(job.Metadata))
	}
	defer func() {
		if _, err := conn.Exec(context.WithoutCancel(ctx), `SELECT pg_advisory_unlock($1, hashtext($2))`, pluginLockClass, install.String()); err != nil {
			_ = conn.Conn().Close(context.WithoutCancel(ctx)) // closing the session releases the lock
		}
	}()
	send, err := s.prepareWebhook(ctx, conn, a)
	if err != nil {
		return lastAttemptFailed(ctx, conn, job, err)
	} else if send == nil {
		return nil
	}
	ts := strconv.FormatInt(time.Now().Unix(), 10)
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, send.endpoint, bytes.NewReader(send.body))
	if err != nil {
		return river.JobCancel(err)
	}
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("User-Agent", "schoty-webhooks")
	req.Header.Set("Schoty-Webhook-Id", send.id.String())
	req.Header.Set("Schoty-Webhook-Timestamp", ts)
	req.Header.Set("Schoty-Webhook-Signature", plugin.Signature(send.secret, send.id.String(), ts, send.body))
	status, code, retry := "delivered", (*int32)(nil), false
	var dropReason, lastError *string
	res, err := s.plugins.HTTP.Do(req)
	switch {
	case err != nil && plugin.Refused(err):
		status, dropReason = "dropped", new("endpoint_not_allowed")
		log.Warn("plugin webhook endpoint refused by the address policy", "workspace", a.Workspace, "delivery", a.Delivery)
	case err != nil:
		status, retry, lastError = "retrying", true, new(plugin.NoAnswer(err))
	default:
		_ = res.Body.Close()
		c := int32(res.StatusCode)
		code = &c
		switch {
		case res.StatusCode/100 == 2:
		case res.StatusCode == http.StatusTooManyRequests || res.StatusCode >= 500:
			status, retry = "retrying", true
		default:
			status, dropReason = "dropped", new("endpoint_refused")
		}
	}
	if retry && job.Attempt >= job.MaxAttempts {
		status = "failed"
	}
	err = db.InWorkspaceTx(ctx, conn, a.Workspace, func(tx pgx.Tx) error {
		var install uuid.UUID
		err := tx.QueryRow(ctx, `UPDATE plugin_deliveries SET status = $3, attempts = attempts + 1, response_code = $4, drop_reason = $5, last_error = $6, updated_at = now()
			WHERE workspace_id = $1 AND id = $2 RETURNING install_id`, a.Workspace, a.Delivery, status, code, dropReason, lastError).Scan(&install)
		if errors.Is(err, pgx.ErrNoRows) {
			return nil
		} else if err != nil {
			return err
		}
		// Keep the newest 100 deliveries of the install; unfinished ones are never pruned.
		_, err = tx.Exec(ctx, `DELETE FROM plugin_deliveries WHERE workspace_id = $1 AND install_id = $2 AND status NOT IN ('pending', 'retrying')
			AND id < (SELECT id FROM plugin_deliveries WHERE workspace_id = $1 AND install_id = $2 ORDER BY id DESC OFFSET 99 LIMIT 1)`, a.Workspace, install)
		return err
	})
	if err != nil {
		return err
	}
	if retry && status == "retrying" {
		return errors.New("plugin webhook: endpoint unavailable")
	}
	return nil
}

// pluginLockClass is the first key of the per-install advisory lock.
const pluginLockClass = 0x5c0e

// lockMissSnooze doubles the wait for each earlier snooze of the job (River counts them
// in its metadata): 1 s, 2 s, 4 s … up to a minute, so a backlog behind one slow
// endpoint does not poll it every second.
func lockMissSnooze(metadata []byte) time.Duration {
	var m struct {
		Snoozes int `json:"snoozes"`
	}
	_ = json.Unmarshal(metadata, &m)
	return min(time.Second<<min(max(m.Snoozes, 0), 6), time.Minute)
}

// lastAttemptFailed marks the delivery failed when err ends its last attempt, so it is
// pruned like other finished deliveries, and returns err for River.
func lastAttemptFailed(ctx context.Context, conn db.Beginner, job *river.Job[plugin.DeliveryArgs], err error) error {
	if job.Attempt < job.MaxAttempts {
		return err
	}
	ctx = context.WithoutCancel(ctx)
	_ = db.InWorkspaceTx(ctx, conn, job.Args.Workspace, func(tx pgx.Tx) error {
		_, err := tx.Exec(ctx, `UPDATE plugin_deliveries SET status = 'failed', attempts = attempts + 1, updated_at = now()
			WHERE workspace_id = $1 AND id = $2 AND status IN ('pending', 'retrying')`, job.Args.Workspace, job.Args.Delivery)
		return err
	})
	return err
}

type pluginWorker struct {
	river.WorkerDefaults[plugin.DeliveryArgs]
	s   *Service
	log *slog.Logger
}

func (*pluginWorker) Timeout(*river.Job[plugin.DeliveryArgs]) time.Duration { return 30 * time.Second }

// NextRetry doubles the delay from RetryBase: 30 s, 1, 2, 4, 8, 16 and 32 minutes.
func (w *pluginWorker) NextRetry(job *river.Job[plugin.DeliveryArgs]) time.Time {
	base := 30 * time.Second
	if w.s.plugins != nil && w.s.plugins.RetryBase > 0 {
		base = w.s.plugins.RetryBase
	}
	return time.Now().Add(base << min(job.Attempt-1, 10))
}

func (w *pluginWorker) Work(ctx context.Context, job *river.Job[plugin.DeliveryArgs]) error {
	if w.s.plugins == nil || len(w.s.plugins.MasterKey) != 32 {
		return river.JobCancel(ErrPluginsUnavailable)
	}
	return w.s.deliverWebhook(ctx, w.log, job)
}

// RegisterPlugins adds the webhook delivery worker. Without plugins enabled it cancels
// leftover jobs.
func (s *Service) RegisterPlugins(cfg *river.Config) {
	log := cfg.Logger
	if log == nil {
		log = slog.New(slog.DiscardHandler)
	}
	river.AddWorker(cfg.Workers, &pluginWorker{s: s, log: log})
	cfg.Queues[plugin.Queue] = river.QueueConfig{MaxWorkers: 8}
}
