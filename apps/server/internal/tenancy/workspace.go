// Package tenancy manages workspaces and their access configuration.
package tenancy

import (
	"context"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"errors"
	"maps"
	"net/netip"
	"net/url"
	"regexp"
	"strconv"
	"strings"
	"time"
	"unicode/utf8"

	"schoty/internal/access"
	"schoty/internal/api"
	"schoty/internal/attachment"
	"schoty/internal/db"
	"schoty/internal/db/sqlcdb"
	"schoty/internal/outbox"
	"schoty/internal/push"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"
	"github.com/jackc/pgx/v5/pgxpool"
)

var (
	ErrNotFound       = db.ErrNotFound
	ErrForbidden      = errors.New("tenancy: forbidden")
	ErrInvalidPage    = errors.New("tenancy: invalid page")
	ErrInvalidName    = errors.New("tenancy: invalid name")
	ErrInvalidSlug    = errors.New("tenancy: invalid slug")
	ErrSlugTaken      = errors.New("tenancy: slug in use")
	ErrVersionMissing = errors.New("tenancy: version required")
	ErrVersionInvalid = errors.New("tenancy: invalid version")
	ErrVersionStale   = errors.New("tenancy: stale version")
	// ErrTwoFactorRequired: the workspace requires two factors and the caller has none.
	ErrTwoFactorRequired = errors.New("tenancy: two-factor authentication required")
	// ErrTwoFactorNotEnrolled: turning the policy on needs the caller to have two factors.
	ErrTwoFactorNotEnrolled = errors.New("tenancy: caller has no second factor")
	// ErrViewOnly is ErrForbidden for someone who can read the project but not change its issues
	// (a viewer or guest commenter, or a member through workspace visibility, ADR 0083); the
	// answer names the role to ask for (A17-3).
	ErrViewOnly error = viewOnlyError{}
)

type viewOnlyError struct{}

func (viewOnlyError) Error() string        { return "tenancy: the project is view-only for the caller" }
func (viewOnlyError) Is(target error) bool { return target == ErrForbidden }

var slugPattern = regexp.MustCompile(`^[a-z0-9][a-z0-9-]{1,62}$`)

type AuditMeta struct {
	IP        netip.Addr
	RequestID string
	TokenID   *uuid.UUID // the API token that authenticated the request (ADR 0044)
	// A run token's run and approved plan hash (ADR 0078), recorded with its writes.
	RunID    *uuid.UUID
	PlanHash []byte
}

// apply copies the request context into an audit row; a token's id goes into its details.
func (m AuditMeta) apply(row *sqlcdb.InsertAuditParams) {
	if m.IP.IsValid() {
		row.ClientIp = &m.IP
	}
	if m.RequestID != "" {
		row.RequestID = &m.RequestID
	}
	if m.TokenID != nil {
		details := map[string]any{}
		_ = json.Unmarshal(row.Details, &details)
		details["tokenId"] = m.TokenID
		if m.RunID != nil {
			details["agentRunId"], details["planHash"] = m.RunID, hex.EncodeToString(m.PlanHash)
		}
		row.Details, _ = json.Marshal(details)
	}
}

type Workspace struct {
	ID      uuid.UUID
	Slug    string
	Name    string
	Version int64
	Role    string
	// PublicBoards is who may publish public boards: off, admins or managers (V6-1).
	PublicBoards string
	// RequireTwoFactor refuses people without TOTP or a passkey (V7-3, ADR 0057);
	// CallerCompliant says whether the caller has one (service identities always do).
	RequireTwoFactor bool
	CallerCompliant  bool
}

// IsGuest reports whether the caller is a guest of the workspace.
func (o Workspace) IsGuest() bool { return o.Role == string(access.Guest) }

// TwoFactorBlocked reports whether the workspace's two-factor policy refuses the caller
// as a person (enrollment). Requests are also refused when their sign-in did not use a
// second factor: SessionBlocked (ADR 0066).
func (o Workspace) TwoFactorBlocked() bool { return o.RequireTwoFactor && !o.CallerCompliant }

// SessionBlocked reports whether the policy refuses a request of the caller whose sign-in
// did (secondFactor) or did not use a second factor (ADR 0066).
func (o Workspace) SessionBlocked(secondFactor bool) bool {
	return o.TwoFactorBlocked() || o.RequireTwoFactor && !secondFactor
}

type WorkspacePage struct {
	Items      []Workspace
	NextCursor *string
}

