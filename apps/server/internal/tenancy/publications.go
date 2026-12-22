package tenancy

import (
	"context"
	"crypto/rand"
	"crypto/sha256"
	"encoding/base64"
	"errors"
	"regexp"
	"slices"
	"strings"
	"unicode/utf8"

	"schoty/internal/api"
	"schoty/internal/db"
	"schoty/internal/db/sqlcdb"
	flow "schoty/internal/workflow"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"
	"github.com/jackc/pgx/v5/pgtype"
	openapi "github.com/oapi-codegen/runtime/types"
)

// Public boards (V6-1, ADR 0052).

var (
	ErrInvalidPublication   = errors.New("tenancy: invalid publication")
	ErrInvalidPublicBoards  = errors.New("tenancy: invalid public boards setting")
	ErrPublicBoardsDisabled = errors.New("tenancy: public boards disabled")
)

// PublicationIssuesError names newly listed issues that are not in the project or trashed.
type PublicationIssuesError struct{ IDs []uuid.UUID }

func (e PublicationIssuesError) Error() string { return ErrInvalidPublication.Error() }
func (e PublicationIssuesError) Unwrap() error { return ErrInvalidPublication }

// EnablePublicBoards allows publishing on this instance (SCHOTY_PUBLIC_BOARDS).
func (s *Service) EnablePublicBoards() { s.publicBoards = true }

// What a publication operation needs (ADR 0052): reading and withdrawing (list, get,
// revoke, delete) are open to workspace owners and admins whatever the settings;
// publishing (create, update to active, rotate) needs the publish right, the instance
// setting and an unarchived project.
type publicationOp int

const (
	publicationRead publicationOp = iota
	publicationWithdraw
	publicationPublish
)

const publicationMaxIssues = 500

var publicationSlug = regexp.MustCompile(`^[a-z0-9-]{3,40}$`)

func publicationValue(row sqlcdb.Publication) api.Publication {
	fields := make([]api.PublicationField, len(row.Fields))
	for i, f := range row.Fields {
		fields[i] = api.PublicationField(f)
	}
	return api.Publication{Id: row.ID, ProjectId: row.ProjectID, Name: row.Name, Layout: api.PublicationLayout(row.Layout),
		Fields: fields, IssueIds: row.IssueIds, Slug: row.Slug, Indexable: row.Indexable, Active: row.Active,
		PublisherId: row.PublisherID, Version: row.Version, CreatedAt: row.CreatedAt, UpdatedAt: row.UpdatedAt}
}

// publicationTokenPrefix marks new tokens so secret scanners and Redact recognize them;
// tokens issued before it (43 base64url characters) keep working.
const publicationTokenPrefix = "schoty_pub_"

// newPublicationToken returns schoty_pub_ plus 32 random bytes (base64url) and the
// SHA-256 of that string.
func newPublicationToken() (string, []byte, error) {
	raw := make([]byte, 32)
	if _, err := rand.Read(raw); err != nil {
		return "", nil, err
	}
	token := publicationTokenPrefix + base64.RawURLEncoding.EncodeToString(raw)
	sum := sha256.Sum256([]byte(token))
	return token, sum[:], nil
}

// publishing loads the project (unreadable: 404) and checks op for the caller.
func (s *Service) publishing(ctx context.Context, q *tenantTx, actor, workspace, project uuid.UUID, current Workspace, op publicationOp) error {
	p, err := getProject(ctx, q, actor, workspace, project, current.policy())
	if err != nil {
		return err
	}
	if op != publicationPublish && p.Policy.Workspace.CanManage() {
		return nil
	}
	// The role first (P17-005): whoever could never publish is not told how the instance is set up.
	if !p.Policy.CanAdminister() {
		return ErrForbidden
	}
	if !s.publicBoards {
		return ErrPublicBoardsDisabled
	}
	if !p.Policy.CanPublish(current.PublicBoards) || op == publicationPublish && p.Policy.Archived {
		return ErrForbidden
	}
	return nil
}

func (s *Service) inPublishing(ctx context.Context, actor, workspace, project uuid.UUID, op publicationOp, fn func(*tenantTx) error) error {
	return s.inWorkspace(ctx, actor, workspace, op != publicationRead, getWorkspace, func(q *tenantTx, current Workspace) error {
		if err := s.publishing(ctx, q, actor, workspace, project, current, op); err != nil {
			return err
		}
		return fn(q)
	})
}

