package tenancy

import (
	"context"
	"errors"
	"io"
	"os"
	"regexp"
	"strings"
	"time"
	"unicode"
	"unicode/utf8"

	"schoty/internal/api"
	"schoty/internal/db/sqlcdb"

	"github.com/google/uuid"
)

var (
	ErrStorageUnavailable = errors.New("attachment storage unavailable")
	ErrAttachmentQuota    = errors.New("workspace attachment quota exceeded")
	ErrAttachmentState    = errors.New("attachment state conflict")
	attachmentHash        = regexp.MustCompile(`^[0-9a-f]{64}$`)
)

// MaxPendingAttachments bounds one uploader's unfinished (pending or staged) reservations
// in a workspace; they count toward its quota until they expire (V9 FS-3).
const MaxPendingAttachments = 20

// PendingUploadsError refuses a reservation over MaxPendingAttachments. Free is when the first of
// the uploader's reservations expires and makes room.
type PendingUploadsError struct{ Free time.Time }

func (PendingUploadsError) Error() string { return "too many unfinished attachment uploads" }

func inlineMedia(media *string) bool {
	if media == nil {
		return false
	}
	switch *media {
	case "image/png", "image/gif", "image/jpeg":
		return true
	}
	return false
}

func attachmentValue(row sqlcdb.IssueAttachment) api.IssueAttachment {
	return api.IssueAttachment{Id: row.ID, Name: row.Name, ByteSize: row.ByteSize, Sha256: row.Sha256,
		MediaType: row.MediaType, State: api.IssueAttachmentState(row.State), Version: row.Version, CreatedAt: row.CreatedAt, UploaderId: &row.UploaderID}
}

func (m issueMutation) issueAttachment(ctx context.Context, issue, id uuid.UUID) (sqlcdb.IssueAttachment, error) {
	row, err := m.q.GetIssueAttachment(ctx, sqlcdb.GetIssueAttachmentParams{WorkspaceID: m.workspace, ID: id})
	if err != nil {
		return row, missingIssue(err)
	}
	if row.IssueID == nil || *row.IssueID != issue || row.State == "deleting" || row.State == "deleted" || row.ExpiresAt != nil && !row.ExpiresAt.After(time.Now()) {
		return row, ErrNotFound
	}
	return row, nil
}

func (s *Service) InitiateIssueAttachment(ctx context.Context, actor, workspace, id uuid.UUID, meta AuditMeta, tag *string, key string, input api.AttachmentInitiate) (api.IssueAttachment, error) {
	var value api.IssueAttachment
	if s.attachments == nil {
		return value, ErrStorageUnavailable
	}
	digest, err := issueRequestDigest(key, struct {
		Issue uuid.UUID
		Tag   *string
		Input api.AttachmentInitiate
	}{id, tag, input})
	if err != nil {
		return value, err
	}
	err = s.inCollaboration(ctx, actor, workspace, id, true, func(m issueMutation, issue sqlcdb.Issue, project Project) error {
		if !project.Policy.CanMutateIssues() {
			return ErrForbidden
		}
		const operation = "attachment.initiated"
		receipt, err := m.collaborationReceipt(ctx, id, operation, key, digest)
		if err != nil {
			return err
		}
		if receipt != nil {
			row, err := m.issueAttachment(ctx, id, receipt.ResourceID)
			if err != nil {
				return err
			}
			if row.Version != receipt.Version {
				return ErrIssueIdempotency
			}
			value = attachmentValue(row)
			return nil
		}
		if err := collabVersion(tag, issue.Version); err != nil {
			return err
		}
		if err := m.validateStatus(ctx, issue, project.ID); err != nil {
			return err
		}
		name := strings.TrimSpace(input.Name)
		if name == "" || name == "." || name == ".." || utf8.RuneCountInString(name) > 255 || strings.ContainsAny(name, "/\\") ||
			strings.IndexFunc(name, func(r rune) bool { return unicode.IsControl(r) || unicode.Is(unicode.Bidi_Control, r) }) >= 0 {
			return IssueFieldError{Field: "name", Code: "invalid_filename"}
		}
		if input.ByteSize < 1 || input.ByteSize > s.attachments.MaxBytes {
			return IssueFieldError{Field: "byteSize", Code: "invalid_file_size"}
		}
		if !attachmentHash.MatchString(input.Sha256) {
			return IssueFieldError{Field: "sha256", Code: "invalid_checksum"}
		}
		used, err := m.q.AttachmentQuotaBytes(ctx, workspace)
		if err != nil {
			return err
		}
		if input.ByteSize > s.attachments.QuotaBytes-used {
			return AttachmentQuotaError{Free: max(0, s.attachments.QuotaBytes-used), Quota: s.attachments.QuotaBytes}
		}
		// Like the quota above, the count is serialized by the workspace lock every write
		// takes (inWorkspace), so concurrent reservations cannot pass the cap together.
		var pending int
		var free *time.Time
		if err := m.q.tx.QueryRow(ctx, `SELECT count(*), min(expires_at) FROM issue_attachments WHERE workspace_id = $1 AND uploader_id = $2 AND state IN ('pending', 'staged')`,
			workspace, actor).Scan(&pending, &free); err != nil {
			return err
		}
		if pending >= MaxPendingAttachments {
			return PendingUploadsError{Free: deref(free)}
		}
		row, err := m.q.InitiateIssueAttachment(ctx, sqlcdb.InitiateIssueAttachmentParams{WorkspaceID: workspace, IssueID: &id, UploaderID: actor,
			Name: name, ByteSize: input.ByteSize, Sha256: input.Sha256})
		if err != nil {
			return err
		}
		if err := s.attachments.Schedule(ctx, m.q.tx, workspace, row.ID, *row.ExpiresAt); err != nil {
			return err
		}
		if err := m.saveCollaborationReceipt(ctx, id, row.ID, row.Version, operation, key, digest); err != nil {
			return err
		}
		if err := record(ctx, m.q, actor, meta, workspace, operation, "attachment", row.ID, row.Version); err != nil {
			return err
		}
		value = attachmentValue(row)
		return nil
	})
	return value, err
}