type Service struct {
	pool         *pgxpool.Pool
	writer       *outbox.Writer
	attachments  *attachment.Store
	git          *gitState
	ai           *aiState
	mail         bool
	mailer       Mailer
	push         *push.Sender  // nil: push disabled (V5-3)
	publicBoards bool          // SCHOTY_PUBLIC_BOARDS allows publishing (V6-1)
	plugins      *PluginConfig // nil: plugins disabled (V6-2)
	baseURL      *url.URL
	// Agent lease timing (V4-3); zero means the defaults.
	agentHeartbeat, agentLease time.Duration
}

// SetBaseURL records the instance's public URL (links, and refusing self-webhooks).
func (s *Service) SetBaseURL(u *url.URL) { s.baseURL = u }

func New(pool *pgxpool.Pool) *Service {
	return NewWithAttachments(pool, nil)
}

func NewWithAttachments(pool *pgxpool.Pool, storage *attachment.Store) *Service {
	return &Service{pool: pool, writer: outbox.NewWriter(), attachments: storage}
}

type tenantTx struct {
	*sqlcdb.Queries
	tx     pgx.Tx
	writer *outbox.Writer
	mail   bool // email notifications are delivered (V2-5)
	push   bool // push notifications are delivered (V5-3)
	// statuses caches workflow statuses by project and type for displaying references (ADR 0060).
	statuses map[[2]string][]api.WorkflowStatus
	// sharedLock marks a transaction under the shared workspace lock (inWorkspace without write).
	// Project access changes (grants, projects, member roles) take the exclusive lock, so access
	// cannot change while it holds the shared one: issueProjects answers each question once (ADR 0164).
	sharedLock bool
	projects   map[projectAccessKey]projectAccess
}

type projectAccessKey struct {
	actor, workspace uuid.UUID
	policy           access.Workspace
	project          uuid.UUID
	trashed          bool
}

type projectAccess struct {
	ids      []uuid.UUID
	prefixes map[uuid.UUID]string
}

func (s *Service) tenantTx(tx pgx.Tx) *tenantTx {
	return &tenantTx{Queries: sqlcdb.New(tx), tx: tx, writer: s.writer, mail: s.mail, push: s.push != nil}
}

func (s *Service) ListWorkspaces(ctx context.Context, user uuid.UUID, cursor *string, limit int32) (WorkspacePage, error) {
	after, err := pageStart(cursor, limit)
	if err != nil {
		return WorkspacePage{}, err
	}
	page := WorkspacePage{Items: make([]Workspace, 0)}
	err = pgx.BeginFunc(ctx, s.pool, func(tx pgx.Tx) error {
		if _, err := tx.Exec(ctx, `SELECT set_config('schoty.user_id', $1, true)`, user.String()); err != nil {
			return err
		}
		rows, err := s.tenantTx(tx).ListMyWorkspaces(ctx, sqlcdb.ListMyWorkspacesParams{UserID: user, AfterID: after, PageSize: limit + 1})
		if err != nil {
			return err
		}
		if len(rows) > int(limit) {
			rows = rows[:limit]
			page.NextCursor = encodeCursor(rows[limit-1].ID)
		}
		for _, row := range rows {
			page.Items = append(page.Items, Workspace(row))
		}
		return nil
	})
	return page, err
}

func pageStart(cursor *string, limit int32) (uuid.UUID, error) {
	if limit < 1 || limit > 100 {
		return uuid.Nil, ErrInvalidPage
	}
	if cursor == nil {
		return uuid.Nil, nil
	}
	if len(*cursor) != 22 {
		return uuid.Nil, ErrInvalidPage
	}
	raw, err := base64.RawURLEncoding.Strict().DecodeString(*cursor)
	if err != nil || len(raw) != len(uuid.Nil) {
		return uuid.Nil, ErrInvalidPage
	}
	return uuid.UUID(raw), nil
}

func encodeCursor(id uuid.UUID) *string {
	value := base64.RawURLEncoding.EncodeToString(id[:])
	return &value
}

func (s *Service) GetWorkspace(ctx context.Context, user, workspace uuid.UUID) (Workspace, error) {
	if workspace == uuid.Nil {
		return Workspace{}, ErrNotFound
	}
	var result Workspace
	err := db.InWorkspaceTx(ctx, s.pool, workspace, func(tx pgx.Tx) error {
		var err error
		result, err = getWorkspace(ctx, s.tenantTx(tx), user, workspace)
		return err
	})
	return result, err
}