func publicationRow(ctx context.Context, q *tenantTx, workspace, project, id uuid.UUID) (sqlcdb.Publication, error) {
	row, err := q.GetPublication(ctx, sqlcdb.GetPublicationParams{WorkspaceID: workspace, ID: id})
	if errors.Is(err, pgx.ErrNoRows) || err == nil && (row.ProjectID != project || row.DeletedAt != nil) {
		return row, ErrNotFound
	}
	return row, err
}

// proposedPublication validates input. Issues not already stored must be in the project
// and not trashed; stored ones may stay (the projection skips them), so a publication
// whose issue was trashed can still be renamed or revoked.
func proposedPublication(ctx context.Context, q *tenantTx, workspace, project uuid.UUID, in api.PublicationInput, stored sqlcdb.Publication) (sqlcdb.Publication, error) {
	row := sqlcdb.Publication{WorkspaceID: workspace, ProjectID: project, Name: strings.TrimSpace(in.Name), Layout: string(in.Layout),
		Fields: []string{}, IssueIds: in.IssueIds, Active: in.Active == nil || *in.Active, Indexable: in.Indexable != nil && *in.Indexable}
	if slug, err := in.Slug.Get(); err == nil {
		row.Slug = &slug
	}
	if row.Name == "" || strings.ContainsRune(row.Name, 0) || utf8.RuneCountInString(row.Name) > 200 || !in.Layout.Valid() ||
		len(in.IssueIds) > publicationMaxIssues || row.Slug != nil && !publicationSlug.MatchString(*row.Slug) {
		return row, ErrInvalidPublication
	}
	if err := lineText("name", row.Name, stored.Name); err != nil {
		return row, err
	}
	for _, f := range in.Fields {
		if !f.Valid() || slices.Contains(row.Fields, string(f)) {
			return row, ErrInvalidPublication
		}
		row.Fields = append(row.Fields, string(f))
	}
	if in.Layout == api.PublicationLayoutBoard && !slices.Contains(row.Fields, string(api.PublicationFieldStatus)) {
		return row, ErrInvalidPublication
	}
	if row.IssueIds == nil {
		row.IssueIds = []uuid.UUID{}
	}
	seen := map[uuid.UUID]bool{}
	var added []uuid.UUID
	for _, id := range row.IssueIds {
		if seen[id] {
			return row, ErrInvalidPublication
		}
		seen[id] = true
		if !slices.Contains(stored.IssueIds, id) {
			added = append(added, id)
		}
	}
	if len(added) == 0 {
		return row, nil
	}
	ok, err := q.ListPublishableIssues(ctx, sqlcdb.ListPublishableIssuesParams{WorkspaceID: workspace, ProjectID: project, Ids: added})
	if err != nil {
		return row, err
	}
	var bad []uuid.UUID
	for _, id := range added {
		if !slices.Contains(ok, id) {
			bad = append(bad, id)
		}
	}
	if bad != nil {
		return row, PublicationIssuesError{IDs: bad}
	}
	return row, nil
}

func slugTaken(err error) error {
	var pgErr *pgconn.PgError
	if errors.As(err, &pgErr) && pgErr.Code == "23505" && pgErr.ConstraintName == "publications_slug" {
		return ErrSlugTaken
	}
	return err
}

func (s *Service) ListPublications(ctx context.Context, actor, workspace, project uuid.UUID, cursor *string, limit int32) (api.PublicationPage, error) {
	page := api.PublicationPage{Items: []api.Publication{}}
	after, err := pageStart(cursor, limit)
	if err != nil {
		return page, err
	}
	err = s.inPublishing(ctx, actor, workspace, project, publicationRead, func(q *tenantTx) error {
		rows, err := q.ListPublications(ctx, sqlcdb.ListPublicationsParams{WorkspaceID: workspace, ProjectID: project, AfterID: after, PageSize: limit + 1})
		if err != nil {
			return err
		}
		if len(rows) > int(limit) {
			rows = rows[:limit]
			page.NextCursor = encodeCursor(rows[limit-1].ID)
		}
		for _, row := range rows {
			page.Items = append(page.Items, publicationValue(row))
		}
		return nil
	})
	return page, err
}

