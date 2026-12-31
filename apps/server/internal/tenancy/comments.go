package tenancy

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"slices"

	"schoty/internal/api"
	"schoty/internal/db/sqlcdb"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
)

func (s *Service) inCollaboration(ctx context.Context, actor, workspace, id uuid.UUID, write bool, fn func(issueMutation, sqlcdb.Issue, Project) error) error {
	return s.inWorkspace(ctx, actor, workspace, write, getWorkspace, func(q *tenantTx, current Workspace) error {
		m := issueMutation{q: q, workspace: workspace, actor: actor, policy: current.policy()}
		row, project, err := getReadableIssue(ctx, q, actor, workspace, id, current.policy())
		if err != nil {
			return err
		}
		return fn(m, row, project)
	})
}

func appendIssueActivity(ctx context.Context, q *tenantTx, actor, workspace, issue uuid.UUID, kind string, version int64, changes []api.IssueActivityChange) error {
	raw, err := encodeChanges(changes)
	if err != nil {
		return err
	}
	return q.InsertIssueActivity(ctx, sqlcdb.InsertIssueActivityParams{WorkspaceID: workspace, IssueID: issue, ActorID: actor, Kind: kind, Version: version, Changes: raw})
}

// beforeCursor is where a newest-first list goes on: before the cursor's row, or from the end.
func beforeCursor(cursor *string, id uuid.UUID) *uuid.UUID {
	if cursor == nil {
		return nil
	}
	return &id
}

func (m issueMutation) recordCollaboration(ctx context.Context, meta AuditMeta, issue uuid.UUID, kind, resource string, id uuid.UUID, version int64, changes ...api.IssueActivityChange) error {
	if err := appendIssueActivity(ctx, m.q, m.actor, m.workspace, issue, kind, version, changes); err != nil {
		return err
	}
	return record(ctx, m.q, m.actor, meta, m.workspace, kind, resource, id, version)
}

func collabVersion(tag *string, version int64) error {
	err := checkVersion(tag, version)
	if errors.Is(err, ErrVersionStale) {
		return IssueVersionError{Current: version}
	}
	return err
}

func (m issueMutation) collaborationReceipt(ctx context.Context, issue uuid.UUID, operation, key string, digest [32]byte) (*sqlcdb.CollaborationReceipt, error) {
	row, err := m.q.FindCollaborationReceipt(ctx, sqlcdb.FindCollaborationReceiptParams{WorkspaceID: m.workspace, ActorID: m.actor, Operation: operation, RequestKey: key})
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	if row.IssueID != issue || !bytes.Equal(row.Digest, digest[:]) {
		return nil, ErrIssueIdempotency
	}
	return &row, nil
}
func (m issueMutation) saveCollaborationReceipt(ctx context.Context, issue, id uuid.UUID, version int64, operation, key string, digest [32]byte) error {
	return m.q.SaveCollaborationReceipt(ctx, sqlcdb.SaveCollaborationReceiptParams{WorkspaceID: m.workspace, ActorID: m.actor, Operation: operation,
		RequestKey: key, Digest: digest[:], IssueID: issue, ResourceID: id, Version: version})
}

func (m issueMutation) commentValue(ctx context.Context, issue sqlcdb.Issue, row sqlcdb.IssueComment) (api.IssueComment, error) {
	value := api.IssueComment{Id: row.ID, ParentId: row.ParentID, Version: row.Version, CreatedAt: row.CreatedAt, UpdatedAt: row.UpdatedAt, DeletedAt: row.DeletedAt}
	if row.DeletedAt == nil {
		doc, err := m.readDocument(ctx, issue, row.Body)
		if err != nil {
			return value, err
		}
		value.AuthorId = &row.AuthorID
		value.Body = &doc
		name := "Former member"
		member, err := m.q.GetWorkspaceMember(ctx, sqlcdb.GetWorkspaceMemberParams{WorkspaceID: m.workspace, UserID: row.AuthorID})
		if err == nil {
			name = member.DisplayName
		} else if !errors.Is(err, pgx.ErrNoRows) {
			return value, err
		}
		name = m.personName(row.AuthorID, name)
		value.AuthorName = &name
	}
	return value, nil
}