// TwoFactorBlocked reports whether workspace's two-factor policy refuses a request of user whose
// sign-in did or did not use a second factor (ADR 0066). A non-member is not blocked here:
// the route itself answers 404 as before.
func (s *Service) TwoFactorBlocked(ctx context.Context, user, workspace uuid.UUID, secondFactor bool) (bool, error) {
	current, err := s.GetWorkspace(ctx, user, workspace)
	if errors.Is(err, ErrNotFound) {
		return false, nil
	}
	return current.SessionBlocked(secondFactor), err
}

func getWorkspace(ctx context.Context, q *tenantTx, user, workspace uuid.UUID) (Workspace, error) {
	row, err := q.GetMyWorkspace(ctx, sqlcdb.GetMyWorkspaceParams{WorkspaceID: workspace, UserID: user})
	if errors.Is(err, pgx.ErrNoRows) {
		err = ErrNotFound
	}
	return Workspace(row), err
}

// CreateWorkspace lets any active person create a workspace; they become its first owner.
func (s *Service) CreateWorkspace(ctx context.Context, user uuid.UUID, meta AuditMeta, slug, name string) (Workspace, error) {
	var result Workspace
	err := pgx.BeginFunc(ctx, s.pool, func(tx pgx.Tx) error {
		q := s.tenantTx(tx)
		if _, err := q.LockActivePerson(ctx, user); errors.Is(err, pgx.ErrNoRows) {
			return ErrForbidden
		} else if err != nil {
			return err
		}
		var err error
		result, err = s.createWorkspace(ctx, tx, user, meta, slug, name)
		return err
	})
	return result, err
}

func (s *Service) createWorkspace(ctx context.Context, tx pgx.Tx, user uuid.UUID, meta AuditMeta, slug, name string) (Workspace, error) {
	if !slugPattern.MatchString(slug) {
		return Workspace{}, ErrInvalidSlug
	}
	name, err := normalizeName(name, "")
	if err != nil {
		return Workspace{}, err
	}
	workspace, err := uuid.NewV7()
	if err != nil {
		return Workspace{}, err
	}
	if err := db.ScopeWorkspace(ctx, tx, workspace); err != nil {
		return Workspace{}, err
	}
	q := s.tenantTx(tx)
	row, err := q.CreateWorkspace(ctx, sqlcdb.CreateWorkspaceParams{ID: workspace, Slug: slug, Name: name})
	var pgErr *pgconn.PgError
	if errors.As(err, &pgErr) && pgErr.Code == "23505" && pgErr.ConstraintName == "workspaces_slug_key" {
		return Workspace{}, ErrSlugTaken
	}
	if err != nil {
		return Workspace{}, err
	}
	if err := q.CreateWorkspaceMembership(ctx, sqlcdb.CreateWorkspaceMembershipParams{WorkspaceID: workspace, UserID: user, Role: string(access.Owner)}); err != nil {
		return Workspace{}, err
	}
	if err := record(ctx, q, user, meta, workspace, "workspace.created", "workspace", workspace, row.Version); err != nil {
		return Workspace{}, err
	}
	return getWorkspace(ctx, q, user, workspace)
}