func (s *Service) GetPublication(ctx context.Context, actor, workspace, project, id uuid.UUID) (api.Publication, error) {
	var value api.Publication
	err := s.inPublishing(ctx, actor, workspace, project, publicationRead, func(q *tenantTx) error {
		row, err := publicationRow(ctx, q, workspace, project, id)
		value = publicationValue(row)
		return err
	})
	return value, err
}

// CreatePublication returns the publication and its token, which is not stored.
func (s *Service) CreatePublication(ctx context.Context, actor, workspace, project uuid.UUID, meta AuditMeta, in api.PublicationInput) (api.Publication, string, error) {
	var value api.Publication
	token, hash, err := newPublicationToken()
	if err != nil {
		return value, "", err
	}
	err = s.inPublishing(ctx, actor, workspace, project, publicationPublish, func(q *tenantTx) error {
		p, err := proposedPublication(ctx, q, workspace, project, in, sqlcdb.Publication{})
		if err != nil {
			return err
		}
		row, err := q.CreatePublication(ctx, sqlcdb.CreatePublicationParams{WorkspaceID: workspace, ProjectID: project, Name: p.Name, Layout: p.Layout,
			Fields: p.Fields, IssueIds: p.IssueIds, TokenHash: hash, Slug: p.Slug, Indexable: p.Indexable, PublisherID: actor, Active: p.Active})
		if err != nil {
			return slugTaken(err)
		}
		value = publicationValue(row)
		return record(ctx, q, actor, meta, workspace, "publication.created", "publication", row.ID, row.Version)
	})
	return value, token, err
}

// ChangePublication replaces the publication, or deletes it when in is nil. The caller
// becomes the publisher. Reactivating it or turning indexable on returns recentAuth,
// the caller's recent-authentication error (nil when recent).
func (s *Service) ChangePublication(ctx context.Context, actor, workspace, project, id uuid.UUID, meta AuditMeta, tag *string, in *api.PublicationInput, recentAuth error) (api.Publication, error) {
	var value api.Publication
	op := publicationWithdraw
	if in != nil && (in.Active == nil || *in.Active) {
		op = publicationPublish
	}
	err := s.inPublishing(ctx, actor, workspace, project, op, func(q *tenantTx) error {
		row, err := publicationRow(ctx, q, workspace, project, id)
		if err != nil {
			return err
		}
		if err := checkVersion(tag, row.Version); err != nil {
			return err
		}
		action := "publication.deleted"
		if in == nil {
			row, err = q.DeletePublication(ctx, sqlcdb.DeletePublicationParams{WorkspaceID: workspace, ID: id})
		} else {
			var p sqlcdb.Publication
			if p, err = proposedPublication(ctx, q, workspace, project, *in, row); err != nil {
				return err
			}
			if (p.Active && !row.Active || p.Indexable && !row.Indexable) && recentAuth != nil {
				return recentAuth
			}
			action = "publication.updated"
			row, err = q.UpdatePublication(ctx, sqlcdb.UpdatePublicationParams{WorkspaceID: workspace, ID: id, Name: p.Name, Layout: p.Layout, Fields: p.Fields,
				IssueIds: p.IssueIds, Slug: p.Slug, Indexable: p.Indexable, Active: p.Active, PublisherID: actor})
		}
		if err != nil {
			return slugTaken(err)
		}
		value = publicationValue(row)
		return record(ctx, q, actor, meta, workspace, action, "publication", id, row.Version)
	})
	return value, err
}

// RotatePublicationToken replaces the token; the old one stops working with the commit.
func (s *Service) RotatePublicationToken(ctx context.Context, actor, workspace, project, id uuid.UUID, meta AuditMeta, tag *string) (api.Publication, string, error) {
	var value api.Publication
	token, hash, err := newPublicationToken()
	if err != nil {
		return value, "", err
	}
	err = s.inPublishing(ctx, actor, workspace, project, publicationPublish, func(q *tenantTx) error {
		row, err := publicationRow(ctx, q, workspace, project, id)
		if err != nil {
			return err
		}
		if err := checkVersion(tag, row.Version); err != nil {
			return err
		}
		if row, err = q.RotatePublicationToken(ctx, sqlcdb.RotatePublicationTokenParams{WorkspaceID: workspace, ID: id, TokenHash: hash, PublisherID: actor}); err != nil {
			return err
		}
		value = publicationValue(row)
		return record(ctx, q, actor, meta, workspace, "publication.token_rotated", "publication", id, row.Version)
	})
	return value, token, err
}

