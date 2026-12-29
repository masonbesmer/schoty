package tenancy

import (
	"bytes"
	"context"
	"errors"
	"fmt"
	"strconv"

	"schoty/internal/api"
	"schoty/internal/db/sqlcdb"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
)

var ErrIssueRelationExists = errors.New("issue relation already exists")

// ErrIssueDuplicateInverse is a duplicates edge whose inverse exists: duplicate edges are
// antisymmetric (ADR 0099).
var ErrIssueDuplicateInverse = fmt.Errorf("%w: the other issue already duplicates this one", ErrIssueRelationExists)

const (
	relationCreated = "issue_relation.created"
	relationRemoved = "issue_relation.removed"
)

func relationKind(kind string, inverse bool) api.IssueRelationKind {
	if inverse {
		switch kind {
		case "blocks":
			return "blocked-by"
		case "duplicates":
			return "duplicated-by"
		}
	}
	return api.IssueRelationKind(kind)
}

func relatedIssue(id, project uuid.UUID, prefix, title string, number int64) api.RelatedIssue {
	return api.RelatedIssue{Id: id, ProjectId: project, Key: prefix + "-" + strconv.FormatInt(number, 10), Title: title}
}

func (s *Service) ListIssueRelations(ctx context.Context, actor, workspace, id uuid.UUID, cursor *string, limit int32) (api.IssueRelationPage, error) {
	after, err := pageStart(cursor, limit)
	page := api.IssueRelationPage{Items: []api.IssueRelation{}}
	if err != nil {
		return page, err
	}
	err = s.inWorkspace(ctx, actor, workspace, false, getWorkspace, func(q *tenantTx, current Workspace) error {
		if _, _, err := getReadableIssue(ctx, q, actor, workspace, id, current.policy()); err != nil {
			return err
		}
		projectIDs, prefixes, err := issueProjects(ctx, q, actor, workspace, current.policy(), nil, false)
		if err != nil {
			return err
		}
		rows, err := q.ListVisibleIssueRelations(ctx, sqlcdb.ListVisibleIssueRelationsParams{
			WorkspaceID: workspace, IssueID: id, ReadableProjectIds: projectIDs, AfterID: after, PageSize: limit + 1,
		})
		if err != nil {
			return err
		}
		if len(rows) > int(limit) {
			rows = rows[:limit]
			page.NextCursor = encodeCursor(rows[limit-1].ID)
		}
		for _, row := range rows {
			page.Items = append(page.Items, api.IssueRelation{Id: row.ID, Kind: relationKind(row.Kind, row.Inverse),
				Issue: relatedIssue(row.IssueID, row.ProjectID, prefixes[row.ProjectID], row.Title, row.Number)})
		}
		return nil
	})
	return page, err
}

// ListIssueReferencedBy lists non-trashed issues the caller can read whose description or
// comments reference a readable issue, newest reference first (ADR 0060).
func (s *Service) ListIssueReferencedBy(ctx context.Context, actor, workspace, id uuid.UUID, cursor *string, limit int32) (api.IssueBacklinkPage, error) {
	before, err := pageStart(cursor, limit)
	page := api.IssueBacklinkPage{Items: []api.IssueBacklink{}}
	if err != nil {
		return page, err
	}
	err = s.inWorkspace(ctx, actor, workspace, false, getWorkspace, func(q *tenantTx, current Workspace) error {
		if _, _, err := getReadableIssue(ctx, q, actor, workspace, id, current.policy()); err != nil {
			return err
		}
		projectIDs, prefixes, err := issueProjects(ctx, q, actor, workspace, current.policy(), nil, false)
		if err != nil {
			return err
		}
		rows, err := q.ListIssueBacklinks(ctx, sqlcdb.ListIssueBacklinksParams{
			WorkspaceID: workspace, TargetIssueID: id, ReadableProjectIds: projectIDs, BeforeID: before, PageSize: limit + 1,
		})
		if err != nil {
			return err
		}
		if len(rows) > int(limit) {
			rows = rows[:limit]
			page.NextCursor = encodeCursor(rows[limit-1].ID)
		}
		// Counted under the same rule as the items: references from issues the caller cannot read stay unknown (ADR 0210).
		total, err := q.CountIssueBacklinks(ctx, sqlcdb.CountIssueBacklinksParams{WorkspaceID: workspace, TargetIssueID: id, ReadableProjectIds: projectIDs})
		if err != nil {
			return err
		}
		page.Total = &total
		m := issueMutation{q: q, workspace: workspace, actor: actor, policy: current.policy()}
		for _, row := range rows {
			item := api.IssueBacklink{IssueId: row.IssueID, ProjectId: row.ProjectID, ProjectKey: prefixes[row.ProjectID],
				Key: prefixes[row.ProjectID] + "-" + strconv.FormatInt(row.Number, 10), Title: row.Title, Status: row.Status,
				Source: api.IssueBacklinkSourceDescription, CommentId: row.SourceCommentID}
			if row.SourceCommentID != nil {
				item.Source = api.IssueBacklinkSourceComment
			}
			status, err := m.issueStatus(ctx, sqlcdb.Issue{ProjectID: row.ProjectID, TypeKey: row.TypeKey, Status: row.Status})
			if err != nil {
				return err
			}
			if status != nil {
				item.StatusName, item.StatusCategory = &status.Name, &status.Category
			}
			page.Items = append(page.Items, item)
		}
		return nil
	})
	return page, err
}

