package tenancy

import (
	"context"
	"crypto/aes"
	"crypto/cipher"
	"crypto/rand"
	"crypto/x509"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"net"
	"net/http"
	"net/url"
	"strconv"
	"strings"
	"sync"
	"time"

	"schoty/internal/api"
	"schoty/internal/automation"
	"schoty/internal/db/sqlcdb"
	"schoty/internal/git"
	"schoty/internal/git/github"
	"schoty/internal/git/gitlab"
	"schoty/internal/ratelimit"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"
)

var (
	ErrGitUnavailable = errors.New("git: integration needs the instance master key")
	ErrGitInvalid     = errors.New("git: invalid connection settings")
	ErrGitCredential  = errors.New("git: the host rejected the credential")
	ErrGitRemote      = errors.New("git: not found on the host or not readable with this connection")
	ErrGitUnmapped    = errors.New("git: repository is not mapped to the issue's project")
	ErrGitExists      = errors.New("git: already added")
	ErrGitPaused      = errors.New("git: connection is paused")
	ErrGitRefreshBusy = errors.New("git: too many refreshes; try again in a minute")
	ErrGitHostRefused = errors.New("git: host resolves to a non-public address that is not allowed")
	ErrGitTLS         = errors.New("git: host certificate is not trusted")
	ErrGitLinkTarget  = errors.New("git: a link names exactly one pull request or commit")
)

// GitRateLimited carries GitHub's retry time to the caller.
type GitRateLimited struct{ Until time.Time }

func (e GitRateLimited) Error() string {
	return "git: host rate limit until " + e.Until.UTC().Format(time.RFC3339)
}

// GitConfig enables the Git integration. MasterKey seals credentials; HTTP is the
// SSRF-guarded client from git.HTTPClient.
type GitConfig struct {
	MasterKey []byte
	HTTP      *http.Client
	// WebhookHTTP sends automation webhooks. It must not use the Git private-host
	// allowlist, which only workspace admins can direct requests to; nil means a
	// client that refuses every non-public address.
	WebhookHTTP *http.Client
}

type gitState struct {
	GitConfig
	apps    sync.Map           // connection id + version -> *github.AppInstallation (token cache)
	refresh *ratelimit.Limiter // manual refreshes per user, and CI reads per agent run: each spends the workspace's GitHub quota
}

// EnableGit turns on the Git integration.
func (s *Service) EnableGit(c GitConfig) {
	s.git = &gitState{GitConfig: c, refresh: ratelimit.New(10, time.Minute)}
}

func (g *gitState) webhookClient() *http.Client {
	if g.WebhookHTTP != nil {
		return g.WebhookHTTP
	}
	return git.HTTPClient(nil)
}

func (g *gitState) seal(plain []byte, aad string) ([]byte, error) {
	if g == nil {
		return nil, ErrGitUnavailable
	}
	return sealSecret(g.MasterKey, plain, aad, ErrGitUnavailable)
}

func (g *gitState) open(sealed []byte, aad string) ([]byte, error) {
	if g == nil {
		return nil, ErrGitUnavailable
	}
	return openSecret(g.MasterKey, sealed, aad, ErrGitUnavailable)
}

// sealSecret encrypts plain with the instance master key (AES-256-GCM, random nonce,
// aad binding it to its row); missing is returned without a 32-byte key.
func sealSecret(key, plain []byte, aad string, missing error) ([]byte, error) {
	if len(key) != 32 {
		return nil, missing
	}
	block, _ := aes.NewCipher(key)
	gcm, err := cipher.NewGCM(block)
	if err != nil {
		return nil, err
	}
	nonce := make([]byte, gcm.NonceSize())
	_, _ = rand.Read(nonce)
	return gcm.Seal(nonce, nonce, plain, []byte(aad)), nil
}

func openSecret(key, sealed []byte, aad string, missing error) ([]byte, error) {
	if len(key) != 32 {
		return nil, missing
	}
	block, _ := aes.NewCipher(key)
	gcm, err := cipher.NewGCM(block)
	if err != nil || len(sealed) < gcm.NonceSize() {
		return nil, errors.New("tenancy: corrupt sealed value")
	}
	return gcm.Open(nil, sealed[:gcm.NonceSize()], sealed[gcm.NonceSize():], []byte(aad))
}

func credentialAAD(workspace, id uuid.UUID) string {
	return "git-credential:" + workspace.String() + ":" + id.String()
}
func webhookAAD(workspace, id uuid.UUID) string {
	return "git-webhook:" + workspace.String() + ":" + id.String()
}

type gitConnection struct {
	WorkspaceID, ID           uuid.UUID
	Name, Provider, Kind      string
	BaseURL                   string
	Credential, WebhookSecret []byte
	AppID, InstallationID     *int64
	PollInterval              int32
	Paused, BranchCreation    bool
	BranchTemplate            string
	LastOkAt                  *time.Time
	LastError                 *string
	CreatedAt                 time.Time
	Version                   int64
}

const connectionColumns = `workspace_id, id, name, kind, base_url, credential, webhook_secret, app_id, installation_id,
	poll_interval_seconds, paused, last_ok_at, last_error, created_at, version, provider, branch_creation, branch_template`