func (s *Service) GetIssueAttachment(ctx context.Context, actor, workspace, id, attachment uuid.UUID) (api.IssueAttachment, error) {
	var value api.IssueAttachment
	err := s.inCollaboration(ctx, actor, workspace, id, false, func(m issueMutation, _ sqlcdb.Issue, p Project) error {
		row, err := m.issueAttachment(ctx, id, attachment)
		if err != nil {
			return err
		}
		if row.State != "ready" && (row.UploaderID != actor || !p.Policy.CanMutateIssues()) {
			return ErrNotFound
		}
		value = attachmentValue(row)
		return nil
	})
	return value, err
}

// ListIssueAttachments pages an issue's finished attachments or, with unfinished, the caller's own
// reservations on it that they have not completed.
func (s *Service) ListIssueAttachments(ctx context.Context, actor, workspace, id uuid.UUID, unfinished bool, cursor *string, limit int32) (api.AttachmentPage, error) {
	page := api.AttachmentPage{Items: []api.IssueAttachment{}}
	after, err := pageStart(cursor, limit)
	if err != nil {
		return page, err
	}
	err = s.inCollaboration(ctx, actor, workspace, id, false, func(m issueMutation, _ sqlcdb.Issue, _ Project) error {
		var rows []sqlcdb.IssueAttachment
		var err error
		if unfinished {
			rows, err = m.q.ListUnfinishedIssueAttachments(ctx, sqlcdb.ListUnfinishedIssueAttachmentsParams{WorkspaceID: workspace, IssueID: &id, UploaderID: actor, AfterID: after, PageSize: limit + 1})
		} else {
			rows, err = m.q.ListIssueAttachments(ctx, sqlcdb.ListIssueAttachmentsParams{WorkspaceID: workspace, IssueID: &id, AfterID: after, PageSize: limit + 1})
		}
		if err != nil {
			return err
		}
		if len(rows) > int(limit) {
			rows = rows[:limit]
			page.NextCursor = encodeCursor(rows[limit-1].ID)
		}
		for _, row := range rows {
			page.Items = append(page.Items, attachmentValue(row))
		}
		return nil
	})
	return page, err
}

func (m issueMutation) attachmentWrite(ctx context.Context, issue sqlcdb.Issue, project Project, id uuid.UUID, tag *string, remove bool) (sqlcdb.IssueAttachment, error) {
	row, err := m.issueAttachment(ctx, issue.ID, id)
	if err != nil {
		return row, err
	}
	if row.State != "ready" && row.UploaderID != m.actor && !(remove && project.Policy.CanAdminister()) {
		return row, ErrNotFound
	}
	if !project.Policy.CanMutateIssues() || row.UploaderID != m.actor && !(remove && project.Policy.CanAdminister()) {
		return row, ErrForbidden
	}
	if err := collabVersion(tag, row.Version); err != nil {
		return row, err
	}
	return row, m.validateStatus(ctx, issue, project.ID)
}

func (s *Service) UploadIssueAttachment(ctx context.Context, actor, workspace, id, attachment uuid.UUID, meta AuditMeta, tag *string, body io.Reader) (api.IssueAttachment, error) {
	var value api.IssueAttachment
	if s.attachments == nil {
		return value, ErrStorageUnavailable
	}
	var pending sqlcdb.IssueAttachment
	err := s.inCollaboration(ctx, actor, workspace, id, false, func(m issueMutation, issue sqlcdb.Issue, project Project) error {
		var err error
		pending, err = m.attachmentWrite(ctx, issue, project, attachment, tag, false)
		if err == nil && pending.State != "pending" {
			return ErrAttachmentState
		}
		return err
	})
	if err != nil {
		return value, err
	}
	staged, err := s.attachments.Stage(workspace, attachment, pending.ByteSize, pending.Sha256, body)
	if err != nil {
		return value, err
	}
	defer staged.Abort()
	err = s.inCollaboration(ctx, actor, workspace, id, true, func(m issueMutation, issue sqlcdb.Issue, project Project) error {
		row, err := m.attachmentWrite(ctx, issue, project, attachment, tag, false)
		if err != nil {
			return err
		}
		if row.State != "pending" {
			return ErrAttachmentState
		}
		if err := staged.Commit(); err != nil {
			return err
		}
		row, err = m.q.StageIssueAttachment(ctx, sqlcdb.StageIssueAttachmentParams{WorkspaceID: workspace, ID: attachment, MediaType: &staged.MediaType})
		if err != nil {
			return err
		}
		if err := record(ctx, m.q, actor, meta, workspace, "attachment.staged", "attachment", row.ID, row.Version); err != nil {
			return err
		}
		value = attachmentValue(row)
		return nil
	})
	return value, err
}

