package tenancy

import (
	"context"
	"encoding/json"
	"errors"
	"slices"
	"strconv"

	"schoty/internal/access"
	"schoty/internal/api"
	"schoty/internal/db/sqlcdb"
	"schoty/internal/richtext"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
)

type documentReference struct {
	attrs   map[string]any
	visible bool
}

// documentLinks are the people and issues a written document references; kept are the
// issues of references the writer cannot read, kept as stored (ADR 0064).
type documentLinks struct {
	mentions, issues, kept []uuid.UUID
}

func (m issueMutation) documentReference(ctx context.Context, issue sqlcdb.Issue, ref richtext.Reference, write bool) (documentReference, error) {
	switch ref.Kind {
	case "mention":
		member, err := m.q.GetWorkspaceMember(ctx, sqlcdb.GetWorkspaceMemberParams{WorkspaceID: m.workspace, UserID: ref.ID})
		if errors.Is(err, pgx.ErrNoRows) {
			return documentReference{}, nil
		}
		if err != nil {
			return documentReference{}, err
		}
		if !member.Active {
			return documentReference{}, nil
		}
		_, err = getProject(ctx, m.q, ref.ID, m.workspace, issue.ProjectID, access.Workspace{Role: access.WorkspaceRole(member.Role), Active: true})
		if errors.Is(err, ErrNotFound) {
			return documentReference{}, nil
		}
		name := member.DisplayName
		if !write {
			name = m.personName(ref.ID, name)
		}
		return documentReference{map[string]any{"label": name}, err == nil}, err
	case "issueRef":
		row, project, err := getReadableIssue(ctx, m.q, m.actor, m.workspace, ref.ID, m.policy)
		if errors.Is(err, ErrNotFound) {
			return documentReference{}, nil
		}
		if err != nil {
			return documentReference{}, err
		}
		attrs := map[string]any{"key": project.Key + "-" + strconv.FormatInt(row.Number, 10)}
		if !write {
			attrs["title"] = row.Title
			status, err := m.issueStatus(ctx, row)
			if err != nil {
				return documentReference{}, err
			}
			if status != nil {
				attrs["statusName"], attrs["statusCategory"] = status.Name, string(status.Category)
			}
		}
		return documentReference{attrs, true}, nil
	case "image":
		row, err := m.q.GetIssueAttachment(ctx, sqlcdb.GetIssueAttachmentParams{WorkspaceID: m.workspace, ID: ref.ID})
		if errors.Is(err, pgx.ErrNoRows) {
			return documentReference{}, nil
		}
		if err != nil {
			return documentReference{}, err
		}
		return documentReference{visible: row.IssueID != nil && *row.IssueID == issue.ID && row.State == "ready" && inlineMedia(row.MediaType)}, nil
	default:
		return documentReference{}, nil
	}
}

// issueStatus is the issue's status in its bound workflow, nil if the workflow lacks it.
// Statuses are cached per project and type for the transaction; they are only displayed.
func (m issueMutation) issueStatus(ctx context.Context, row sqlcdb.Issue) (*api.WorkflowStatus, error) {
	key := [2]string{row.ProjectID.String(), row.TypeKey}
	statuses, ok := m.q.statuses[key]
	if !ok {
		definition, err := m.boundWorkflow(ctx, row.ProjectID, row.TypeKey, true)
		if err != nil {
			return nil, err
		}
		if m.q.statuses == nil {
			m.q.statuses = map[[2]string][]api.WorkflowStatus{}
		}
		statuses = definition.Statuses
		m.q.statuses[key] = statuses
	}
	for _, status := range statuses {
		if status.Id == row.Status {
			return &status, nil
		}
	}
	return nil, nil
}

