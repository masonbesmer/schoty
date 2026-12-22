package tenancy

import (
	"context"
	"encoding/json"
	"errors"
	"strings"
	"time"
	"unicode/utf8"

	"schoty/internal/agentrun"
	"schoty/internal/api"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
)

// Agent pipelines (V4-3, ADR 0046): per project, a draft that may be incomplete and
// immutable published versions. Project managers edit and publish; contributors read.

type Pipeline struct {
	ID, ProjectID        uuid.UUID
	Name                 string
	Draft                agentrun.Definition
	DraftProblems        agentrun.Problems
	PublishedVersion     *int32
	Published            *agentrun.Definition
	CreatedAt, UpdatedAt time.Time
	Version              int64
}

const pipelineColumns = `p.id, p.project_id, p.name, p.draft, p.published_version, v.definition, p.created_at, p.updated_at, p.version
	FROM pipelines p LEFT JOIN pipeline_versions v ON (v.workspace_id, v.pipeline_id, v.number) = (p.workspace_id, p.id, p.published_version)`

func scanPipeline(row pgx.Row) (Pipeline, error) {
	var p Pipeline
	var draft, published []byte
	err := row.Scan(&p.ID, &p.ProjectID, &p.Name, &draft, &p.PublishedVersion, &published, &p.CreatedAt, &p.UpdatedAt, &p.Version)
	if errors.Is(err, pgx.ErrNoRows) {
		return p, ErrNotFound
	} else if err != nil {
		return p, err
	}
	if err := json.Unmarshal(draft, &p.Draft); err != nil {
		return p, err
	}
	if published != nil {
		var d agentrun.Definition
		if err := json.Unmarshal(published, &d); err != nil {
			return p, err
		}
		p.Published = &d
	}
	p.DraftProblems = pipelineProblems(p.Draft)
	return p, nil
}

func pipelineProblems(d agentrun.Definition) agentrun.Problems {
	err := agentrun.Validate(d)
	var p agentrun.Problems
	if errors.As(err, &p) {
		return p
	}
	if err != nil {
		return agentrun.Problems{{Message: "Only schemaVersion 1 pipelines are supported."}}
	}
	return nil
}

// inPipelines runs fn in a project whose pipelines the actor may read (contributors and
// managers) or, with write, edit (managers of a project that is not archived).
func (s *Service) inPipelines(ctx context.Context, actor, workspace, project uuid.UUID, write bool, fn func(*tenantTx) error) error {
	return s.inProject(ctx, actor, workspace, project, write, func(q *tenantTx, p Project) error {
		switch {
		case write && (!p.Policy.CanAdminister() || p.Policy.Archived):
			return ErrForbidden
		case !p.Policy.CanAdminister() && !p.Policy.CanMutateIssues():
			return ErrForbidden
		}
		return fn(q)
	})
}

func getPipeline(ctx context.Context, q *tenantTx, workspace, project, id uuid.UUID, lock bool) (Pipeline, error) {
	if lock {
		if _, err := q.tx.Exec(ctx, `SELECT 1 FROM pipelines WHERE workspace_id = $1 AND project_id = $2 AND id = $3 FOR UPDATE`, workspace, project, id); err != nil {
			return Pipeline{}, err
		}
	}
	return scanPipeline(q.tx.QueryRow(ctx, `SELECT `+pipelineColumns+` WHERE p.workspace_id = $1 AND p.project_id = $2 AND p.id = $3`, workspace, project, id))
}

func pipelineDraft(name string, d agentrun.Definition) (string, []byte, error) {
	name = strings.TrimSpace(name)
	if name == "" || utf8.RuneCountInString(name) > 100 || strings.ContainsRune(name, 0) {
		return "", nil, IssueFieldError{Field: "name", Code: "invalid_name"}
	}
	if d.SchemaVersion != agentrun.SchemaVersion {
		return "", nil, IssueFieldError{Field: "draft", Code: "unsupported_schema"}
	}
	if d.Stages == nil {
		d.Stages = []agentrun.Stage{}
	}
	raw, err := json.Marshal(d)
	if err != nil || len(raw) > 128<<10 || len(d.Stages) > agentrun.MaxStages {
		return "", nil, IssueFieldError{Field: "draft", Code: "too_large"}
	}
	return name, raw, nil
}

func pipelinesEvent(ctx context.Context, q *tenantTx, workspace, project uuid.UUID) error {
	return q.writer.Append(ctx, q.tx, appendEvent(workspace, "project.pipelines_changed", "project", project))
}

func (s *Service) ListPipelines(ctx context.Context, actor, workspace, project uuid.UUID) ([]Pipeline, error) {
	out := []Pipeline{}
	err := s.inPipelines(ctx, actor, workspace, project, false, func(q *tenantTx) error {
		rows, err := q.tx.Query(ctx, `SELECT `+pipelineColumns+` WHERE p.workspace_id = $1 AND p.project_id = $2 ORDER BY p.name, p.id LIMIT 200`, workspace, project)
		if err != nil {
			return err
		}
		out, err = pgx.CollectRows(rows, func(r pgx.CollectableRow) (Pipeline, error) { return scanPipeline(r) })
		return err
	})
	return out, err
}

func (s *Service) GetPipeline(ctx context.Context, actor, workspace, project, id uuid.UUID) (Pipeline, error) {
	var out Pipeline
	err := s.inPipelines(ctx, actor, workspace, project, false, func(q *tenantTx) error {
		var err error
		out, err = getPipeline(ctx, q, workspace, project, id, false)
		return err
	})
	return out, err
}