func scanConnection(row pgx.Row) (gitConnection, error) {
	var c gitConnection
	err := row.Scan(&c.WorkspaceID, &c.ID, &c.Name, &c.Kind, &c.BaseURL, &c.Credential, &c.WebhookSecret, &c.AppID, &c.InstallationID,
		&c.PollInterval, &c.Paused, &c.LastOkAt, &c.LastError, &c.CreatedAt, &c.Version, &c.Provider, &c.BranchCreation, &c.BranchTemplate)
	if errors.Is(err, pgx.ErrNoRows) {
		return c, ErrNotFound
	}
	return c, err
}

func (c gitConnection) value() api.GitConnection {
	return api.GitConnection{Id: c.ID, Name: c.Name, Provider: api.GitProvider(c.Provider), Kind: api.GitConnectionKind(c.Kind), BaseUrl: c.BaseURL, AppId: c.AppID,
		InstallationId: c.InstallationID, PollIntervalSeconds: c.PollInterval, Paused: c.Paused, BranchCreation: c.BranchCreation, BranchTemplate: c.BranchTemplate, LastOkAt: c.LastOkAt, LastError: c.LastError,
		WebhookPath: fmt.Sprintf("/api/v4/workspaces/%s/git/connections/%s/webhook", c.WorkspaceID, c.ID), CreatedAt: c.CreatedAt, Version: c.Version}
}

// webHost is where the connection's repositories live in a browser: github.com for the
// public GitHub API, otherwise the API host itself (Enterprise Server, GitLab).
func (c gitConnection) webHost() string {
	u, err := url.Parse(c.BaseURL)
	if err != nil {
		return ""
	}
	if u.Hostname() == "api.github.com" {
		return "github.com"
	}
	return u.Host
}

// remoteURL accepts only https URLs on the connection's web host, so a forged delivery
// or hostile server cannot plant links to other sites or schemes.
func (c gitConnection) remoteURL(raw string) bool {
	u, err := url.Parse(raw)
	return err == nil && u.Scheme == "https" && u.User == nil && u.Host != "" && strings.EqualFold(u.Host, c.webHost())
}

// client builds the provider client for a stored connection.
func (g *gitState) client(c gitConnection) (git.Provider, error) {
	base, err := git.ParseBaseURL(c.BaseURL)
	if err != nil {
		return nil, err
	}
	secret, err := g.open(c.Credential, credentialAAD(c.WorkspaceID, c.ID))
	if err != nil {
		return nil, err
	}
	if c.Provider == "gitlab" {
		return &gitlab.Client{Base: base, HTTP: g.HTTP, Token: string(secret)}, nil
	}
	gc := &github.Client{Base: base, HTTP: g.HTTP}
	if c.Kind == "pat" {
		gc.Tokens = github.StaticToken(secret)
		return gc, nil
	}
	key, err := github.ParseAppKey(secret)
	if err != nil {
		return nil, err
	}
	app := &github.AppInstallation{Base: base, HTTP: g.HTTP, AppID: *c.AppID, InstallationID: *c.InstallationID, Key: key}
	if c.Version <= 0 { // a credential being checked before it is stored: never cached
		gc.Tokens = app
		return gc, nil
	}
	cacheKey := c.ID.String() + "/" + strconv.FormatInt(c.Version, 10)
	if v, ok := g.apps.Load(cacheKey); ok {
		gc.Tokens = v.(*github.AppInstallation)
		return gc, nil
	}
	v, _ := g.apps.LoadOrStore(cacheKey, app)
	gc.Tokens = v.(*github.AppInstallation)
	return gc, nil
}

// GitFieldError is ErrGitInvalid about one field, with what is wrong with it.
type GitFieldError struct{ Field, Code, Message string }

func (e GitFieldError) Error() string        { return "tenancy: git connection " + e.Field + ": " + e.Code }
func (e GitFieldError) Is(target error) bool { return target == ErrGitInvalid }

// gitSecret is the token or App key as it is stored. One without a value is refused here: the host would answer public
// requests without it (QA P22-001).
func gitSecret(kind string, token, key *string) ([]byte, error) {
	if kind == "pat" {
		secret := strings.TrimSpace(*token)
		if secret == "" {
			return nil, GitFieldError{"token", "required", "Enter the access token."}
		}
		return []byte(secret), nil
	}
	if strings.TrimSpace(*key) == "" {
		return nil, GitFieldError{"privateKey", "required", "Enter the App's private key."}
	}
	if _, err := github.ParseAppKey([]byte(*key)); err != nil {
		return nil, GitFieldError{"privateKey", "invalid", "Paste the App's RSA private key as GitHub gives it, from “-----BEGIN” to “-----END”."}
	}
	return []byte(*key), nil
}

// GitHostUnreachable: the Git host's name has no address, or nothing answered there.
type GitHostUnreachable struct{ Host string }

func (e GitHostUnreachable) Error() string { return "tenancy: git host unreachable: " + e.Host }

// unreachable names the host of a request that got no answer because its name did not resolve or the connection failed.
func unreachable(err error) (GitHostUnreachable, bool) {
	var request *url.Error
	var network net.Error // *net.DNSError and *net.OpError included
	if !errors.As(err, &request) || !errors.As(request.Err, &network) {
		return GitHostUnreachable{}, false
	}
	u, parseErr := url.Parse(request.URL)
	if parseErr != nil {
		return GitHostUnreachable{}, false
	}
	return GitHostUnreachable{Host: u.Hostname()}, true
}