// rewriteDocument resolves a document's references; refsOnly leaves all but issueRefs as
// they are (issue templates). A written document may reference at most 100 distinct people,
// issues and attachments; a stored one may hold more (references kept for other readers,
// ADR 0064), so reads are not limited. cache, if not nil, is shared by reads of documents of
// one project.
func (m issueMutation) rewriteDocument(ctx context.Context, issue sqlcdb.Issue, doc *api.RichTextDoc, write, refsOnly bool, cache map[richtext.Reference]documentReference) (documentLinks, error) {
	if cache == nil {
		cache = map[richtext.Reference]documentReference{}
	}
	var links documentLinks
	err := richtext.Rewrite(doc, func(ref richtext.Reference) (map[string]any, bool, error) {
		if refsOnly && ref.Kind != "issueRef" {
			return nil, true, nil
		}
		if result, ok := cache[ref]; ok {
			return result.attrs, result.visible, nil
		}
		if write && len(cache) >= 100 {
			return nil, false, documentRefusal{"It refers to more than 100 people, issues and images."}
		}
		result, err := m.documentReference(ctx, issue, ref, write)
		if err != nil {
			return nil, false, err
		}
		if !result.visible && write {
			return nil, false, documentRefusal{refusedReference[ref.Kind]}
		}
		if ref.Kind == "mention" && result.visible {
			links.mentions = append(links.mentions, ref.ID)
		}
		if ref.Kind == "issueRef" && result.visible && ref.ID != issue.ID {
			links.issues = append(links.issues, ref.ID)
		}
		cache[ref] = result
		return result.attrs, result.visible, nil
	})
	return links, err
}

// documentRefusal is a written document's reference that is refused, said for the writer
// (FieldError.message). It is the same for every reason a target is refused (ADR 0064).
type documentRefusal struct{ message string }

func (e documentRefusal) Error() string { return e.message }
func (e documentRefusal) Unwrap() error { return richtext.ErrDocument }

var refusedReference = map[string]string{
	"image":    "It has an image that is not attached to this issue, such as one copied from another issue. Remove the image, or attach the file to this issue.",
	"mention":  "It mentions someone who cannot be mentioned in this project. Remove the mention.",
	"issueRef": "It refers to an issue that does not exist or that you cannot see. Remove the reference.",
}

const tooLarge = "It is larger than 1 MB."

// invalidDocument is the 422 for a refused document, with the reason when one is known (A05-14).
func invalidDocument(field string, err error) IssueFieldError {
	invalid := IssueFieldError{Field: field, Code: "invalid_document", Message: "It has content or formatting Schoty cannot store. Remove what was last pasted or inserted."}
	var refusal documentRefusal
	switch {
	case errors.As(err, &refusal):
		invalid.Message = refusal.message
	case errors.Is(err, richtext.ErrTooLarge):
		invalid.Message = tooLarge
	case errors.Is(err, richtext.ErrTooDeep):
		invalid.Message = "It is nested more deeply than Schoty can store (more than 64 levels, such as lists inside lists about 30 deep). Remove some of the nesting."
	case errors.Is(err, richtext.ErrTooManyNodes):
		invalid.Message = "It has more than 10,000 parts (paragraphs, list items, table cells and runs of text). Split it up, or attach it as a file."
	}
	return invalid
}

// prepareDocument validates and resolves a written document, refusing references the writer
// cannot see, then puts back hidden (hiddenReferences of the stored document) (ADR 0064).
// The document is stored in canonical form (ADR 0005).
func (m issueMutation) prepareDocument(ctx context.Context, issue sqlcdb.Issue, doc api.RichTextDoc, field string, hidden []*api.RichTextNode) ([]byte, documentLinks, error) {
	if err := richtext.Validate(doc); err != nil {
		return nil, documentLinks{}, invalidDocument(field, err)
	}
	richtext.Canonicalize(&doc)
	links, err := m.rewriteDocument(ctx, issue, &doc, true, false, nil)
	if errors.Is(err, richtext.ErrDocument) {
		return nil, documentLinks{}, invalidDocument(field, err)
	}
	if err != nil {
		return nil, documentLinks{}, err
	}
	// The limits apply to what the writer sent, so they say nothing about hidden references.
	raw, err := json.Marshal(doc)
	if err != nil {
		return nil, documentLinks{}, err
	}
	if len(raw) > 1_000_000 {
		return nil, documentLinks{}, IssueFieldError{Field: field, Code: "invalid_document", Message: tooLarge}
	}
	if links.kept = restoreHidden(&doc, hidden); len(links.kept) > 0 {
		raw, err = json.Marshal(doc)
	}
	return raw, links, err
}

