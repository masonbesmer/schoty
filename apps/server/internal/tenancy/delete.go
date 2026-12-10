package tenancy

import (
	"context"
	"errors"
	"time"

	"schoty/internal/access"
	"schoty/internal/db"
	"schoty/internal/db/sqlcdb"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"
)

// Soft delete (ADR 0081): a deleted organization or project disappears for everyone at once;
// its data stays until it is purged (ADR 0082), and until then it can be restored.

// authorizeDelete allows an instance administrator, or a member whose organization role
// passes ok. A non-member who is not an administrator gets ErrNotFound.
func authorizeDelete(ctx context.Context, q *tenantTx, user, org uuid.UUID, ok func(access.OrgRole) bool) error {
	current, err := getOrganization(ctx, q, user, org)
	if err == nil && ok(access.OrgRole(current.Role)) {
		return nil
	}
	if err != nil && !errors.Is(err, ErrNotFound) {
		return err
	}
	if _, aerr := q.LockInstanceAdministrator(ctx, user); aerr == nil {
		return nil
	} else if !errors.Is(aerr, pgx.ErrNoRows) {
		return aerr
	}
	if err != nil {
		return ErrNotFound
	}
	return ErrForbidden
}

// DeleteOrganization soft-deletes org; its owners or an instance administrator may.
func (s *Service) DeleteOrganization(ctx context.Context, user, org uuid.UUID, meta AuditMeta) error {
	return s.orgTx(ctx, org, func(q *tenantTx) error {
		if err := authorizeDelete(ctx, q, user, org, func(r access.OrgRole) bool { return r == access.Owner }); err != nil {
			return err
		}
		version, err := q.SoftDeleteOrganization(ctx, org)
		if errors.Is(err, pgx.ErrNoRows) {
			return ErrNotFound
		} else if err != nil {
			return err
		}
		return record(ctx, q, user, meta, org, "organization.deleted", "organization", org, version)
	})
}

// RestoreOrganization undoes DeleteOrganization; only an instance administrator may.
func (s *Service) RestoreOrganization(ctx context.Context, admin, org uuid.UUID, meta AuditMeta) error {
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
		if err := db.ScopeAnyOrg(ctx, tx, org); err != nil {
			return err
		}
		version, err := q.RestoreOrganization(ctx, org)
		if errors.Is(err, pgx.ErrNoRows) {
			return ErrNotFound
		} else if err != nil {
			return err
		}
		return record(ctx, q, admin, meta, org, "organization.restored", "organization", org, version)
	})
}

// PurgeOrganization permanently deletes a deleted organization: every row, its audit
// events and its files. Only an instance administrator may; the purge is audited at
// instance level, since the organization's own audit is gone.
func (s *Service) PurgeOrganization(ctx context.Context, admin, org uuid.UUID, meta AuditMeta) error {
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
		if err := q.PurgeOrganization(ctx, org); isNoData(err) {
			return ErrNotFound
		} else if err != nil {
			return err
		}
		if s.attachments != nil {
			if err := s.attachments.SchedulePurge(ctx, tx, org, nil); err != nil {
				return err
			}
		}
		target, kind := org.String(), "organization"
		row := sqlcdb.InsertAuditParams{ActorUserID: &admin, Action: "organization.purged", TargetType: &kind, TargetID: &target, Details: []byte("{}")}
		meta.apply(&row)
		return q.InsertAudit(ctx, row)
	})
}

// PurgeProject permanently deletes a deleted project's data and files. Its row stays as a
// tombstone so the key is never reused. Organization owners or an instance administrator.
func (s *Service) PurgeProject(ctx context.Context, user, org, project uuid.UUID, meta AuditMeta) error {
	return s.orgTx(ctx, org, func(q *tenantTx) error {
		if err := authorizeDelete(ctx, q, user, org, func(r access.OrgRole) bool { return r == access.Owner }); err != nil {
			return err
		}
		files, err := q.PurgeProject(ctx, sqlcdb.PurgeProjectParams{OrgID: org, ID: project})
		if isNoData(err) {
			return ErrNotFound
		} else if err != nil {
			return err
		}
		if s.attachments != nil && len(files) > 0 {
			if err := s.attachments.SchedulePurge(ctx, q.tx, org, files); err != nil {
				return err
			}
		}
		return recordEvent(ctx, q, user, meta, org, "project.purged", "project", project, nil)
	})
}

// isNoData is the purge functions' refusal of a target that is missing, live or purged.
func isNoData(err error) bool {
	var pe *pgconn.PgError
	return errors.As(err, &pe) && pe.Code == "P0002"
}

func canManage(r access.OrgRole) bool { return r == access.Owner || r == access.Admin }

// DeleteProject soft-deletes a project; organization owners and admins, or an instance
// administrator, may.
func (s *Service) DeleteProject(ctx context.Context, user, org, project uuid.UUID, meta AuditMeta) error {
	return s.orgTx(ctx, org, func(q *tenantTx) error {
		if err := authorizeDelete(ctx, q, user, org, canManage); err != nil {
			return err
		}
		version, err := q.SoftDeleteProject(ctx, sqlcdb.SoftDeleteProjectParams{OrgID: org, ID: project})
		if errors.Is(err, pgx.ErrNoRows) {
			return ErrNotFound
		} else if err != nil {
			return err
		}
		return record(ctx, q, user, meta, org, "project.deleted", "project", project, version)
	})
}

// RestoreProject undoes DeleteProject, with the same permission.
func (s *Service) RestoreProject(ctx context.Context, user, org, project uuid.UUID, meta AuditMeta) error {
	return s.orgTx(ctx, org, func(q *tenantTx) error {
		if err := authorizeDelete(ctx, q, user, org, canManage); err != nil {
			return err
		}
		version, err := q.RestoreProject(ctx, sqlcdb.RestoreProjectParams{OrgID: org, ID: project})
		if errors.Is(err, pgx.ErrNoRows) {
			return ErrNotFound
		} else if err != nil {
			return err
		}
		return record(ctx, q, user, meta, org, "project.restored", "project", project, version)
	})
}

// DeletedProject is a soft-deleted project awaiting restore or purge.
type DeletedProject struct {
	ID        uuid.UUID
	Key, Name string
	DeletedAt time.Time
}

// DeletedProjects lists org's deleted projects, with the same permission as RestoreProject.
func (s *Service) DeletedProjects(ctx context.Context, user, org uuid.UUID) ([]DeletedProject, error) {
	var out []DeletedProject
	err := s.orgTx(ctx, org, func(q *tenantTx) error {
		if err := authorizeDelete(ctx, q, user, org, canManage); err != nil {
			return err
		}
		rows, err := q.ListDeletedProjects(ctx, org)
		for _, r := range rows {
			out = append(out, DeletedProject{ID: r.ID, Key: r.Key, Name: r.Name, DeletedAt: *r.DeletedAt})
		}
		return err
	})
	return out, err
}

// orgTx runs fn scoped to a live organization; a missing or deleted one is ErrNotFound.
func (s *Service) orgTx(ctx context.Context, org uuid.UUID, fn func(*tenantTx) error) error {
	if org == uuid.Nil {
		return ErrNotFound
	}
	err := db.InOrgTx(ctx, s.pool, org, func(tx pgx.Tx) error {
		q := s.tenantTx(tx)
		if _, err := q.LockOrganization(ctx, org); errors.Is(err, pgx.ErrNoRows) {
			return ErrNotFound
		} else if err != nil {
			return err
		}
		return fn(q)
	})
	if errors.Is(err, db.ErrOrgDeleted) {
		return ErrNotFound
	}
	return err
}