func gitRemoteError(err error) error {
	var rl *git.RateLimitError
	switch {
	case errors.As(err, &rl):
		return GitRateLimited{Until: rl.Until}
	case errors.Is(err, git.ErrUnauthorized):
		return ErrGitCredential
	case errors.Is(err, git.ErrNotFound):
		return ErrGitRemote
	case errors.Is(err, git.ErrNonPublic):
		return ErrGitHostRefused
	}
	var unknown x509.UnknownAuthorityError
	var invalid x509.CertificateInvalidError
	var host x509.HostnameError
	if errors.As(err, &unknown) || errors.As(err, &invalid) || errors.As(err, &host) {
		return ErrGitTLS
	}
	if none, ok := unreachable(err); ok && !errors.Is(err, context.Canceled) {
		return none
	}
	return err
}

// checkCredential proves the credential works with the provider.
func checkCredential(ctx context.Context, gc git.Provider) error {
	return gitRemoteError(gc.CheckCredential(ctx))
}

// CreateGitConnection stores a checked connection and returns the one-time webhook secret.
func (s *Service) CreateGitConnection(ctx context.Context, actor, workspace uuid.UUID, meta AuditMeta, in api.GitConnectionCreate) (api.GitConnection, string, error) {
	if s.git == nil {
		return api.GitConnection{}, "", ErrGitUnavailable
	}
	if err := s.inManagedWorkspace(ctx, actor, workspace, false, func(*tenantTx, Workspace) error { return nil }); err != nil {
		return api.GitConnection{}, "", err
	}
	c := gitConnection{WorkspaceID: workspace, ID: uuid.Must(uuid.NewV7()), Name: strings.TrimSpace(in.Name), Provider: "github", Kind: string(in.Kind), BaseURL: github.DefaultAPI, PollInterval: 300}
	if in.Provider != nil && *in.Provider == api.Gitlab {
		c.Provider, c.BaseURL = "gitlab", gitlab.DefaultAPI
	} else if in.Provider != nil && *in.Provider != api.Github {
		return api.GitConnection{}, "", ErrGitInvalid
	}
	if in.BaseUrl != nil {
		c.BaseURL = strings.TrimRight(*in.BaseUrl, "/")
	}
	if in.PollIntervalSeconds != nil {
		c.PollInterval = *in.PollIntervalSeconds
	}
	var secret []byte
	var err error
	switch {
	case c.Name == "" || len(c.Name) > 100 || c.PollInterval < 60 || c.PollInterval > 86400:
		return api.GitConnection{}, "", ErrGitInvalid
	case c.Kind == "pat" && in.Token != nil && in.AppId == nil && in.PrivateKey == nil:
		secret, err = gitSecret(c.Kind, in.Token, nil)
	case c.Kind == "app" && c.Provider == "github" && in.Token == nil && in.AppId != nil && in.InstallationId != nil && in.PrivateKey != nil && *in.AppId > 0 && *in.InstallationId > 0:
		secret, err = gitSecret(c.Kind, nil, in.PrivateKey)
		c.AppID, c.InstallationID = in.AppId, in.InstallationId
	default:
		return api.GitConnection{}, "", ErrGitInvalid
	}
	if err != nil {
		return api.GitConnection{}, "", err
	}
	if _, err := git.ParseBaseURL(c.BaseURL); err != nil {
		return api.GitConnection{}, "", ErrGitInvalid
	}
	if err = lineText("name", c.Name, ""); err != nil {
		return api.GitConnection{}, "", err
	}
	if c.Credential, err = s.git.seal(secret, credentialAAD(workspace, c.ID)); err != nil {
		return api.GitConnection{}, "", err
	}
	hookRaw := make([]byte, 32)
	_, _ = rand.Read(hookRaw)
	hook := hex.EncodeToString(hookRaw)
	if c.WebhookSecret, err = s.git.seal([]byte(hook), webhookAAD(workspace, c.ID)); err != nil {
		return api.GitConnection{}, "", err
	}
	gc, err := s.git.client(c)
	if err != nil {
		return api.GitConnection{}, "", ErrGitInvalid
	}
	if err := checkCredential(ctx, gc); err != nil {
		return api.GitConnection{}, "", err
	}
	now := time.Now()
	c.LastOkAt = &now
	err = s.inManagedWorkspace(ctx, actor, workspace, true, func(q *tenantTx, _ Workspace) error {
		if err := checkNameFree(ctx, q, "Git connection", `SELECT FROM git_connections WHERE workspace_id = $1 AND lower(name) = lower($2)`, workspace, c.Name); err != nil {
			return err
		}
		row := q.tx.QueryRow(ctx, `INSERT INTO git_connections (workspace_id, id, name, kind, base_url, credential, webhook_secret, app_id,
			installation_id, poll_interval_seconds, last_ok_at, created_by, provider) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13) RETURNING `+connectionColumns,
			workspace, c.ID, c.Name, c.Kind, c.BaseURL, c.Credential, c.WebhookSecret, c.AppID, c.InstallationID, c.PollInterval, now, actor, c.Provider)
		var err error
		if c, err = scanConnection(row); err != nil {
			return err
		}
		return gitAudit(ctx, q, actor, meta, workspace, "git_connection.created", "git_connection", c.ID, map[string]any{"provider": c.Provider, "kind": c.Kind, "base_url": c.BaseURL})
	})
	return c.value(), hook, err
}

