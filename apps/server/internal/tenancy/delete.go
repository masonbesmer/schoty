package tenancy

import (
	"context"
	"encoding/json"
	"errors"
	"time"

	"schoty/internal/access"
	"schoty/internal/db"
	"schoty/internal/db/sqlcdb"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"
)

// Soft delete (ADR 0081): a deleted workspace or project disappears for everyone at once;
// its data stays until it is purged (ADR 0082), and until then it can be restored.

// authorizeDelete allows an instance administrator, or a member whose workspace role
// passes ok. A non-member who is not an administrator gets ErrNotFound.
func authorizeDelete(ctx context.Context, q *tenantTx, user, workspace uuid.UUID, ok func(access.WorkspaceRole) bool) error {
	current, err := getWorkspace(ctx, q, user, workspace)
	if err == nil && ok(access.WorkspaceRole(current.Role)) {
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

// DeleteWorkspace soft-deletes workspace; its owners or an instance administrator may.
func (s *Service) DeleteWorkspace(ctx context.Context, user, workspace uuid.UUID, meta AuditMeta) error {
	return s.workspaceTx(ctx, workspace, func(q *tenantTx) error {
		if err := authorizeDelete(ctx, q, user, workspace, func(r access.WorkspaceRole) bool { return r == access.Owner }); err != nil {
			return err
		}
		version, err := q.SoftDeleteWorkspace(ctx, sqlcdb.SoftDeleteWorkspaceParams{ID: workspace, DeletedBy: user})
		if errors.Is(err, pgx.ErrNoRows) {
			return ErrNotFound
		} else if err != nil {
			return err
		}
		return record(ctx, q, user, meta, workspace, "workspace.deleted", "workspace", workspace, version)
	})
}

// RestoreWorkspace undoes DeleteWorkspace; only an instance administrator may.
func (s *Service) RestoreWorkspace(ctx context.Context, admin, workspace uuid.UUID, meta AuditMeta) error {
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
		if err := db.ScopeAnyWorkspace(ctx, tx, workspace); err != nil {
			return err
		}
		version, err := q.RestoreWorkspace(ctx, workspace)
		if errors.Is(err, pgx.ErrNoRows) {
			return ErrNotFound
		} else if err != nil {
			return err
		}
		// Dispatch jobs of a deleted workspace finish without staging its events (QA A13-2);
		// the restore stages them, in order, under the workspace row's lock as dispatch does.
		if _, err := tx.Exec(ctx, `INSERT INTO outbox_dispatches (workspace_id, event_seq)
			SELECT e.workspace_id, e.seq FROM outbox_events e WHERE e.workspace_id = $1
				AND NOT EXISTS (SELECT FROM outbox_dispatches d WHERE d.workspace_id = e.workspace_id AND d.event_seq = e.seq)
			ORDER BY e.seq
			ON CONFLICT ON CONSTRAINT outbox_dispatches_pkey DO NOTHING`, workspace); err != nil {
			return err
		}
		return record(ctx, q, admin, meta, workspace, "workspace.restored", "workspace", workspace, version)
	})
}

// PurgeWorkspace permanently deletes a deleted workspace: every row, its audit
// events and its files. Only an instance administrator may; the purge is audited at
// instance level, since the workspace's own audit is gone.
func (s *Service) PurgeWorkspace(ctx context.Context, admin, workspace uuid.UUID, meta AuditMeta) error {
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
		// Read before the row is gone: the purge record is all that is left to say which workspace it was (ADR 0180).
		var name, slug string
		if err := db.ScopeAnyWorkspace(ctx, tx, workspace); err != nil {
			return err
		}
		if err := tx.QueryRow(ctx, `SELECT name, slug FROM workspaces WHERE id = $1`, workspace).Scan(&name, &slug); errors.Is(err, pgx.ErrNoRows) {
			return ErrNotFound
		} else if err != nil {
			return err
		}
		if _, err := tx.Exec(ctx, `SELECT set_config('schoty.workspace_id', '', true)`); err != nil {
			return err
		}
		if err := q.PurgeWorkspace(ctx, workspace); isNoData(err) {
			return ErrNotFound
		} else if err != nil {
			return err
		}
		if s.attachments != nil {
			if err := s.attachments.SchedulePurge(ctx, tx, workspace, nil); err != nil {
				return err
			}
		}
		// The disabled accounts an import made for this workspace go with it, unless something else needs them (ADR 0181).
		placeholders, err := q.PurgeImportPlaceholders(ctx)
		if err != nil {
			return err
		}
		target, kind := workspace.String(), "workspace"
		details, err := json.Marshal(map[string]any{"name": name, "slug": slug, "placeholderAccounts": placeholders})
		if err != nil {
			return err
		}
		row := sqlcdb.InsertAuditParams{ActorUserID: &admin, Action: "workspace.purged", TargetType: &kind, TargetID: &target, Details: details}
		meta.apply(&row)
		return q.InsertAudit(ctx, row)
	})
}