type relationCommand struct {
	IssueID    uuid.UUID
	RelationID uuid.UUID
	Tag        *string
	Create     *api.IssueRelationCreate
}

func (s *Service) CreateIssueRelation(ctx context.Context, actor, workspace, id uuid.UUID, meta AuditMeta, tag *string, key string, input api.IssueRelationCreate) (api.IssueRelation, int64, error) {
	return s.mutateIssueRelation(ctx, actor, workspace, meta, key, relationCommand{IssueID: id, Tag: tag, Create: &input})
}

func (s *Service) DeleteIssueRelation(ctx context.Context, actor, workspace, id, relation uuid.UUID, meta AuditMeta, tag *string, key string) (int64, error) {
	_, version, err := s.mutateIssueRelation(ctx, actor, workspace, meta, key, relationCommand{IssueID: id, RelationID: relation, Tag: tag})
	return version, err
}

func (s *Service) mutateIssueRelation(ctx context.Context, actor, workspace uuid.UUID, meta AuditMeta, key string, command relationCommand) (api.IssueRelation, int64, error) {
	var result api.IssueRelation
	var version int64
	digest, err := issueRequestDigest(key, command)
	if err != nil {
		return result, 0, err
	}
	action := relationRemoved
	relationVersion := int64(2)
	if command.Create != nil {
		action = relationCreated
		relationVersion = 1
	}
	err = s.inWorkspace(ctx, actor, workspace, true, getWorkspace, func(q *tenantTx, current Workspace) error {
		m := issueMutation{q: q, actor: actor, workspace: workspace, policy: current.policy()}
		receipt, err := q.FindIssueMutationReceipt(ctx, sqlcdb.FindIssueMutationReceiptParams{WorkspaceID: workspace, ActorID: actor, Operation: action, RequestKey: key})
		if err == nil {
			result, version, err = m.replayRelation(ctx, receipt, digest, command.Create != nil)
			return err
		}
		if !errors.Is(err, pgx.ErrNoRows) {
			return err
		}
		anchor, project, err := m.issue(ctx, command.IssueID, command.Tag, false)
		if err != nil {
			return err
		}
		if err := m.validateStatus(ctx, anchor, project.ID); err != nil {
			return err
		}
		if command.Create != nil {
			result, err = m.linkIssue(ctx, anchor, *command.Create)
		} else {
			result, err = m.unlinkIssue(ctx, anchor.ID, command.RelationID)
		}
		if err != nil {
			return err
		}
		version, err = q.BumpIssueVersion(ctx, sqlcdb.BumpIssueVersionParams{WorkspaceID: workspace, ID: anchor.ID})
		if err != nil {
			return err
		}
		if err := q.SaveIssueMutationReceipt(ctx, sqlcdb.SaveIssueMutationReceiptParams{WorkspaceID: workspace, ActorID: actor, Operation: action,
			RequestKey: key, RequestDigest: digest[:], SourceProjectID: project.ID, IssueID: anchor.ID, Version: version, RelationID: &result.Id}); err != nil {
			return err
		}
		return record(ctx, q, actor, meta, workspace, action, "issue_relation", result.Id, relationVersion)
	})
	return result, version, err
}

func (m issueMutation) writableRelatedIssue(ctx context.Context, id uuid.UUID) (sqlcdb.Issue, Project, error) {
	row, project, err := getReadableIssue(ctx, m.q, m.actor, m.workspace, id, m.policy)
	if err != nil {
		return row, project, err
	}
	if !project.Policy.CanMutateIssues() {
		return row, project, ErrForbidden
	}
	return row, project, m.validateStatus(ctx, row, project.ID)
}

