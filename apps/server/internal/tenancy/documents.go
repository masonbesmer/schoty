package tenancy

import (
	"context"
	"encoding/json"
	"errors"
	"strconv"

	"schoty/internal/access"
	"schoty/internal/api"
	"schoty/internal/db/sqlcdb"
	"schoty/internal/richtext"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
)

type documentReference struct {
	label   string
	visible bool
}

func (m issueMutation) documentReference(ctx context.Context, issue sqlcdb.Issue, ref richtext.Reference) (documentReference, error) {
	switch ref.Kind {
	case "mention":
		member, err := m.q.GetOrgMember(ctx, sqlcdb.GetOrgMemberParams{OrgID: m.org, UserID: ref.ID})
		if errors.Is(err, pgx.ErrNoRows) {
			return documentReference{}, nil
		}
		if err != nil {
			return documentReference{}, err
		}
		if !member.Active {
			return documentReference{}, nil
		}
		_, err = getProject(ctx, m.q, ref.ID, m.org, issue.ProjectID, access.Organization{Role: access.OrgRole(member.Role), Active: true})
		if errors.Is(err, ErrNotFound) {
			return documentReference{}, nil
		}
		return documentReference{member.DisplayName, err == nil}, err
	case "issueRef":
		row, project, err := getReadableIssue(ctx, m.q, m.actor, m.org, ref.ID, m.policy)
		if errors.Is(err, ErrNotFound) {
			return documentReference{}, nil
		}
		if err != nil {
			return documentReference{}, err
		}
		return documentReference{project.Key + "-" + strconv.FormatInt(row.Number, 10), true}, nil
	case "image":
		row, err := m.q.GetIssueAttachment(ctx, sqlcdb.GetIssueAttachmentParams{OrgID: m.org, ID: ref.ID})
		if errors.Is(err, pgx.ErrNoRows) {
			return documentReference{}, nil
		}
		if err != nil {
			return documentReference{}, err
		}
		return documentReference{visible: row.IssueID == issue.ID && row.State == "ready" && inlineMedia(row.MediaType)}, nil
	default:
		return documentReference{}, nil
	}
}

func (m issueMutation) rewriteDocument(ctx context.Context, issue sqlcdb.Issue, doc *api.RichTextDoc, write bool) ([]uuid.UUID, error) {
	cache := map[richtext.Reference]documentReference{}
	var mentions []uuid.UUID
	err := richtext.Rewrite(doc, func(ref richtext.Reference) (string, bool, error) {
		if result, ok := cache[ref]; ok {
			return result.label, result.visible, nil
		}
		if len(cache) >= 100 {
			return "", false, richtext.ErrDocument
		}
		result, err := m.documentReference(ctx, issue, ref)
		if err != nil {
			return "", false, err
		}
		if !result.visible && write {
			return "", false, richtext.ErrDocument
		}
		if ref.Kind == "mention" && result.visible {
			mentions = append(mentions, ref.ID)
		}
		cache[ref] = result
		return result.label, result.visible, nil
	})
	return mentions, err
}

func (m issueMutation) prepareDocument(ctx context.Context, issue sqlcdb.Issue, doc api.RichTextDoc, field string) ([]byte, []uuid.UUID, error) {
	invalid := IssueFieldError{Field: field, Code: "invalid_document"}
	if err := richtext.Validate(doc); err != nil {
		return nil, nil, invalid
	}
	mentions, err := m.rewriteDocument(ctx, issue, &doc, true)
	if errors.Is(err, richtext.ErrDocument) {
		return nil, nil, invalid
	}
	if err != nil {
		return nil, nil, err
	}
	raw, err := json.Marshal(doc)
	if err == nil && len(raw) > 1_000_000 {
		return nil, nil, invalid
	}
	return raw, mentions, err
}

func (m issueMutation) readDocument(ctx context.Context, issue sqlcdb.Issue, raw []byte) (api.RichTextDoc, error) {
	var doc api.RichTextDoc
	if err := json.Unmarshal(raw, &doc); err != nil {
		return doc, err
	}
	_, err := m.rewriteDocument(ctx, issue, &doc, false)
	return doc, err
}

func (m issueMutation) replaceMentions(ctx context.Context, issue uuid.UUID, comment *uuid.UUID, mentions []uuid.UUID) error {
	if err := m.q.DeleteDocumentMentions(ctx, sqlcdb.DeleteDocumentMentionsParams{OrgID: m.org, IssueID: issue, CommentID: comment}); err != nil {
		return err
	}
	if len(mentions) == 0 {
		return nil
	}
	return m.q.InsertDocumentMentions(ctx, sqlcdb.InsertDocumentMentionsParams{OrgID: m.org, IssueID: issue, CommentID: comment, UserIds: mentions})
}