// PurgeProject permanently deletes a deleted project's data and files. Its row stays as a
// tombstone so the key is never reused. Workspace owners or an instance administrator.
func (s *Service) PurgeProject(ctx context.Context, user, workspace, project uuid.UUID, meta AuditMeta) error {
	return s.workspaceTx(ctx, workspace, func(q *tenantTx) error {
		if err := authorizeDelete(ctx, q, user, workspace, func(r access.WorkspaceRole) bool { return r == access.Owner }); err != nil {
			return err
		}
		label, err := projectLabel(ctx, q, workspace, project) // read before the row is gone
		if err != nil {
			return err
		}
		files, err := q.PurgeProject(ctx, sqlcdb.PurgeProjectParams{WorkspaceID: workspace, ID: project})
		if isNoData(err) {
			return ErrNotFound
		} else if err != nil {
			return err
		}
		if s.attachments != nil && len(files) > 0 {
			if err := s.attachments.SchedulePurge(ctx, q.tx, workspace, files); err != nil {
				return err
			}
		}
		return recordDetails(ctx, q, user, meta, workspace, "project.purged", "project", project, nil, label)
	})
}

// isNoData is the purge functions' refusal of a target that is missing, live or purged.
func isNoData(err error) bool {
	var pe *pgconn.PgError
	return errors.As(err, &pe) && pe.Code == "P0002"
}

func canManage(r access.WorkspaceRole) bool { return r == access.Owner || r == access.Admin }

// DeleteProject soft-deletes a project; workspace owners and admins, or an instance
// administrator, may.
func (s *Service) DeleteProject(ctx context.Context, user, workspace, project uuid.UUID, meta AuditMeta) error {
	return s.workspaceTx(ctx, workspace, func(q *tenantTx) error {
		if err := authorizeDelete(ctx, q, user, workspace, canManage); err != nil {
			return err
		}
		version, err := q.SoftDeleteProject(ctx, sqlcdb.SoftDeleteProjectParams{WorkspaceID: workspace, ID: project})
		if errors.Is(err, pgx.ErrNoRows) {
			return ErrNotFound
		} else if err != nil {
			return err
		}
		label, err := projectLabel(ctx, q, workspace, project)
		if err != nil {
			return err
		}
		return recordDetails(ctx, q, user, meta, workspace, "project.deleted", "project", project, &version, label)
	})
}

// RestoreProject undoes DeleteProject, with the same permission.
func (s *Service) RestoreProject(ctx context.Context, user, workspace, project uuid.UUID, meta AuditMeta) error {
	return s.workspaceTx(ctx, workspace, func(q *tenantTx) error {
		if err := authorizeDelete(ctx, q, user, workspace, canManage); err != nil {
			return err
		}
		version, err := q.RestoreProject(ctx, sqlcdb.RestoreProjectParams{WorkspaceID: workspace, ID: project})
		if errors.Is(err, pgx.ErrNoRows) {
			return ErrNotFound
		} else if err != nil {
			return err
		}
		label, err := projectLabel(ctx, q, workspace, project)
		if err != nil {
			return err
		}
		// Not project.restored, which is unarchiving (QA A03-4).
		return recordDetails(ctx, q, user, meta, workspace, "project.undeleted", "project", project, &version, label)
	})
}

// projectLabel is a project's key and name for audit details, so that a row stays
// readable after the project is purged; deleted projects included.
func projectLabel(ctx context.Context, q *tenantTx, workspace, project uuid.UUID) (map[string]any, error) {
	var key, name string
	err := q.tx.QueryRow(ctx, `SELECT key, name FROM projects WHERE workspace_id = $1 AND id = $2`, workspace, project).Scan(&key, &name)
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, nil
	}
	return map[string]any{"key": key, "name": name}, err
}

// DeletedProject is a soft-deleted project awaiting restore or purge.
type DeletedProject struct {
	ID        uuid.UUID
	Key, Name string
	DeletedAt time.Time
}

// DeletedProjects lists workspace's deleted projects, with the same permission as RestoreProject.
func (s *Service) DeletedProjects(ctx context.Context, user, workspace uuid.UUID) ([]DeletedProject, error) {
	var out []DeletedProject
	err := s.workspaceTx(ctx, workspace, func(q *tenantTx) error {
		if err := authorizeDelete(ctx, q, user, workspace, canManage); err != nil {
			return err
		}
		rows, err := q.ListDeletedProjects(ctx, workspace)
		for _, r := range rows {
			out = append(out, DeletedProject{ID: r.ID, Key: r.Key, Name: r.Name, DeletedAt: *r.DeletedAt})
		}
		return err
	})
	return out, err
}

// workspaceTx runs fn scoped to a live workspace; a missing or deleted one is ErrNotFound.
func (s *Service) workspaceTx(ctx context.Context, workspace uuid.UUID, fn func(*tenantTx) error) error {
	if workspace == uuid.Nil {
		return ErrNotFound
	}
	err := db.InWorkspaceTx(ctx, s.pool, workspace, func(tx pgx.Tx) error {
		q := s.tenantTx(tx)
		if _, err := q.LockWorkspace(ctx, workspace); errors.Is(err, pgx.ErrNoRows) {
			return ErrNotFound
		} else if err != nil {
			return err
		}
		return fn(q)
	})
	if errors.Is(err, db.ErrWorkspaceDeleted) {
		return ErrNotFound
	}
	return err
}