func (s *Service) FinishIssueAttachment(ctx context.Context, actor, workspace, id, attachment uuid.UUID, meta AuditMeta, tag *string, key string, remove bool) (api.IssueAttachment, error) {
	var value api.IssueAttachment
	if s.attachments == nil {
		return value, ErrStorageUnavailable
	}
	const completion = "attachment.created"
	var digest [32]byte
	if !remove {
		var err error
		digest, err = issueRequestDigest(key, struct {
			Issue, Attachment uuid.UUID
			Tag               *string
		}{id, attachment, tag})
		if err != nil {
			return value, err
		}
	}
	err := s.inCollaboration(ctx, actor, workspace, id, true, func(m issueMutation, issue sqlcdb.Issue, project Project) error {
		if !remove {
			if !project.Policy.CanMutateIssues() {
				return ErrForbidden
			}
			receipt, err := m.collaborationReceipt(ctx, id, completion, key, digest)
			if err != nil {
				return err
			}
			if receipt != nil {
				row, err := m.issueAttachment(ctx, id, receipt.ResourceID)
				if err != nil {
					return err
				}
				if row.UploaderID != actor || row.Version != receipt.Version || row.State != "ready" {
					return ErrIssueIdempotency
				}
				value = attachmentValue(row)
				return nil
			}
		}
		row, err := m.attachmentWrite(ctx, issue, project, attachment, tag, remove)
		if err != nil {
			return err
		}
		wasReady := row.State == "ready"
		state, action := "ready", completion
		if remove {
			state, action = "deleting", "attachment.deleted"
		} else {
			if row.State != "staged" {
				return ErrAttachmentState
			}
			file, err := s.attachments.Read(workspace, attachment, row.ByteSize)
			if err != nil {
				return err
			}
			if err := file.Close(); err != nil {
				return err
			}
		}
		row, err = m.q.SetIssueAttachmentState(ctx, sqlcdb.SetIssueAttachmentStateParams{WorkspaceID: workspace, ID: attachment, State: state})
		if err != nil {
			return err
		}
		if remove {
			if err := s.attachments.Schedule(ctx, m.q.tx, workspace, attachment, time.Time{}); err != nil {
				return err
			}
		}
		if !remove {
			if err := m.saveCollaborationReceipt(ctx, id, row.ID, row.Version, completion, key, digest); err != nil {
				return err
			}
		}
		// Releasing an uncommitted upload is recorded in the private audit log only.
		if remove && !wasReady {
			if err := record(ctx, m.q, actor, meta, workspace, "attachment.canceled", "attachment", row.ID, row.Version); err != nil {
				return err
			}
		} else if err := m.recordCollaboration(ctx, meta, id, action, "attachment", row.ID, row.Version, api.IssueActivityChange{Field: "attachment", To: &row.Name}); err != nil {
			return err
		}
		value = attachmentValue(row)
		return nil
	})
	return value, err
}

func (s *Service) OpenIssueAttachment(ctx context.Context, actor, workspace, id, attachment uuid.UUID) (api.IssueAttachment, *os.File, error) {
	var value api.IssueAttachment
	var file *os.File
	if s.attachments == nil {
		return value, nil, ErrStorageUnavailable
	}
	err := s.inCollaboration(ctx, actor, workspace, id, false, func(m issueMutation, _ sqlcdb.Issue, _ Project) error {
		row, err := m.issueAttachment(ctx, id, attachment)
		if err != nil {
			return err
		}
		if row.State != "ready" {
			return ErrNotFound
		}
		file, err = s.attachments.Read(workspace, attachment, row.ByteSize)
		value = attachmentValue(row)
		return err
	})
	if err != nil && file != nil {
		file.Close()
		file = nil
	}
	return value, file, err
}

// AttachmentQuotaError is ErrAttachmentQuota for one file, with the space left and the quota, so the refusal can say how
// much does fit (A05-8).
type AttachmentQuotaError struct{ Free, Quota int64 }

func (e AttachmentQuotaError) Error() string { return ErrAttachmentQuota.Error() }
func (e AttachmentQuotaError) Unwrap() error { return ErrAttachmentQuota }