func (m issueMutation) linkIssue(ctx context.Context, anchor sqlcdb.Issue, input api.IssueRelationCreate) (api.IssueRelation, error) {
	result := api.IssueRelation{Kind: input.Kind}
	if input.IssueId == anchor.ID {
		return result, IssueFieldError{Field: "issueId", Code: "self_relation"}
	}
	target, project, err := m.writableRelatedIssue(ctx, input.IssueId)
	if err != nil {
		return result, err
	}
	from, to := anchor.ID, target.ID
	kind := string(input.Kind)
	switch kind {
	case "blocked-by":
		kind, from, to = "blocks", to, from
	case "duplicated-by":
		kind, from, to = "duplicates", to, from
	case "relates":
		if bytes.Compare(from[:], to[:]) > 0 {
			from, to = to, from
		}
	case "blocks", "duplicates":
	default:
		return result, IssueFieldError{Field: "kind", Code: "invalid_relation_kind"}
	}
	if kind == "duplicates" {
		inverse, err := m.q.IssueRelationExists(ctx, sqlcdb.IssueRelationExistsParams{WorkspaceID: m.workspace, Kind: kind, FromIssueID: to, ToIssueID: from})
		if err != nil {
			return result, err
		}
		if inverse {
			return result, ErrIssueDuplicateInverse
		}
	}
	if kind == "blocks" {
		cycle, err := m.q.IssueBlockerCycle(ctx, sqlcdb.IssueBlockerCycleParams{WorkspaceID: m.workspace, SourceID: from, TargetID: to})
		if err != nil {
			return result, err
		}
		if cycle {
			return result, ErrIssueGraphCycle
		}
	}
	edge, err := m.q.CreateIssueRelation(ctx, sqlcdb.CreateIssueRelationParams{WorkspaceID: m.workspace, Kind: kind, FromIssueID: from, ToIssueID: to})
	if errors.Is(err, pgx.ErrNoRows) {
		return result, ErrIssueRelationExists
	}
	if err == nil {
		result.Id = edge.ID
		result.Issue = relatedIssue(target.ID, project.ID, project.Key, target.Title, target.Number)
	}
	return result, err
}

func (m issueMutation) unlinkIssue(ctx context.Context, anchor, id uuid.UUID) (api.IssueRelation, error) {
	edge, err := m.q.GetIssueRelation(ctx, sqlcdb.GetIssueRelationParams{WorkspaceID: m.workspace, ID: id})
	if err != nil {
		return api.IssueRelation{}, missingIssue(err)
	}
	if edge.RemovedAt != nil {
		return api.IssueRelation{}, ErrNotFound
	}
	result, err := m.relationFromAnchor(ctx, anchor, edge)
	if err != nil {
		return result, err
	}
	return result, m.q.RemoveIssueRelation(ctx, sqlcdb.RemoveIssueRelationParams{WorkspaceID: m.workspace, ID: id})
}

func (m issueMutation) relationFromAnchor(ctx context.Context, anchor uuid.UUID, edge sqlcdb.IssueRelation) (api.IssueRelation, error) {
	if anchor != edge.FromIssueID && anchor != edge.ToIssueID {
		return api.IssueRelation{}, ErrNotFound
	}
	other := edge.ToIssueID
	inverse := anchor == other
	if inverse {
		other = edge.FromIssueID
	}
	target, project, err := m.writableRelatedIssue(ctx, other)
	if err != nil {
		return api.IssueRelation{}, err
	}
	return api.IssueRelation{Id: edge.ID, Kind: relationKind(edge.Kind, inverse),
		Issue: relatedIssue(target.ID, project.ID, project.Key, target.Title, target.Number)}, nil
}

func (m issueMutation) replayRelation(ctx context.Context, receipt sqlcdb.IssueMutationReceipt, digest [32]byte, creating bool) (api.IssueRelation, int64, error) {
	if _, err := m.project(ctx, receipt.SourceProjectID, true); err != nil {
		return api.IssueRelation{}, 0, err
	}
	anchor, _, err := getReadableIssue(ctx, m.q, m.actor, m.workspace, receipt.IssueID, m.policy)
	if err != nil {
		return api.IssueRelation{}, 0, err
	}
	if _, err := m.project(ctx, anchor.ProjectID, true); err != nil {
		return api.IssueRelation{}, 0, err
	}
	edge, err := m.q.GetIssueRelation(ctx, sqlcdb.GetIssueRelationParams{WorkspaceID: m.workspace, ID: *receipt.RelationID})
	if err != nil {
		return api.IssueRelation{}, 0, missingIssue(err)
	}
	result, err := m.relationFromAnchor(ctx, anchor.ID, edge)
	if err != nil {
		return api.IssueRelation{}, 0, err
	}
	if anchor.Version != receipt.Version || (edge.RemovedAt == nil) != creating || !bytes.Equal(digest[:], receipt.RequestDigest) {
		return api.IssueRelation{}, 0, ErrIssueIdempotency
	}
	return result, anchor.Version, nil
}