func gitAudit(ctx context.Context, q *tenantTx, actor uuid.UUID, meta AuditMeta, workspace uuid.UUID, action, resource string, id uuid.UUID, details map[string]any) error {
	raw := []byte("{}")
	if details != nil {
		raw, _ = json.Marshal(details)
	}
	target := id.String()
	row := sqlcdb.InsertAuditParams{ActorUserID: &actor, WorkspaceID: &workspace, Action: action, TargetType: &resource, TargetID: &target, Details: raw}
	meta.apply(&row)
	return q.InsertAudit(ctx, row)
}

// ListGitConnections returns the workspace's connections to its owners and admins.
func (s *Service) ListGitConnections(ctx context.Context, actor, workspace uuid.UUID) ([]api.GitConnection, error) {
	var out []api.GitConnection
	err := s.inManagedWorkspace(ctx, actor, workspace, false, func(q *tenantTx, _ Workspace) error {
		rows, err := q.tx.Query(ctx, `SELECT `+connectionColumns+` FROM git_connections WHERE workspace_id = $1 ORDER BY created_at`, workspace)
		if err != nil {
			return err
		}
		defer rows.Close()
		for rows.Next() {
			c, err := scanConnection(rows)
			if err != nil {
				return err
			}
			out = append(out, c.value())
		}
		return rows.Err()
	})
	return out, err
}

// UpdateGitConnection changes settings or replaces the credential (checked first).
func (s *Service) UpdateGitConnection(ctx context.Context, actor, workspace, id uuid.UUID, meta AuditMeta, in api.GitConnectionUpdate) (api.GitConnection, error) {
	if s.git == nil {
		return api.GitConnection{}, ErrGitUnavailable
	}
	var current gitConnection
	err := s.inManagedWorkspace(ctx, actor, workspace, false, func(q *tenantTx, _ Workspace) error {
		var err error
		current, err = scanConnection(q.tx.QueryRow(ctx, `SELECT `+connectionColumns+` FROM git_connections WHERE workspace_id = $1 AND id = $2`, workspace, id))
		return err
	})
	if err != nil {
		return api.GitConnection{}, err
	}
	var sealed []byte
	if in.Token != nil || in.PrivateKey != nil {
		if (current.Kind == "pat") != (in.Token != nil) || (current.Kind == "app") != (in.PrivateKey != nil) {
			return api.GitConnection{}, ErrGitInvalid
		}
		secret, err := gitSecret(current.Kind, in.Token, in.PrivateKey)
		if err != nil {
			return api.GitConnection{}, err
		}
		if sealed, err = s.git.seal(secret, credentialAAD(workspace, id)); err != nil {
			return api.GitConnection{}, err
		}
		probe := current
		probe.Credential, probe.Version = sealed, -1
		gc, err := s.git.client(probe)
		if err != nil {
			return api.GitConnection{}, ErrGitInvalid
		}
		if err := checkCredential(ctx, gc); err != nil {
			return api.GitConnection{}, err
		}
	}
	// A bad branch template gets its own message (A11-5).
	if in.BranchTemplate != nil && git.ValidateBranchTemplate(*in.BranchTemplate) != nil {
		return api.GitConnection{}, git.ErrBranchTemplate
	}
	if in.Name != nil && (strings.TrimSpace(*in.Name) == "" || len(*in.Name) > 100) ||
		in.PollIntervalSeconds != nil && (*in.PollIntervalSeconds < 60 || *in.PollIntervalSeconds > 86400) {
		return api.GitConnection{}, ErrGitInvalid
	}
	var out gitConnection
	err = s.inManagedWorkspace(ctx, actor, workspace, true, func(q *tenantTx, _ Workspace) error {
		var name *string
		if in.Name != nil {
			n := strings.TrimSpace(*in.Name)
			name = &n
			var current string
			if err := q.tx.QueryRow(ctx, `SELECT name FROM git_connections WHERE workspace_id = $1 AND id = $2`, workspace, id).Scan(&current); errors.Is(err, pgx.ErrNoRows) {
				return ErrNotFound
			} else if err != nil {
				return err
			}
			if err := lineText("name", n, current); err != nil {
				return err
			}
			if err := checkNameFree(ctx, q, "Git connection", `SELECT FROM git_connections WHERE workspace_id = $1 AND lower(name) = lower($2) AND id <> $3`, workspace, n, id); err != nil {
				return err
			}
		}
		row := q.tx.QueryRow(ctx, `UPDATE git_connections SET name = COALESCE($3, name), paused = COALESCE($4, paused),
			poll_interval_seconds = COALESCE($5, poll_interval_seconds), credential = COALESCE($6, credential),
			last_error = CASE WHEN $6::bytea IS NULL THEN last_error END, branch_creation = COALESCE($7, branch_creation),
			branch_template = COALESCE($8, branch_template), version = version + 1
			WHERE workspace_id = $1 AND id = $2 RETURNING `+connectionColumns, workspace, id, name, in.Paused, in.PollIntervalSeconds, sealed, in.BranchCreation, in.BranchTemplate)
		var err error
		if out, err = scanConnection(row); err != nil {
			return err
		}
		if in.Paused != nil && !*in.Paused {
			// Resuming polls every repository on the next tick.
			if _, err := q.tx.Exec(ctx, `UPDATE git_repositories SET next_poll_at = now() WHERE workspace_id = $1 AND connection_id = $2`, workspace, id); err != nil {
				return err
			}
		}
		return gitAudit(ctx, q, actor, meta, workspace, "git_connection.updated", "git_connection", id,
			map[string]any{"credential_replaced": sealed != nil, "paused": in.Paused, "branch_creation": in.BranchCreation, "branch_template": in.BranchTemplate})
	})
	return out.value(), err
}