func (s *Service) CreatePipeline(ctx context.Context, actor, workspace, project uuid.UUID, meta AuditMeta, name string, draft agentrun.Definition) (Pipeline, error) {
	name, raw, err := pipelineDraft(name, draft)
	if err != nil {
		return Pipeline{}, err
	}
	var out Pipeline
	err = s.inPipelines(ctx, actor, workspace, project, true, func(q *tenantTx) error {
		if err := lineText("name", name, ""); err != nil {
			return err
		}
		if err := checkNameFree(ctx, q, "pipeline", `SELECT FROM pipelines WHERE workspace_id = $1 AND project_id = $2 AND lower(name) = lower($3)`, workspace, project, name); err != nil {
			return err
		}
		var id uuid.UUID
		if err := q.tx.QueryRow(ctx, `INSERT INTO pipelines (workspace_id, project_id, name, draft) VALUES ($1, $2, $3, $4) RETURNING id`,
			workspace, project, name, raw).Scan(&id); err != nil {
			return err
		}
		if err := gitAudit(ctx, q, actor, meta, workspace, "pipeline.created", "pipeline", id, map[string]any{"name": name, "projectId": project}); err != nil {
			return err
		}
		if out, err = getPipeline(ctx, q, workspace, project, id, false); err != nil {
			return err
		}
		return pipelinesEvent(ctx, q, workspace, project)
	})
	return out, err
}

func (s *Service) UpdatePipeline(ctx context.Context, actor, workspace, project, id uuid.UUID, meta AuditMeta, tag *string, name string, draft agentrun.Definition) (Pipeline, error) {
	name, raw, err := pipelineDraft(name, draft)
	if err != nil {
		return Pipeline{}, err
	}
	var out Pipeline
	err = s.inPipelines(ctx, actor, workspace, project, true, func(q *tenantTx) error {
		current, err := getPipeline(ctx, q, workspace, project, id, true)
		if err != nil {
			return err
		}
		if err := checkVersion(tag, current.Version); err != nil {
			return err
		}
		if err := lineText("name", name, current.Name); err != nil {
			return err
		}
		if err := checkNameFree(ctx, q, "pipeline", `SELECT FROM pipelines WHERE workspace_id = $1 AND project_id = $2 AND lower(name) = lower($3) AND id <> $4`, workspace, project, name, id); err != nil {
			return err
		}
		if _, err := q.tx.Exec(ctx, `UPDATE pipelines SET name = $3, draft = $4, updated_at = now(), version = version + 1 WHERE workspace_id = $1 AND id = $2`,
			workspace, id, name, raw); err != nil {
			return err
		}
		if err := gitAudit(ctx, q, actor, meta, workspace, "pipeline.updated", "pipeline", id, map[string]any{"name": name}); err != nil {
			return err
		}
		if out, err = getPipeline(ctx, q, workspace, project, id, false); err != nil {
			return err
		}
		return pipelinesEvent(ctx, q, workspace, project)
	})
	return out, err
}

// PublishPipeline stores a valid draft as the next immutable version.
func (s *Service) PublishPipeline(ctx context.Context, actor, workspace, project, id uuid.UUID, meta AuditMeta, tag *string) (Pipeline, error) {
	var out Pipeline
	err := s.inPipelines(ctx, actor, workspace, project, true, func(q *tenantTx) error {
		current, err := getPipeline(ctx, q, workspace, project, id, true)
		if err != nil {
			return err
		}
		if err := checkVersion(tag, current.Version); err != nil {
			return err
		}
		if len(current.DraftProblems) > 0 {
			return current.DraftProblems
		}
		next := int32(1)
		if current.PublishedVersion != nil {
			next = *current.PublishedVersion + 1
		}
		raw, _ := json.Marshal(current.Draft)
		if _, err := q.tx.Exec(ctx, `INSERT INTO pipeline_versions (workspace_id, pipeline_id, number, definition, published_by) VALUES ($1, $2, $3, $4, $5)`,
			workspace, id, next, raw, actor); err != nil {
			return err
		}
		if _, err := q.tx.Exec(ctx, `UPDATE pipelines SET published_version = $3, updated_at = now(), version = version + 1 WHERE workspace_id = $1 AND id = $2`,
			workspace, id, next); err != nil {
			return err
		}
		if err := gitAudit(ctx, q, actor, meta, workspace, "pipeline.published", "pipeline", id, map[string]any{"version": next}); err != nil {
			return err
		}
		if out, err = getPipeline(ctx, q, workspace, project, id, false); err != nil {
			return err
		}
		return pipelinesEvent(ctx, q, workspace, project)
	})
	return out, err
}

func (s *Service) ListPipelineVersions(ctx context.Context, actor, workspace, project, id uuid.UUID) ([]api.PipelineVersion, error) {
	out := []api.PipelineVersion{}
	err := s.inPipelines(ctx, actor, workspace, project, false, func(q *tenantTx) error {
		if _, err := getPipeline(ctx, q, workspace, project, id, false); err != nil {
			return err
		}
		rows, err := q.tx.Query(ctx, `SELECT number, definition, published_by, published_at FROM pipeline_versions
			WHERE workspace_id = $1 AND pipeline_id = $2 ORDER BY number DESC LIMIT 100`, workspace, id)
		if err != nil {
			return err
		}
		out, err = pgx.CollectRows(rows, func(r pgx.CollectableRow) (api.PipelineVersion, error) {
			var v api.PipelineVersion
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
