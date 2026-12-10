// Package tenancy manages organizations and their access configuration.
package tenancy

import (
	"context"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"errors"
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
	// ErrTwoFactorRequired: the organization requires two factors and the caller has none.
	ErrTwoFactorRequired = errors.New("tenancy: two-factor authentication required")
	// ErrTwoFactorNotEnrolled: turning the policy on needs the caller to have two factors.
	ErrTwoFactorNotEnrolled = errors.New("tenancy: caller has no second factor")
)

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

type Organization struct {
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

// TwoFactorBlocked reports whether the organization's two-factor policy refuses the caller
// as a person (enrollment). Requests are also refused when their sign-in did not use a
// second factor: SessionBlocked (ADR 0066).
func (o Organization) TwoFactorBlocked() bool { return o.RequireTwoFactor && !o.CallerCompliant }

// SessionBlocked reports whether the policy refuses a request of the caller whose sign-in
// did (secondFactor) or did not use a second factor (ADR 0066).
func (o Organization) SessionBlocked(secondFactor bool) bool {
	return o.TwoFactorBlocked() || o.RequireTwoFactor && !secondFactor
}

type OrganizationPage struct {
	Items      []Organization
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
}

func (s *Service) tenantTx(tx pgx.Tx) *tenantTx {
	return &tenantTx{Queries: sqlcdb.New(tx), tx: tx, writer: s.writer, mail: s.mail, push: s.push != nil}
}

func (s *Service) ListOrganizations(ctx context.Context, user uuid.UUID, cursor *string, limit int32) (OrganizationPage, error) {
	after, err := pageStart(cursor, limit)
	if err != nil {
		return OrganizationPage{}, err
	}
	page := OrganizationPage{Items: make([]Organization, 0)}
	err = pgx.BeginFunc(ctx, s.pool, func(tx pgx.Tx) error {
		if _, err := tx.Exec(ctx, `SELECT set_config('schoty.user_id', $1, true)`, user.String()); err != nil {
			return err
		}
		rows, err := s.tenantTx(tx).ListMyOrganizations(ctx, sqlcdb.ListMyOrganizationsParams{UserID: user, AfterID: after, PageSize: limit + 1})
		if err != nil {
			return err
		}
		if len(rows) > int(limit) {
			rows = rows[:limit]
			page.NextCursor = encodeCursor(rows[limit-1].ID)
		}
		for _, row := range rows {
			page.Items = append(page.Items, Organization(row))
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

func (s *Service) GetOrganization(ctx context.Context, user, org uuid.UUID) (Organization, error) {
	if org == uuid.Nil {
		return Organization{}, ErrNotFound
	}
	var result Organization
	err := db.InOrgTx(ctx, s.pool, org, func(tx pgx.Tx) error {
		var err error
		result, err = getOrganization(ctx, s.tenantTx(tx), user, org)
		return err
	})
	return result, err
}

// TwoFactorBlocked reports whether org's two-factor policy refuses a request of user whose
// sign-in did or did not use a second factor (ADR 0066). A non-member is not blocked here:
// the route itself answers 404 as before.
func (s *Service) TwoFactorBlocked(ctx context.Context, user, org uuid.UUID, secondFactor bool) (bool, error) {
	current, err := s.GetOrganization(ctx, user, org)
	if errors.Is(err, ErrNotFound) {
		return false, nil
	}
	return current.SessionBlocked(secondFactor), err
}

func getOrganization(ctx context.Context, q *tenantTx, user, org uuid.UUID) (Organization, error) {
	row, err := q.GetMyOrganization(ctx, sqlcdb.GetMyOrganizationParams{OrgID: org, UserID: user})
	if errors.Is(err, pgx.ErrNoRows) {
		err = ErrNotFound
	}
	return Organization(row), err
}

// CreateOrganization lets any active person create an organization; they become its first owner.
func (s *Service) CreateOrganization(ctx context.Context, user uuid.UUID, meta AuditMeta, slug, name string) (Organization, error) {
	var result Organization
	err := pgx.BeginFunc(ctx, s.pool, func(tx pgx.Tx) error {
		q := s.tenantTx(tx)
		if _, err := q.LockActivePerson(ctx, user); errors.Is(err, pgx.ErrNoRows) {
			return ErrForbidden
		} else if err != nil {
			return err
		}
		var err error
		result, err = s.createOrganization(ctx, tx, user, meta, slug, name)
		return err
	})
	return result, err
}

func (s *Service) createOrganization(ctx context.Context, tx pgx.Tx, user uuid.UUID, meta AuditMeta, slug, name string) (Organization, error) {
	if !slugPattern.MatchString(slug) {
		return Organization{}, ErrInvalidSlug
	}
	name, err := normalizeName(name)
	if err != nil {
		return Organization{}, err
	}
	org, err := uuid.NewV7()
	if err != nil {
		return Organization{}, err
	}
	if err := db.ScopeOrg(ctx, tx, org); err != nil {
		return Organization{}, err
	}
	q := s.tenantTx(tx)
	row, err := q.CreateOrganization(ctx, sqlcdb.CreateOrganizationParams{ID: org, Slug: slug, Name: name})
	var pgErr *pgconn.PgError
	if errors.As(err, &pgErr) && pgErr.Code == "23505" && pgErr.ConstraintName == "organizations_slug_key" {
		return Organization{}, ErrSlugTaken
	}
	if err != nil {
		return Organization{}, err
	}
	if err := q.CreateOrgMembership(ctx, sqlcdb.CreateOrgMembershipParams{OrgID: org, UserID: user, Role: string(access.Owner)}); err != nil {
		return Organization{}, err
	}
	if err := record(ctx, q, user, meta, org, "organization.created", "organization", org, row.Version); err != nil {
		return Organization{}, err
	}
	return getOrganization(ctx, q, user, org)
}

// UpdateOrganization renames the organization and sets who may publish public boards
// and whether two factors are required. Widening publishing (off → admins or managers,
// admins → managers) or changing the two-factor policy returns recentAuth, the caller's
// recent-authentication error (nil when recent). Only owners change the policy, and only
// a caller with two factors, signed in with one (secondFactor, ADR 0066), turns it on.
func (s *Service) UpdateOrganization(ctx context.Context, user, org uuid.UUID, meta AuditMeta, name string, publicBoards *string, requireTwoFactor *bool, ifMatch *string, recentAuth error, secondFactor bool) (Organization, error) {
	var result Organization
	err := s.inManagedOrganization(ctx, user, org, true, func(q *tenantTx, current Organization) error {
		if err := checkVersion(ifMatch, current.Version); err != nil {
			return err
		}
		name, err := normalizeName(name)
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
		row, err := q.UpdateOrganization(ctx, sqlcdb.UpdateOrganizationParams{ID: org, Name: name, PublicBoards: setting,
			RequireTwoFactor: current.RequireTwoFactor != policyChanged})
		if err != nil {
			return err
		}
		current.Name, current.PublicBoards, current.RequireTwoFactor, current.Version = row.Name, row.PublicBoards, row.RequireTwoFactor, row.Version
		result = current
		if policyChanged {
			details, _ := json.Marshal(map[string]bool{"requireTwoFactor": row.RequireTwoFactor})
			target := org.String()
			audit := sqlcdb.InsertAuditParams{ActorUserID: &user, OrgID: &org, Action: "organization.two_factor_policy_changed",
				TargetType: new("organization"), TargetID: &target, Details: details}
			meta.apply(&audit)
			if err := q.InsertAudit(ctx, audit); err != nil {
				return err
			}
		}
		return record(ctx, q, user, meta, org, "organization.updated", "organization", org, row.Version)
	})
	return result, err
}

func (s *Service) inManagedOrganization(ctx context.Context, user, org uuid.UUID, write bool, fn func(*tenantTx, Organization) error) error {
	return s.inOrganization(ctx, user, org, write, managedOrganization, fn)
}

// The organization row serializes access changes with resource administration and
// keeps paged reads and their version tags consistent.
func (s *Service) inOrganization(ctx context.Context, user, org uuid.UUID, write bool,
	authorize func(context.Context, *tenantTx, uuid.UUID, uuid.UUID) (Organization, error),
	fn func(*tenantTx, Organization) error,
) error {
	if org == uuid.Nil {
		return ErrNotFound
	}
	return db.InOrgTx(ctx, s.pool, org, func(tx pgx.Tx) error {
		q := s.tenantTx(tx)
		if _, err := authorize(ctx, q, user, org); err != nil {
			return err
		}
		lock := q.ShareOrganizationLock
		if write {
			lock = q.LockOrganization
		}
		if _, err := lock(ctx, org); errors.Is(err, pgx.ErrNoRows) {
			return ErrNotFound
		} else if err != nil {
			return err
		}
		current, err := authorize(ctx, q, user, org)
		if err != nil {
			return err
		}
		return fn(q, current)
	})
}

func managedOrganization(ctx context.Context, q *tenantTx, user, org uuid.UUID) (Organization, error) {
	current, err := getOrganization(ctx, q, user, org)
	if err != nil {
		return Organization{}, err
	}
	if !current.policy().CanManage() {
		return Organization{}, ErrForbidden
	}
	return current, nil
}

func (o Organization) policy() access.Organization {
	return access.Organization{Active: true, Role: access.OrgRole(o.Role)}
}

func normalizeName(name string) (string, error) {
	name = strings.TrimSpace(name)
	if name == "" || strings.ContainsRune(name, 0) || utf8.RuneCountInString(name) > 200 {
		return "", ErrInvalidName
	}
	return name, nil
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

func record(ctx context.Context, q *tenantTx, user uuid.UUID, meta AuditMeta, org uuid.UUID, action, resource string, id uuid.UUID, version int64) error {
	return recordEvent(ctx, q, user, meta, org, action, resource, id, &version)
}

// recordEvent with a nil version marks an event about something under the resource
// (a project's templates or rules), so clients refetch instead of comparing versions.
func recordEvent(ctx context.Context, q *tenantTx, user uuid.UUID, meta AuditMeta, org uuid.UUID, action, resource string, id uuid.UUID, version *int64) error {
	if resource == "issue" && version != nil {
		if err := appendIssueActivity(ctx, q, user, org, id, action, *version); err != nil {
			return err
		}
	}
	target := id.String()
	row := sqlcdb.InsertAuditParams{ActorUserID: &user, OrgID: &org, Action: action, TargetType: &resource, TargetID: &target, Details: []byte("{}")}
	meta.apply(&row)
	if err := q.InsertAudit(ctx, row); err != nil {
		return err
	}
	if err := q.writer.AppendBy(ctx, q.tx, user, sqlcdb.AppendTenantEventParams{OrgID: org, Type: action, ResourceType: resource, ResourceID: id, Version: version}); err != nil {
		return err
	}
	// Automation triggers are matched in the cause's transaction (ADR 0043).
	if resource == "issue" && (action == "issue.created" || action == "issue.updated" || action == "issue.transitioned") {
		return matchAutomations(ctx, q, org, &user, action, id, "")
	}
	return nil
}

// AdminOrganization is one row of an instance administrator's list of every organization.
type AdminOrganization struct {
	ID        uuid.UUID
	Slug      string
	Name      string
	IsMember  bool
	DeletedAt *time.Time
}

// ListAllOrganizations lists every organization for an active instance administrator.
func (s *Service) ListAllOrganizations(ctx context.Context, admin uuid.UUID, cursor *string, limit int32) ([]AdminOrganization, *string, error) {
	after, err := pageStart(cursor, limit)
	if err != nil {
		return nil, nil, err
	}
	var out []AdminOrganization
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
		rows, err := q.ListAllOrganizations(ctx, sqlcdb.ListAllOrganizationsParams{UserID: admin, AfterID: after, PageSize: limit + 1})
		if err != nil {
			return err
		}
		if len(rows) > int(limit) {
			rows = rows[:limit]
			next = encodeCursor(rows[limit-1].ID)
		}
		for _, r := range rows {
			out = append(out, AdminOrganization{ID: r.ID, Slug: r.Slug, Name: r.Name, IsMember: r.IsMember, DeletedAt: r.DeletedAt})
		}
		return nil
	})
	return out, next, err
}

// JoinOrganization adds an active instance administrator to any organization as an owner. It is the
// administrator's route into an organization they were not invited to, and is recorded in that
// organization's audit log as organization.admin_joined. An existing member is left unchanged.
func (s *Service) JoinOrganization(ctx context.Context, admin, org uuid.UUID, meta AuditMeta) error {
	if org == uuid.Nil {
		return ErrNotFound
	}
	return pgx.BeginFunc(ctx, s.pool, func(tx pgx.Tx) error {
		q := s.tenantTx(tx)
		if _, err := q.LockInstanceAdministrator(ctx, admin); errors.Is(err, pgx.ErrNoRows) {
			return ErrForbidden
		} else if err != nil {
			return err
		}
		if err := db.ScopeOrg(ctx, tx, org); err != nil {
			return err
		}
		if _, err := q.LockOrganization(ctx, org); errors.Is(err, pgx.ErrNoRows) {
			return ErrNotFound
		} else if err != nil {
			return err
		}
		if member, err := q.HasOrgMembership(ctx, sqlcdb.HasOrgMembershipParams{OrgID: org, UserID: admin}); err != nil || member {
			return err
		}
		if err := q.CreateOrgMembership(ctx, sqlcdb.CreateOrgMembershipParams{OrgID: org, UserID: admin, Role: string(access.Owner)}); err != nil {
			return err
		}
		return recordEvent(ctx, q, admin, meta, org, "organization.admin_joined", "organization", org, nil)
	})
}