// hiddenReferences lists what each "Unavailable reference" of the stored document stands for
// as the writer reads it (richtext.Hidden); refsOnly as for rewriteDocument.
func (m issueMutation) hiddenReferences(ctx context.Context, issue sqlcdb.Issue, stored []byte, refsOnly bool) ([]*api.RichTextNode, error) {
	if stored == nil {
		return nil, nil
	}
	var doc api.RichTextDoc
	if err := json.Unmarshal(stored, &doc); err != nil {
		return nil, err
	}
	cache := map[richtext.Reference]bool{}
	return richtext.Hidden(doc, func(ref richtext.Reference) (bool, error) {
		if refsOnly && ref.Kind != "issueRef" {
			return true, nil
		}
		if visible, ok := cache[ref]; ok {
			return visible, nil
		}
		result, err := m.documentReference(ctx, issue, ref, true)
		cache[ref] = result.visible
		return result.visible, err
	})
}

// restoreHidden puts the hidden references back into doc and returns their targets.
func restoreHidden(doc *api.RichTextDoc, hidden []*api.RichTextNode) []uuid.UUID {
	var kept []uuid.UUID
	for _, node := range hidden {
		if node != nil {
			// richtext.Hidden returns only nodes whose id parsed.
			kept = append(kept, uuid.MustParse((*node.Attrs)["id"].(string)))
		}
	}
	richtext.Restore(doc, hidden)
	return kept
}

func (m issueMutation) readDocument(ctx context.Context, issue sqlcdb.Issue, raw []byte) (api.RichTextDoc, error) {
	var doc api.RichTextDoc
	if err := json.Unmarshal(raw, &doc); err != nil {
		return doc, err
	}
	_, err := m.rewriteDocument(ctx, issue, &doc, false, false, nil)
	return doc, err
}

// indexDocument replaces the mentions and issue references of a description (comment nil)
// or comment; empty links remove them. Targets deleted since a kept reference was written
// get no row.
func (m issueMutation) indexDocument(ctx context.Context, issue uuid.UUID, comment *uuid.UUID, links documentLinks) error {
	// keep must not be nil: a nil slice is sent as NULL, and `<> ALL(NULL)` deletes nothing.
	keep := append(append([]uuid.UUID{}, links.issues...), links.kept...)
	if err := m.q.DeleteIssueReferences(ctx, sqlcdb.DeleteIssueReferencesParams{WorkspaceID: m.workspace, SourceIssueID: issue, CommentID: comment, KeepIds: keep}); err != nil {
		return err
	}
	if len(keep) > 0 {
		if err := m.q.InsertIssueReferences(ctx, sqlcdb.InsertIssueReferencesParams{WorkspaceID: m.workspace, SourceIssueID: issue, CommentID: comment, TargetIds: keep}); err != nil {
			return err
		}
	}
	return m.replaceMentions(ctx, issue, comment, links.mentions)
}

func (m issueMutation) replaceMentions(ctx context.Context, issue uuid.UUID, comment *uuid.UUID, mentions []uuid.UUID) error {
	rows, err := m.q.tx.Query(ctx, `SELECT user_id FROM document_mentions WHERE workspace_id = $1 AND issue_id = $2 AND comment_id IS NOT DISTINCT FROM $3`,
		m.workspace, issue, comment)
	if err != nil {
		return err
	}
	before, err := pgx.CollectRows(rows, pgx.RowTo[uuid.UUID])
	if err != nil {
		return err
	}
	if err := m.q.DeleteDocumentMentions(ctx, sqlcdb.DeleteDocumentMentionsParams{WorkspaceID: m.workspace, IssueID: issue, CommentID: comment}); err != nil {
		return err
	}
	if len(mentions) == 0 {
		return nil
	}
	if err := m.q.InsertDocumentMentions(ctx, sqlcdb.InsertDocumentMentionsParams{WorkspaceID: m.workspace, IssueID: issue, CommentID: comment, UserIds: mentions}); err != nil {
		return err
	}
	// Only people newly mentioned in this document hear about it.
	added := slices.DeleteFunc(slices.Clone(mentions), func(id uuid.UUID) bool { return slices.Contains(before, id) })
	if len(added) == 0 {
		return nil
	}
	var project uuid.UUID
	if err := m.q.tx.QueryRow(ctx, `SELECT project_id FROM issues WHERE workspace_id = $1 AND id = $2`, m.workspace, issue).Scan(&project); err != nil {
		return err
	}
	return m.notify(ctx, "mentioned", issue, project, comment, added)
}