// DeleteGitConnection removes the connection and everything derived from it.
func (s *Service) DeleteGitConnection(ctx context.Context, actor, workspace, id uuid.UUID, meta AuditMeta) error {
	return s.inManagedWorkspace(ctx, actor, workspace, true, func(q *tenantTx, _ Workspace) error {
		tag, err := q.tx.Exec(ctx, `DELETE FROM git_connections WHERE workspace_id = $1 AND id = $2`, workspace, id)
		if err != nil {
			return err
		}
		if tag.RowsAffected() == 0 {
			return ErrNotFound
		}
		return gitAudit(ctx, q, actor, meta, workspace, "git_connection.deleted", "git_connection", id, nil)
	})
}

const repositoryColumns = `id, connection_id, provider_repo_id, full_name, html_url, last_polled_at, rate_limited_until, last_error`

func scanRepository(row pgx.Row) (api.GitRepository, error) {
	var r api.GitRepository
	err := row.Scan(&r.Id, &r.ConnectionId, &r.ProviderRepoId, &r.FullName, &r.HtmlUrl, &r.LastPolledAt, &r.RateLimitedUntil, &r.LastError)
	if errors.Is(err, pgx.ErrNoRows) {
		return r, ErrNotFound
	}
	return r, err
}

// AddGitRepository resolves the repository path with the host and stores its stable id.
func (s *Service) AddGitRepository(ctx context.Context, actor, workspace uuid.UUID, meta AuditMeta, in api.GitRepositoryCreate) (api.GitRepository, error) {
	if s.git == nil {
		return api.GitRepository{}, ErrGitUnavailable
	}
	var c gitConnection
	err := s.inManagedWorkspace(ctx, actor, workspace, false, func(q *tenantTx, _ Workspace) error {
		var err error
		c, err = scanConnection(q.tx.QueryRow(ctx, `SELECT `+connectionColumns+` FROM git_connections WHERE workspace_id = $1 AND id = $2`, workspace, in.ConnectionId))
		return err
	})
	if err != nil {
		return api.GitRepository{}, err
	}
	gc, err := s.git.client(c)
	if err != nil {
		return api.GitRepository{}, err
	}
	remote, err := gc.RepoByName(ctx, in.FullName)
	if err != nil {
		return api.GitRepository{}, gitRemoteError(err)
	}
	if !c.remoteURL(remote.HTMLURL) {
		return api.GitRepository{}, ErrGitRemote
	}
	var out api.GitRepository
	err = s.inManagedWorkspace(ctx, actor, workspace, true, func(q *tenantTx, _ Workspace) error {
		row := q.tx.QueryRow(ctx, `INSERT INTO git_repositories (workspace_id, connection_id, provider_repo_id, full_name, html_url, commits_since)
			VALUES ($1, $2, $3, $4, $5, now() - interval '7 days') ON CONFLICT DO NOTHING RETURNING `+repositoryColumns,
			workspace, c.ID, remote.ID, remote.FullName, remote.HTMLURL)
		var err error
		if out, err = scanRepository(row); errors.Is(err, ErrNotFound) {
			return ErrGitExists
		} else if err != nil {
			return err
		}
		return gitAudit(ctx, q, actor, meta, workspace, "git_repository.added", "git_repository", out.Id, map[string]any{"full_name": remote.FullName})
	})
	return out, err
}

func (s *Service) ListGitRepositories(ctx context.Context, actor, workspace uuid.UUID) ([]api.GitRepository, error) {
	var out []api.GitRepository
	err := s.inManagedWorkspace(ctx, actor, workspace, false, func(q *tenantTx, _ Workspace) error {
		rows, err := q.tx.Query(ctx, `SELECT `+repositoryColumns+` FROM git_repositories WHERE workspace_id = $1 ORDER BY full_name, id`, workspace)
		if err != nil {
			return err
		}
		defer rows.Close()
		for rows.Next() {
			r, err := scanRepository(rows)
			if err != nil {
				return err
			}
			out = append(out, r)
		}
		return rows.Err()
	})
	return out, err
}