// unpublishMovedIssue removes an issue that moves to another project from that project's
// publications, so it does not reappear if it moves back.
func (m issueMutation) unpublishMovedIssue(ctx context.Context, issue, from uuid.UUID, meta AuditMeta) error {
	rows, err := m.q.UnlistPublishedIssue(ctx, sqlcdb.UnlistPublishedIssueParams{WorkspaceID: m.workspace, ProjectID: from, IssueID: issue})
	if err != nil {
		return err
	}
	for _, row := range rows {
		if err := record(ctx, m.q, m.actor, meta, m.workspace, "publication.updated", "publication", row.ID, row.Version); err != nil {
			return err
		}
	}
	return nil
}

// PublicBoard builds the anonymous projection of the publication named by token or slug.
// The second result reports whether the publication may be indexed.
func (s *Service) PublicBoard(ctx context.Context, token, slug string) (api.PublicBoard, bool, error) {
	var board api.PublicBoard
	var indexable bool
	err := s.livePublication(ctx, token, slug, func(tx pgx.Tx, row sqlcdb.Publication, publisher Workspace) error {
		var err error
		indexable = row.Indexable
		board, err = publicProjection(ctx, tx, row)
		board.WorkspaceName = publisher.Name
		return err
	})
	return board, indexable, err
}

// PublicBoardIndexable reports whether token or slug names a live indexable publication,
// with the same rechecks as PublicBoard but without the projection.
func (s *Service) PublicBoardIndexable(ctx context.Context, token, slug string) (bool, error) {
	var indexable bool
	err := s.livePublication(ctx, token, slug, func(_ pgx.Tx, row sqlcdb.Publication, _ Workspace) error {
		indexable = row.Indexable
		return nil
	})
	return indexable, err
}

// livePublication runs fn for the publication named by token or slug. Every request
// rechecks that the publication is active, its publisher may still publish in the project
// under the workspace's current setting and is not refused by its two-factor policy, and
// the project is not archived. Anything
// else is ErrNotFound.
func (s *Service) livePublication(ctx context.Context, token, slug string, fn func(pgx.Tx, sqlcdb.Publication, Workspace) error) error {
	var hash []byte
	var name *string
	switch {
	case token != "":
		if raw, err := base64.RawURLEncoding.Strict().DecodeString(strings.TrimPrefix(token, publicationTokenPrefix)); err != nil || len(raw) != 32 {
			return ErrNotFound
		}
		sum := sha256.Sum256([]byte(token))
		hash = sum[:]
	case publicationSlug.MatchString(slug):
		name = &slug
	default:
		return ErrNotFound
	}
	var workspace, id uuid.UUID
	err := s.pool.QueryRow(ctx, `SELECT workspace_id, id FROM public_publication($1, $2)`, hash, name).Scan(&workspace, &id)
	if errors.Is(err, pgx.ErrNoRows) {
		return ErrNotFound
	} else if err != nil {
		return err
	}
	return db.InWorkspaceTx(ctx, s.pool, workspace, func(tx pgx.Tx) error {
		q := s.tenantTx(tx)
		row, err := q.GetPublication(ctx, sqlcdb.GetPublicationParams{WorkspaceID: workspace, ID: id})
		if errors.Is(err, pgx.ErrNoRows) || err == nil && (!row.Active || row.DeletedAt != nil) {
			return ErrNotFound
		} else if err != nil {
			return err
		}
		publisher, err := getWorkspace(ctx, q, row.PublisherID, workspace)
		if err != nil {
			return err
		}
		if publisher.TwoFactorBlocked() {
			return ErrNotFound // a publisher refused by the two-factor policy publishes nothing (AZ-1)
		}
		project, err := getProject(ctx, q, row.PublisherID, workspace, row.ProjectID, publisher.policy())
		if err != nil {
			return err
		}
		if project.Policy.Archived || !project.Policy.CanPublish(publisher.PublicBoards) {
			return ErrNotFound
		}
		return fn(tx, row, publisher)
	})
}