// newestFirst reads a list's order: oldest (the default) or newest.
func newestFirst(order *string) (bool, error) {
	if order == nil || *order == "oldest" {
		return false, nil
	}
	if *order != "newest" {
		return false, IssueFieldError{Field: "order", Code: "invalid"}
	}
	return true, nil
}

// ListIssueComments pages an issue's root comments, or the replies to parent, oldest first or
// newest first.
func (s *Service) ListIssueComments(ctx context.Context, actor, workspace, id uuid.UUID, parent *uuid.UUID, order *string, cursor *string, limit int32) (api.CommentPage, error) {
	page := api.CommentPage{Items: []api.IssueComment{}}
	after, err := pageStart(cursor, limit)
	if err != nil {
		return page, err
	}
	err = s.inCollaboration(ctx, actor, workspace, id, false, func(m issueMutation, issue sqlcdb.Issue, _ Project) error {
		newest, err := newestFirst(order)
		if err != nil {
			return err
		}
		if parent != nil {
			if _, err := m.q.GetIssueComment(ctx, sqlcdb.GetIssueCommentParams{WorkspaceID: workspace, IssueID: id, ID: *parent}); err != nil {
				return missingIssue(err)
			}
		}
		var rows []sqlcdb.IssueComment
		if newest {
			rows, err = m.q.ListNewestIssueComments(ctx, sqlcdb.ListNewestIssueCommentsParams{WorkspaceID: workspace, IssueID: id, ParentID: parent, BeforeID: beforeCursor(cursor, after), PageSize: limit + 1})
		} else {
			rows, err = m.q.ListIssueComments(ctx, sqlcdb.ListIssueCommentsParams{WorkspaceID: workspace, IssueID: id, ParentID: parent, AfterID: after, PageSize: limit + 1})
		}
		if err != nil {
			return err
		}
		if len(rows) > int(limit) {
			rows = rows[:limit]
			page.NextCursor = encodeCursor(rows[limit-1].ID)
		}
		// Every reader of the issue reads all of its comments, so the count needs no rule of its own (ADR 0210).
		total, err := m.q.CountIssueComments(ctx, sqlcdb.CountIssueCommentsParams{WorkspaceID: workspace, IssueID: id, ParentID: parent})
		if err != nil {
			return err
		}
		page.Total = &total
		for _, row := range rows {
			value, err := m.commentValue(ctx, issue, row)
			if err != nil {
				return err
			}
			page.Items = append(page.Items, value)
		}
		return nil
	})
	return page, err
}

// RecentIssueComments returns the latest n top-level comments that are not deleted,
// oldest first.
func (s *Service) RecentIssueComments(ctx context.Context, actor, workspace, id uuid.UUID, n int32) ([]api.IssueComment, error) {
	out := []api.IssueComment{}
	err := s.inCollaboration(ctx, actor, workspace, id, false, func(m issueMutation, issue sqlcdb.Issue, _ Project) error {
		rows, err := m.q.ListRecentIssueComments(ctx, sqlcdb.ListRecentIssueCommentsParams{WorkspaceID: workspace, IssueID: id, PageSize: n})
		if err != nil {
			return err
		}
		for i := len(rows) - 1; i >= 0; i-- {
			value, err := m.commentValue(ctx, issue, rows[i])
			if err != nil {
				return err
			}
			out = append(out, value)
		}
		return nil
	})
	return out, err
}