func (s *Service) RemoveGitRepository(ctx context.Context, actor, workspace, id uuid.UUID, meta AuditMeta) error {
	return s.inManagedWorkspace(ctx, actor, workspace, true, func(q *tenantTx, _ Workspace) error {
		issues, err := linkedIssues(ctx, q, workspace, `repository_id = $2`, id)
		if err != nil {
			return err
		}
		tag, err := q.tx.Exec(ctx, `DELETE FROM git_repositories WHERE workspace_id = $1 AND id = $2`, workspace, id)
		if err != nil {
			return err
		}
		if tag.RowsAffected() == 0 {
			return ErrNotFound
		}
		if err := linksChanged(ctx, q, workspace, issues...); err != nil {
			return err
		}
		return gitAudit(ctx, q, actor, meta, workspace, "git_repository.removed", "git_repository", id, nil)
	})
}

// ListProjectRepositories returns repositories mapped to a readable project.
func (s *Service) ListProjectRepositories(ctx context.Context, actor, workspace, project uuid.UUID) ([]api.ProjectRepository, error) {
	var out []api.ProjectRepository
	err := s.inWorkspace(ctx, actor, workspace, false, getWorkspace, func(q *tenantTx, current Workspace) error {
		if _, err := getProject(ctx, q, actor, workspace, project, current.policy()); err != nil {
			return err
		}
		rows, err := q.tx.Query(ctx, `SELECT r.id, r.full_name, r.html_url FROM project_repositories m
			JOIN git_repositories r ON (r.workspace_id, r.id) = (m.workspace_id, m.repository_id)
			WHERE m.workspace_id = $1 AND m.project_id = $2 ORDER BY r.full_name`, workspace, project)
		if err != nil {
			return err
		}
		out, err = pgx.CollectRows(rows, func(r pgx.CollectableRow) (api.ProjectRepository, error) {
			var p api.ProjectRepository
			return p, r.Scan(&p.Id, &p.FullName, &p.HtmlUrl)
		})
		return err
	})
	return out, err
}

// SetProjectRepository maps (or unmaps) a repository for a project; workspace owners and admins.
func (s *Service) SetProjectRepository(ctx context.Context, actor, workspace, project, repository uuid.UUID, meta AuditMeta, mapped bool) error {
	return s.inManagedWorkspace(ctx, actor, workspace, true, func(q *tenantTx, current Workspace) error {
		if _, err := getProject(ctx, q, actor, workspace, project, current.policy()); err != nil {
			return err
		}
		var exists bool
		if err := q.tx.QueryRow(ctx, `SELECT EXISTS (SELECT 1 FROM git_repositories WHERE workspace_id = $1 AND id = $2)`, workspace, repository).Scan(&exists); err != nil {
			return err
		}
		if !exists {
			return ErrNotFound
		}
		action := "git_repository.mapped"
		if mapped {
			if _, err := q.tx.Exec(ctx, `INSERT INTO project_repositories (workspace_id, project_id, repository_id) VALUES ($1, $2, $3)
				ON CONFLICT DO NOTHING`, workspace, project, repository); err != nil {
				return err
			}
			// Poll soon so existing pull requests with keys link.
			if _, err := q.tx.Exec(ctx, `UPDATE git_repositories SET next_poll_at = now(), pulls_etag = NULL WHERE workspace_id = $1 AND id = $2`, workspace, repository); err != nil {
				return err
			}
		} else {
			action = "git_repository.unmapped"
			issues, err := linkedIssues(ctx, q, workspace, `repository_id = $2 AND issue_id IN (SELECT id FROM issues WHERE workspace_id = $1 AND project_id = $3)`, repository, project)
			if err != nil {
				return err
			}
			if _, err := q.tx.Exec(ctx, `DELETE FROM git_links WHERE workspace_id = $1 AND repository_id = $2
				AND issue_id IN (SELECT id FROM issues WHERE workspace_id = $1 AND project_id = $3)`, workspace, repository, project); err != nil {
				return err
			}
			if _, err := q.tx.Exec(ctx, `DELETE FROM project_repositories WHERE workspace_id = $1 AND project_id = $2 AND repository_id = $3`, workspace, project, repository); err != nil {
				return err
			}
			if err := linksChanged(ctx, q, workspace, issues...); err != nil {
				return err
			}
		}
		return gitAudit(ctx, q, actor, meta, workspace, action, "project", project, map[string]any{"repository_id": repository})
	})
}

func linkedIssues(ctx context.Context, q *tenantTx, workspace uuid.UUID, where string, args ...any) ([]uuid.UUID, error) {
	rows, err := q.tx.Query(ctx, `SELECT DISTINCT issue_id FROM git_links WHERE workspace_id = $1 AND `+where, append([]any{workspace}, args...)...)
	if err != nil {
		return nil, err
	}
	return pgx.CollectRows(rows, pgx.RowTo[uuid.UUID])
}

// linksChanged tells subscribed clients that an issue's links changed. Delivery is
// authorized like other issue events.
func linksChanged(ctx context.Context, q *tenantTx, workspace uuid.UUID, issues ...uuid.UUID) error {
	for _, id := range issues {
		if err := q.writer.Append(ctx, q.tx, sqlcdb.AppendTenantEventParams{WorkspaceID: workspace, Type: "issue.git_links_changed", ResourceType: "issue", ResourceID: id}); err != nil {
			return err
		}
	}
	return nil
}