// UpdateWorkspace renames the workspace and sets who may publish public boards
// and whether two factors are required. Widening publishing (off → admins or managers,
// admins → managers) or changing the two-factor policy returns recentAuth, the caller's
// recent-authentication error (nil when recent). Only owners change the policy, and only
// a caller with two factors, signed in with one (secondFactor, ADR 0066), turns it on.
func (s *Service) UpdateWorkspace(ctx context.Context, user, workspace uuid.UUID, meta AuditMeta, name string, publicBoards *string, requireTwoFactor *bool, ifMatch *string, recentAuth error, secondFactor bool) (Workspace, error) {
	var result Workspace
	err := s.inManagedWorkspace(ctx, user, workspace, true, func(q *tenantTx, current Workspace) error {
		if err := checkVersion(ifMatch, current.Version); err != nil {
			return err
		}
		name, err := normalizeName(name, current.Name)
		if err != nil {
			return err
		}
		setting := current.PublicBoards
		if publicBoards != nil {
			setting = *publicBoards
		}
		rank := map[string]int{"off": 0, "admins": 1, "managers": 2}
		if _, ok := rank[setting]; !ok {
			return ErrInvalidPublicBoards
		}
		policyChanged := requireTwoFactor != nil && *requireTwoFactor != current.RequireTwoFactor
		if policyChanged && current.Role != string(access.Owner) {
			return ErrForbidden
		}
		if (policyChanged || rank[setting] > rank[current.PublicBoards]) && recentAuth != nil {
			return recentAuth
		}
		if policyChanged && *requireTwoFactor && (!current.CallerCompliant || !secondFactor) {
			return ErrTwoFactorNotEnrolled
		}
		result = current
		changes := map[string]any{}
		if name != current.Name {
			changes["name"] = map[string]any{"from": current.Name, "to": name}
		}
		if setting != current.PublicBoards {
			changes["publicBoards"] = map[string]any{"from": current.PublicBoards, "to": setting}
		}
		if len(changes) == 0 && !policyChanged {
			return nil // an update that changes nothing does nothing (ADR 0174)
		}
		row, err := q.UpdateWorkspace(ctx, sqlcdb.UpdateWorkspaceParams{ID: workspace, Name: name, PublicBoards: setting,
			RequireTwoFactor: current.RequireTwoFactor != policyChanged})
		if err != nil {
			return err
		}
		current.Name, current.PublicBoards, current.RequireTwoFactor, current.Version = row.Name, row.PublicBoards, row.RequireTwoFactor, row.Version
		result = current
		if policyChanged {
			details, _ := json.Marshal(map[string]bool{"requireTwoFactor": row.RequireTwoFactor})
			target := workspace.String()
			audit := sqlcdb.InsertAuditParams{ActorUserID: &user, WorkspaceID: &workspace, Action: "workspace.two_factor_policy_changed",
				TargetType: new("workspace"), TargetID: &target, Details: details}
			meta.apply(&audit)
			if err := q.InsertAudit(ctx, audit); err != nil {
				return err
			}
		}
		if len(changes) == 0 {
			// The policy has its own audit row; clients still learn that the workspace changed.
			return q.writer.AppendBy(ctx, q.tx, user, sqlcdb.AppendTenantEventParams{WorkspaceID: workspace, Type: "workspace.updated", ResourceType: "workspace", ResourceID: workspace, Version: &row.Version})
		}
		return recordDetails(ctx, q, user, meta, workspace, "workspace.updated", "workspace", workspace, &row.Version, changes)
	})
	return result, err
}

func (s *Service) inManagedWorkspace(ctx context.Context, user, workspace uuid.UUID, write bool, fn func(*tenantTx, Workspace) error) error {
	return s.inWorkspace(ctx, user, workspace, write, managedWorkspace, fn)
}

// The workspace row serializes access changes with resource administration and
// keeps paged reads and their version tags consistent.
func (s *Service) inWorkspace(ctx context.Context, user, workspace uuid.UUID, write bool,
	authorize func(context.Context, *tenantTx, uuid.UUID, uuid.UUID) (Workspace, error),
	fn func(*tenantTx, Workspace) error,
) error {
	if workspace == uuid.Nil {
		return ErrNotFound
	}
	return db.InWorkspaceTx(ctx, s.pool, workspace, func(tx pgx.Tx) error {
		q := s.tenantTx(tx)
		q.sharedLock = !write
		if _, err := authorize(ctx, q, user, workspace); err != nil {
			return err
		}
		lock := q.ShareWorkspaceLock
		if write {
			lock = q.LockWorkspace
		}
		if _, err := lock(ctx, workspace); errors.Is(err, pgx.ErrNoRows) {
			return ErrNotFound
		} else if err != nil {
			return err
		}
		current, err := authorize(ctx, q, user, workspace)
		if err != nil {
			return err
		}
		return fn(q, current)
	})
}

func managedWorkspace(ctx context.Context, q *tenantTx, user, workspace uuid.UUID) (Workspace, error) {
	current, err := getWorkspace(ctx, q, user, workspace)
	if err != nil {
		return Workspace{}, err
	}
	if !current.policy().CanManage() {
		return Workspace{}, ErrForbidden
	}
	return current, nil
}

func (o Workspace) policy() access.Workspace {
	return access.Workspace{Active: true, Role: access.WorkspaceRole(o.Role)}
}

func normalizeName(name, current string) (string, error) {
	name = strings.TrimSpace(name)
	if name == "" || strings.ContainsRune(name, 0) || utf8.RuneCountInString(name) > 200 {
		return "", ErrInvalidName
	}
	return name, lineText("name", name, current)
}