func (s *Service) CreateIssueComment(ctx context.Context, actor, workspace, id uuid.UUID, meta AuditMeta, tag *string, key string, input api.CommentCreate) (api.IssueComment, error) {
	var value api.IssueComment
	digest, err := issueRequestDigest(key, struct {
		Issue uuid.UUID
		Tag   *string
		Input api.CommentCreate
	}{id, tag, input})
	if err != nil {
		return value, err
	}
	err = s.inCollaboration(ctx, actor, workspace, id, true, func(m issueMutation, issue sqlcdb.Issue, project Project) error {
		if !project.Policy.CanComment() {
			return ErrForbidden
		}
		const operation = "comment.created"
		receipt, err := m.collaborationReceipt(ctx, id, operation, key, digest)
		if err != nil {
			return err
		}
		if receipt != nil {
			row, err := m.q.GetIssueComment(ctx, sqlcdb.GetIssueCommentParams{WorkspaceID: workspace, IssueID: id, ID: receipt.ResourceID})
			if err != nil {
				return missingIssue(err)
			}
			if row.Version != receipt.Version {
				return ErrIssueIdempotency
			}
			value, err = m.commentValue(ctx, issue, row)
			return err
		}
		if err := collabVersion(tag, issue.Version); err != nil {
			return err
		}
		row, err := m.addComment(ctx, meta, issue, project, input.ParentId, input.Body)
		if err != nil {
			return err
		}
		if err := m.saveCollaborationReceipt(ctx, id, row.ID, row.Version, operation, key, digest); err != nil {
			return err
		}
		value, err = m.commentValue(ctx, issue, row)
		return err
	})
	return value, err
}

func (s *Service) ChangeIssueComment(ctx context.Context, actor, workspace, id, comment uuid.UUID, meta AuditMeta, tag *string, body *api.RichTextDoc) (api.IssueComment, error) {
	var value api.IssueComment
	err := s.inCollaboration(ctx, actor, workspace, id, true, func(m issueMutation, issue sqlcdb.Issue, project Project) error {
		row, err := m.q.GetIssueComment(ctx, sqlcdb.GetIssueCommentParams{WorkspaceID: workspace, IssueID: id, ID: comment})
		if err != nil {
			return missingIssue(err)
		}
		if row.DeletedAt != nil {
			return ErrNotFound
		}
		if !project.Policy.CanComment() || row.AuthorID != actor && (body != nil || !project.Policy.CanAdminister()) {
			return ErrForbidden
		}
		if err := collabVersion(tag, row.Version); err != nil {
			return err
		}
		if err := m.validateStatus(ctx, issue, project.ID); err != nil {
			return err
		}
		if err := m.q.SaveCommentRevision(ctx, sqlcdb.SaveCommentRevisionParams{WorkspaceID: workspace, IssueID: id, CommentID: comment, Version: row.Version, Body: row.Body, EditedBy: actor}); err != nil {
			return err
		}
		operation := "comment.deleted"
		var links documentLinks
		if body == nil {
			// What a deleted comment said goes with it, its earlier versions too (ADR 0173).
			if err := m.q.BlankCommentRevisions(ctx, sqlcdb.BlankCommentRevisionsParams{WorkspaceID: workspace, IssueID: id, CommentID: comment}); err != nil {
				return err
			}
			row, err = m.q.DeleteIssueComment(ctx, sqlcdb.DeleteIssueCommentParams{WorkspaceID: workspace, IssueID: id, ID: comment})
		} else {
			operation = "comment.updated"
			if len(body.Content) == 0 {
				return IssueFieldError{Field: "body", Code: "empty_comment"}
			}
			hidden, err := m.hiddenReferences(ctx, issue, row.Body, false)
			if err != nil {
				return err
			}
			var doc []byte
			doc, links, err = m.prepareDocument(ctx, issue, *body, "body", hidden)
			if err != nil {
				return err
			}
			row, err = m.q.UpdateIssueComment(ctx, sqlcdb.UpdateIssueCommentParams{WorkspaceID: workspace, IssueID: id, ID: comment, Body: doc})
		}
		if err != nil {
			return err
		}
		if err := m.indexDocument(ctx, id, &comment, links); err != nil {
			return err
		}
		if err := m.recordCollaboration(ctx, meta, id, operation, "comment", comment, row.Version); err != nil {
			return err
		}
		value, err = m.commentValue(ctx, issue, row)
		return err
	})
	return value, err
}