const linkColumns = `l.id, l.issue_id, l.repository_id, r.full_name, l.kind, l.remote_id, l.url, l.title, l.state, l.head_sha, l.ci_status,
	l.source, l.remote_updated_at, l.refreshed_at, l.ci_updated_at,
	(l.state IN ('open', 'draft') AND l.ci_updated_at < now() - make_interval(secs => 2 * c.poll_interval_seconds)) IS TRUE`

func scanLinks(rows pgx.Rows) ([]api.GitLink, error) {
	return pgx.CollectRows(rows, func(r pgx.CollectableRow) (api.GitLink, error) {
		var l api.GitLink
		var state, ci *string
		err := r.Scan(&l.Id, &l.IssueId, &l.RepositoryId, &l.RepositoryName, &l.Kind, &l.RemoteId, &l.Url, &l.Title, &state, &l.HeadSha, &ci,
			&l.Source, &l.RemoteUpdatedAt, &l.RefreshedAt, &l.CiUpdatedAt, &l.CiStale)
		if state != nil {
			v := api.GitLinkState(*state)
			l.State = &v
		}
		if ci != nil {
			v := api.GitLinkCiStatus(*ci)
			l.CiStatus = &v
		}
		return l, err
	})
}

func issueLinks(ctx context.Context, q *tenantTx, workspace, issue uuid.UUID) ([]api.GitLink, error) {
	rows, err := q.tx.Query(ctx, `SELECT `+linkColumns+` FROM git_links l JOIN git_repositories r ON (r.workspace_id, r.id) = (l.workspace_id, l.repository_id)
		JOIN git_connections c ON (c.workspace_id, c.id) = (r.workspace_id, r.connection_id)
		WHERE l.workspace_id = $1 AND l.issue_id = $2 ORDER BY l.kind DESC, l.created_at`, workspace, issue)
	if err != nil {
		return nil, err
	}
	links, err := scanLinks(rows)
	if err != nil {
		return nil, err
	}
	if links == nil {
		links = []api.GitLink{}
	}
	return links, linkChecks(ctx, q, workspace, links)
}

// ListIssueGitLinks returns links of a readable issue.
func (s *Service) ListIssueGitLinks(ctx context.Context, actor, workspace, issue uuid.UUID) ([]api.GitLink, error) {
	var out []api.GitLink
	err := s.inCollaboration(ctx, actor, workspace, issue, false, func(m issueMutation, _ sqlcdb.Issue, _ Project) error {
		var err error
		out, err = issueLinks(ctx, m.q, workspace, issue)
		return err
	})
	return out, err
}

// connectionForRepository loads a mapped repository and its connection for an issue's project.
func connectionForRepository(ctx context.Context, q *tenantTx, workspace, repository, project uuid.UUID) (gitConnection, int64, error) {
	var providerID int64
	var connID uuid.UUID
	err := q.tx.QueryRow(ctx, `SELECT r.provider_repo_id, r.connection_id FROM git_repositories r
		JOIN project_repositories m ON (m.workspace_id, m.repository_id) = (r.workspace_id, r.id)
		WHERE r.workspace_id = $1 AND r.id = $2 AND m.project_id = $3`, workspace, repository, project).Scan(&providerID, &connID)
	if errors.Is(err, pgx.ErrNoRows) {
		return gitConnection{}, 0, ErrGitUnmapped
	} else if err != nil {
		return gitConnection{}, 0, err
	}
	c, err := scanConnection(q.tx.QueryRow(ctx, `SELECT `+connectionColumns+` FROM git_connections WHERE workspace_id = $1 AND id = $2`, workspace, connID))
	return c, providerID, err
}

// CreateIssueGitLink links a pull request or commit explicitly after fetching it.
func (s *Service) CreateIssueGitLink(ctx context.Context, actor, workspace, issue uuid.UUID, meta AuditMeta, in api.GitLinkCreate) (api.GitLink, error) {
	if s.git == nil {
		return api.GitLink{}, ErrGitUnavailable
	}
	if (in.PullRequest == nil) == (in.Commit == nil) {
		return api.GitLink{}, ErrGitLinkTarget
	}
	var conn gitConnection
	var providerID int64
	err := s.inCollaboration(ctx, actor, workspace, issue, false, func(m issueMutation, _ sqlcdb.Issue, project Project) error {
		if !project.Policy.CanMutateIssues() {
			return ErrForbidden
		}
		var err error
		conn, providerID, err = connectionForRepository(ctx, m.q, workspace, in.RepositoryId, project.ID)
		return err
	})
	if err != nil {
		return api.GitLink{}, err
	}
	if conn.Paused {
		return api.GitLink{}, ErrGitPaused
	}
	gc, err := s.git.client(conn)
	if err != nil {
		return api.GitLink{}, err
	}
	var remote git.Link
	if in.PullRequest != nil {
		remote, err = gc.PullRequest(ctx, providerID, *in.PullRequest)
	} else {
		remote, err = gc.Commit(ctx, providerID, *in.Commit)
	}
	if err != nil {
		return api.GitLink{}, gitRemoteError(err)
	}
	if !conn.remoteURL(remote.URL) {
		return api.GitLink{}, ErrGitRemote
	}
	if remote.Checks, err = gc.Checks(ctx, providerID, remote.HeadSHA); err != nil {
		return api.GitLink{}, gitRemoteError(err)
	}
	remote.CIStatus = git.CombineChecks(remote.Checks)
	var out api.GitLink
	err = s.inCollaboration(ctx, actor, workspace, issue, true, func(m issueMutation, _ sqlcdb.Issue, project Project) error {
		if !project.Policy.CanMutateIssues() {
			return ErrForbidden
		}
		if _, _, err := connectionForRepository(ctx, m.q, workspace, in.RepositoryId, project.ID); err != nil {
			return err
		}
		id, err := upsertLink(ctx, m.q, workspace, issue, in.RepositoryId, remote, "explicit", &actor)
		if err != nil {
			return err
		}
		if _, err := storeChecks(ctx, m.q, workspace, in.RepositoryId, remote.HeadSHA, remote.Checks, true); err != nil {
			return err
		}
		if err := linksChanged(ctx, m.q, workspace, issue); err != nil {
			return err
		}
		if err := gitAudit(ctx, m.q, actor, meta, workspace, "issue.git_linked", "issue", issue, map[string]any{"link_id": id, "kind": remote.Kind, "remote_id": remote.RemoteID}); err != nil {
			return err
		}
		links, err := issueLinks(ctx, m.q, workspace, issue)
		for _, l := range links {
			if l.Id == id {
				out = l
			}
		}
		return err
	})
	return out, err
}