// publicProjection reads only the publication's listed issues that are still in its project
// and not trashed, in list order, and copies only the title and the allowlisted fields.
func publicProjection(ctx context.Context, tx pgx.Tx, pub sqlcdb.Publication) (api.PublicBoard, error) {
	board := api.PublicBoard{Name: pub.Name, Layout: api.PublicationLayout(pub.Layout), Fields: []api.PublicationField{}, Issues: []api.PublicIssue{}}
	allowed := map[api.PublicationField]bool{}
	for _, f := range pub.Fields {
		board.Fields = append(board.Fields, api.PublicationField(f))
		allowed[api.PublicationField(f)] = true
	}
	rows, err := tx.Query(ctx, `SELECT i.title, p.key || '-' || i.number, i.status, s.name, s.category, s.color, i.priority, i.start_date, i.due_date,
		CASE WHEN $4 THEN ARRAY(SELECT l.name FROM issue_labels il JOIN labels l ON (l.workspace_id, l.id) = (il.workspace_id, il.label_id)
			WHERE (il.workspace_id, il.issue_id) = (i.workspace_id, i.id) ORDER BY lower(l.name), l.name) END,
		CASE WHEN $5 THEN ARRAY(SELECT u.display_name FROM issue_assignees a JOIN users u ON u.id = a.user_id
			WHERE (a.workspace_id, a.issue_id) = (i.workspace_id, i.id) ORDER BY u.display_name) END
		FROM unnest($3::uuid[]) WITH ORDINALITY AS pick(id, n)
		JOIN issues i ON i.workspace_id = $1 AND i.id = pick.id
		JOIN projects p ON (p.workspace_id, p.id) = (i.workspace_id, i.project_id)
		JOIN project_type_configs t ON (t.workspace_id, t.project_id, t.type_key) = (i.workspace_id, i.project_id, i.type_key)
		LEFT JOIN workflow_versions v ON (v.workspace_id, v.workflow_id, v.version) = (t.workspace_id, t.workflow_id, t.workflow_version)
		LEFT JOIN LATERAL (SELECT * FROM jsonb_to_recordset(v.definition->'statuses') AS x(id text, name text, category text, color text)
			WHERE x.id = i.status LIMIT 1) s ON true
		WHERE i.project_id = $2 AND i.deleted_at IS NULL
		ORDER BY pick.n`, pub.WorkspaceID, pub.ProjectID, pub.IssueIds, allowed[api.PublicationFieldLabels], allowed[api.PublicationFieldAssignees])
	if err != nil {
		return board, err
	}
	defaults := flow.Default().Statuses
	for rows.Next() {
		var key, status, priority string
		var statusName, category, color *string
		var start, due pgtype.Date
		var labels, assignees []string
		var issue api.PublicIssue
		if err := rows.Scan(&issue.Title, &key, &status, &statusName, &category, &color, &priority, &start, &due, &labels, &assignees); err != nil {
			rows.Close()
			return board, err
		}
		if allowed[api.PublicationFieldKey] {
			issue.Key = &key
		}
		if allowed[api.PublicationFieldStatus] {
			if statusName != nil && category != nil && color != nil {
				issue.Status = &api.WorkflowStatus{Id: status, Name: *statusName, Category: api.StatusCategory(*category), Color: *color}
			} else if i := slices.IndexFunc(defaults, func(d api.WorkflowStatus) bool { return d.Id == status }); i >= 0 {
				issue.Status = &defaults[i]
			}
		}
		if allowed[api.PublicationFieldPriority] {
			p := api.Priority(priority)
			issue.Priority = &p
		}
		if allowed[api.PublicationFieldStartDate] && start.Valid {
			issue.StartDate = &openapi.Date{Time: start.Time}
		}
		if allowed[api.PublicationFieldDueDate] && due.Valid {
			issue.DueDate = &openapi.Date{Time: due.Time}
		}
		if allowed[api.PublicationFieldLabels] {
			issue.Labels = &labels
		}
		if allowed[api.PublicationFieldAssignees] {
			issue.Assignees = &assignees
		}
		board.Issues = append(board.Issues, issue)
	}
	return board, rows.Err()
}