// ListIssueActivity pages what happened to an issue, oldest first or newest first.
func (s *Service) ListIssueActivity(ctx context.Context, actor, workspace, id uuid.UUID, order *string, cursor *string, limit int32) (api.IssueActivityPage, error) {
	page := api.IssueActivityPage{Items: []api.IssueActivity{}}
	after, err := pageStart(cursor, limit)
	if err != nil {
		return page, err
	}
	err = s.inCollaboration(ctx, actor, workspace, id, false, func(m issueMutation, _ sqlcdb.Issue, _ Project) error {
		newest, err := newestFirst(order)
		if err != nil {
			return err
		}
		var rows []sqlcdb.ListIssueActivityRow
		if newest {
			var older []sqlcdb.ListNewestIssueActivityRow
			older, err = m.q.ListNewestIssueActivity(ctx, sqlcdb.ListNewestIssueActivityParams{WorkspaceID: workspace, IssueID: id, BeforeID: beforeCursor(cursor, after), PageSize: limit + 1})
			for _, row := range older {
				rows = append(rows, sqlcdb.ListIssueActivityRow(row))
			}
		} else {
			rows, err = m.q.ListIssueActivity(ctx, sqlcdb.ListIssueActivityParams{WorkspaceID: workspace, IssueID: id, AfterID: after, PageSize: limit + 1})
		}
		if err != nil {
			return err
		}
		if len(rows) > int(limit) {
			rows = rows[:limit]
			page.NextCursor = encodeCursor(rows[limit-1].ID)
		}
		// As for comments, every reader of the issue reads all of its activity (ADR 0210).
		count, err := m.q.CountIssueActivity(ctx, sqlcdb.CountIssueActivityParams{WorkspaceID: workspace, IssueID: id})
		if err != nil {
			return err
		}
		page.Total, page.CommentEntries = &count.Total, &count.CommentEntries
		for _, row := range rows {
			item := api.IssueActivity{Id: row.ID, ActorId: row.ActorID, Kind: row.Kind, Version: row.Version, OccurredAt: row.OccurredAt,
				FromStatus: row.FromStatus, ToStatus: row.ToStatus}
			// Stored by this server (ADR 0111); a row that does not read as changes is listed without them.
			var changes []api.IssueActivityChange
			if len(row.Changes) > 0 && json.Unmarshal(row.Changes, &changes) == nil && len(changes) > 0 {
				item.Changes = &changes
			}
			page.Items = append(page.Items, item)
		}
		return nil
	})
	return page, err
}

// addComment creates a comment in the current transaction with the same validation,
// mentions, notifications, audit, and event as a person's comment. Automation uses it so
// the comment commits with its step.
func (m issueMutation) addComment(ctx context.Context, meta AuditMeta, issue sqlcdb.Issue, project Project, parentID *uuid.UUID, body api.RichTextDoc) (sqlcdb.IssueComment, error) {
	var row sqlcdb.IssueComment
	id, workspace, actor := issue.ID, m.workspace, m.actor
	if err := m.validateStatus(ctx, issue, project.ID); err != nil {
		return row, err
	}
	if parentID != nil {
		parent, err := m.q.GetIssueComment(ctx, sqlcdb.GetIssueCommentParams{WorkspaceID: workspace, IssueID: id, ID: *parentID})
		if err != nil {
			return row, missingIssue(err)
		}
		if parent.DeletedAt != nil {
			return row, ErrNotFound
		}
	}
	if len(body.Content) == 0 {
		return row, IssueFieldError{Field: "body", Code: "empty_comment"}
	}
	doc, links, err := m.prepareDocument(ctx, issue, body, "body", nil)
	if err != nil {
		return row, err
	}
	row, err = m.q.CreateIssueComment(ctx, sqlcdb.CreateIssueCommentParams{WorkspaceID: workspace, IssueID: id, ParentID: parentID, AuthorID: actor, Body: doc})
	if err != nil {
		return row, err
	}
	if err := m.indexDocument(ctx, id, &row.ID, links); err != nil {
		return row, err
	}
	watchers, err := m.watchers(ctx, issue)
	if err != nil {
		return row, err
	}
	watchers = slices.DeleteFunc(watchers, func(u uuid.UUID) bool { return slices.Contains(links.mentions, u) })
	if err := m.notify(ctx, "commented", id, project.ID, &row.ID, watchers); err != nil {
		return row, err
	}
	return row, m.recordCollaboration(ctx, meta, id, "comment.created", "comment", row.ID, row.Version)
}