// upsertLink inserts or refreshes a link. Remote fields only move forward in time:
// an older payload (redelivered webhook, stale poll) never overwrites newer state.
// A key match (source "key") of an object someone unlinked from the issue is skipped and
// returns uuid.Nil; an explicit link clears that dismissal (QA A11-2).
func upsertLink(ctx context.Context, q *tenantTx, workspace, issue, repository uuid.UUID, l git.Link, source string, actor *uuid.UUID) (uuid.UUID, error) {
	var id uuid.UUID
	if source == "explicit" {
		if _, err := q.tx.Exec(ctx, `DELETE FROM git_link_dismissals WHERE workspace_id = $1 AND issue_id = $2 AND repository_id = $3 AND kind = $4 AND remote_id = $5`,
			workspace, issue, repository, l.Kind, l.RemoteID); err != nil {
			return id, err
		}
	} else {
		var dismissed bool
		if err := q.tx.QueryRow(ctx, `SELECT EXISTS (SELECT 1 FROM git_link_dismissals WHERE workspace_id = $1 AND issue_id = $2 AND repository_id = $3 AND kind = $4 AND remote_id = $5)`,
			workspace, issue, repository, l.Kind, l.RemoteID).Scan(&dismissed); err != nil || dismissed {
			return id, err
		}
	}
	var oldState, newState *string
	var updated *time.Time
	if !l.UpdatedAt.IsZero() {
		updated = &l.UpdatedAt
	}
	err := q.tx.QueryRow(ctx, `INSERT INTO git_links (workspace_id, issue_id, repository_id, kind, remote_id, url, title, state, head_sha, ci_status,
			source, created_by, remote_updated_at, ci_updated_at)
		VALUES ($1, $2, $3, $4, $5, $6, $7, NULLIF($8, ''), NULLIF($9, ''), NULLIF($10, ''), $11, $12, $13,
			CASE WHEN $10 = '' THEN NULL ELSE now() END)
		ON CONFLICT (workspace_id, issue_id, repository_id, kind, remote_id) DO UPDATE SET
			url = CASE WHEN `+upsertFresher+` THEN EXCLUDED.url ELSE git_links.url END,
			title = CASE WHEN `+upsertFresher+` THEN EXCLUDED.title ELSE git_links.title END,
			state = CASE WHEN `+upsertFresher+` THEN EXCLUDED.state ELSE git_links.state END,
			head_sha = CASE WHEN `+upsertFresher+` THEN EXCLUDED.head_sha ELSE git_links.head_sha END,
			ci_status = COALESCE(EXCLUDED.ci_status, git_links.ci_status),
			ci_updated_at = CASE WHEN EXCLUDED.ci_status IS NULL THEN git_links.ci_updated_at ELSE now() END,
			source = CASE WHEN EXCLUDED.source = 'explicit' THEN 'explicit' ELSE git_links.source END,
			remote_updated_at = GREATEST(EXCLUDED.remote_updated_at, git_links.remote_updated_at),
			refreshed_at = now()
		RETURNING id, old.state, new.state`,
		workspace, issue, repository, l.Kind, l.RemoteID, l.URL, l.Title, l.State, l.HeadSHA, l.CIStatus, source, actor, updated).Scan(&id, &oldState, &newState)
	if err != nil {
		return id, err
	}
	// A pull request reaching a new state triggers automation (ADR 0043).
	if l.Kind == "pull_request" && newState != nil && (oldState == nil || *oldState != *newState) {
		err = matchAutomations(ctx, q, workspace, nil, automation.GitPullRequest, issue, *newState)
	}
	return id, err
}

// upsertFresher: incoming remote state is at least as new as what is stored.
const upsertFresher = `(git_links.remote_updated_at IS NULL OR EXCLUDED.remote_updated_at IS NULL OR EXCLUDED.remote_updated_at >= git_links.remote_updated_at)`

func isUniqueViolation(err error) bool {
	var pg *pgconn.PgError
	return errors.As(err, &pg) && pg.Code == "23505"
}