func checkVersion(tag *string, version int64) error {
	if tag == nil {
		return ErrVersionMissing
	}
	if len(*tag) < 3 || (*tag)[0] != '"' || (*tag)[len(*tag)-1] != '"' {
		return ErrVersionInvalid
	}
	raw := (*tag)[1 : len(*tag)-1]
	want, err := strconv.ParseInt(raw, 10, 64)
	if err != nil || want < 1 || strconv.FormatInt(want, 10) != raw {
		return ErrVersionInvalid
	}
	if want != version {
		return ErrVersionStale
	}
	return nil
}

func record(ctx context.Context, q *tenantTx, user uuid.UUID, meta AuditMeta, workspace uuid.UUID, action, resource string, id uuid.UUID, version int64) error {
	return recordEvent(ctx, q, user, meta, workspace, action, resource, id, &version)
}

// recordEvent with a nil version marks an event about something under the resource
// (a project's templates or rules), so clients refetch instead of comparing versions.
func recordEvent(ctx context.Context, q *tenantTx, user uuid.UUID, meta AuditMeta, workspace uuid.UUID, action, resource string, id uuid.UUID, version *int64) error {
	return recordDetails(ctx, q, user, meta, workspace, action, resource, id, version, nil)
}

// recordDetails is recordEvent with audit details: what changed, in the audit log's terms
// (ids, roles and values; never content).
func recordDetails(ctx context.Context, q *tenantTx, user uuid.UUID, meta AuditMeta, workspace uuid.UUID, action, resource string, id uuid.UUID, version *int64, details map[string]any) error {
	return recordChanges(ctx, q, user, meta, workspace, action, resource, id, version, details, nil)
}

// recordIssueChanges records an issue edit with what it changed (ADR 0111): the activity entry
// keeps the changes, the audit details their field names.
func recordIssueChanges(ctx context.Context, q *tenantTx, user uuid.UUID, meta AuditMeta, workspace uuid.UUID, action string, id uuid.UUID, version int64, changes []api.IssueActivityChange) error {
	return recordChanges(ctx, q, user, meta, workspace, action, "issue", id, &version, nil, changes)
}

func recordChanges(ctx context.Context, q *tenantTx, user uuid.UUID, meta AuditMeta, workspace uuid.UUID, action, resource string, id uuid.UUID, version *int64, details map[string]any, changes []api.IssueActivityChange) error {
	if len(changes) > 0 {
		details = maps.Clone(details)
		if details == nil {
			details = map[string]any{}
		}
		details["changes"] = changeFields(changes)
	}
	if resource == "issue" && version != nil {
		if err := appendIssueActivity(ctx, q, user, workspace, id, action, *version, changes); err != nil {
			return err
		}
	}
	target := id.String()
	raw := []byte("{}")
	if len(details) > 0 {
		var err error
		if raw, err = json.Marshal(details); err != nil {
			return err
		}
	}
	row := sqlcdb.InsertAuditParams{ActorUserID: &user, WorkspaceID: &workspace, Action: action, TargetType: &resource, TargetID: &target, Details: raw}
	meta.apply(&row)
	if err := q.InsertAudit(ctx, row); err != nil {
		return err
	}
	if err := q.writer.AppendBy(ctx, q.tx, user, sqlcdb.AppendTenantEventParams{WorkspaceID: workspace, Type: action, ResourceType: resource, ResourceID: id, Version: version}); err != nil {
		return err
	}
	// Automation triggers are matched in the cause's transaction (ADR 0043).
	if resource == "issue" && (action == "issue.created" || action == "issue.updated" || action == "issue.transitioned") {
		return matchAutomations(ctx, q, workspace, &user, action, id, "")
	}
	return nil
}

// AdminWorkspace is one row of an instance administrator's list of every workspace.
type AdminWorkspace struct {
	ID        uuid.UUID
	Slug      string
	Name      string
	IsMember  bool
	DeletedAt *time.Time
	// Who deleted it (ADR 0104); nil before a delete, or when that account no longer exists.
	DeletedByID   *uuid.UUID
	DeletedByName *string
}

// ListAllWorkspaces lists every workspace for an active instance administrator.
func (s *Service) ListAllWorkspaces(ctx context.Context, admin uuid.UUID, cursor *string, limit int32) ([]AdminWorkspace, *string, error) {
	after, err := pageStart(cursor, limit)
	if err != nil {
		return nil, nil, err
	}
	var out []AdminWorkspace
	var next *string
	err = pgx.BeginFunc(ctx, s.pool, func(tx pgx.Tx) error {
		if _, err := tx.Exec(ctx, `SELECT set_config('schoty.user_id', $1, true)`, admin.String()); err != nil {
			return err
		}
		q := s.tenantTx(tx)
		if _, err := q.LockInstanceAdministrator(ctx, admin); errors.Is(err, pgx.ErrNoRows) {
			return ErrForbidden
		} else if err != nil {
			return err
		}
		rows, err := q.ListAllWorkspaces(ctx, sqlcdb.ListAllWorkspacesParams{UserID: admin, AfterID: after, PageSize: limit + 1})
		if err != nil {
			return err
		}
		if len(rows) > int(limit) {
			rows = rows[:limit]
			next = encodeCursor(rows[limit-1].ID)
		}
		for _, r := range rows {
			out = append(out, AdminWorkspace{ID: r.ID, Slug: r.Slug, Name: r.Name, IsMember: r.IsMember, DeletedAt: r.DeletedAt,
				DeletedByID: r.DeletedBy, DeletedByName: r.DeletedByName})
		}
		return nil
	})
	return out, next, err
}

// JoinWorkspace adds an active instance administrator to any workspace as an owner. It is the
// administrator's route into a workspace they were not invited to, and is recorded in that
// workspace's audit log as workspace.admin_joined. An existing member is left unchanged.
func (s *Service) JoinWorkspace(ctx context.Context, admin, workspace uuid.UUID, meta AuditMeta) error {
	if workspace == uuid.Nil {
		return ErrNotFound
	}
	return pgx.BeginFunc(ctx, s.pool, func(tx pgx.Tx) error {
		q := s.tenantTx(tx)
		if _, err := q.LockInstanceAdministrator(ctx, admin); errors.Is(err, pgx.ErrNoRows) {
			return ErrForbidden
		} else if err != nil {
			return err
		}
		if err := db.ScopeWorkspace(ctx, tx, workspace); err != nil {
			return err
		}
		if _, err := q.LockWorkspace(ctx, workspace); errors.Is(err, pgx.ErrNoRows) {
			return ErrNotFound
		} else if err != nil {
			return err
		}
		if member, err := q.HasWorkspaceMembership(ctx, sqlcdb.HasWorkspaceMembershipParams{WorkspaceID: workspace, UserID: admin}); err != nil || member {
			return err
		}
		if err := q.CreateWorkspaceMembership(ctx, sqlcdb.CreateWorkspaceMembershipParams{WorkspaceID: workspace, UserID: admin, Role: string(access.Owner)}); err != nil {
			return err
		}
		return recordEvent(ctx, q, admin, meta, workspace, "workspace.admin_joined", "workspace", workspace, nil)
	})
}

// Permission is what an operation asks of its caller's role, for CheckPermission.
type Permission int

const (
	ReadWorkspace Permission = iota
	ManageWorkspace
	EditIssues // contributors and managers of a project that is not archived
	ManageProject
	DeleteProjects   // owners and admins, or an instance administrator
	DeleteWorkspaces // owners, or an instance administrator
)

// CheckPermission reports whether user's role allows an operation, without doing anything:
// ErrNotFound for a workspace or project they cannot read, ErrForbidden for a role that may not.
// The operation itself checks again, in its own transaction.
func (s *Service) CheckPermission(ctx context.Context, user, workspace, project uuid.UUID, need Permission) error {
	switch need {
	case DeleteProjects, DeleteWorkspaces:
		ok := canManage
		if need == DeleteWorkspaces {
			ok = func(r access.WorkspaceRole) bool { return r == access.Owner }
		}
		return s.workspaceTx(ctx, workspace, func(q *tenantTx) error { return authorizeDelete(ctx, q, user, workspace, ok) })
	case EditIssues:
		return s.inWorkspace(ctx, user, workspace, false, getWorkspace, func(q *tenantTx, current Workspace) error {
			_, err := issueMutation{q: q, actor: user, workspace: workspace, policy: current.policy()}.project(ctx, project, false)
			return err
		})
	case ManageProject:
		return s.inProject(ctx, user, workspace, project, false, func(_ *tenantTx, p Project) error {
			if !p.Policy.CanAdminister() {
				return ErrForbidden
			}
			return nil
		})
	case ManageWorkspace:
		return s.inManagedWorkspace(ctx, user, workspace, false, func(*tenantTx, Workspace) error { return nil })
	default:
		_, err := s.GetWorkspace(ctx, user, workspace)
		return err
	}
}
