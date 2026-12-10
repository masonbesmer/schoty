package tenancy

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"image"
	_ "image/jpeg"
	_ "image/png"
	"os"
	"time"

	"schoty/internal/api"
	"schoty/internal/db/sqlcdb"

	"github.com/google/uuid"
	_ "golang.org/x/image/webp"
)

// Board background images (ADR 0061) are attachments of a saved view.
const (
	BackgroundImageMaxBytes = 5 << 20
	backgroundImageMaxSide  = 4096
)

var (
	ErrBackgroundImage      = errors.New("background image must be PNG, JPEG or WebP of at most 4096×4096 pixels")
	ErrBackgroundImageBytes = errors.New("background image larger than the upload limit")
)

var backgroundMedia = map[string]bool{"image/png": true, "image/jpeg": true, "image/webp": true}

// BackgroundImageLimit is the effective upload limit: 5 MiB or the instance's per-file limit.
func (s *Service) BackgroundImageLimit() int64 {
	if s.attachments == nil {
		return BackgroundImageMaxBytes
	}
	return min(BackgroundImageMaxBytes, s.attachments.MaxBytes)
}

// sniffBackground derives the media type from the bytes alone.
func sniffBackground(data []byte) (string, error) {
	cfg, format, err := image.DecodeConfig(bytes.NewReader(data))
	if err != nil || format != "png" && format != "jpeg" && format != "webp" ||
		cfg.Width < 1 || cfg.Height < 1 || cfg.Width > backgroundImageMaxSide || cfg.Height > backgroundImageMaxSide {
		return "", ErrBackgroundImage
	}
	return "image/" + format, nil
}

// editView runs fn in a write transaction on a view the caller may edit at version tag.
func (s *Service) editView(ctx context.Context, actor, workspace, id uuid.UUID, tag *string, fn func(m issueMutation, row sqlcdb.SavedView) error) error {
	return s.inWorkspace(ctx, actor, workspace, true, getWorkspace, func(q *tenantTx, current Workspace) error {
		m := issueMutation{q: q, workspace: workspace, actor: actor, policy: current.policy()}
		row, edit, err := m.visibleView(ctx, id)
		if err != nil {
			return err
		}
		if !edit {
			return ErrForbidden
		}
		if err := collabVersion(tag, row.Version); err != nil {
			return err
		}
		return fn(m, row)
	})
}

// releaseViewBackgrounds marks the view's images for deletion; the cleanup job removes the
// objects after commit.
func (s *Service) releaseViewBackgrounds(ctx context.Context, m issueMutation, view uuid.UUID) error {
	ids, err := m.q.ReleaseViewBackgrounds(ctx, sqlcdb.ReleaseViewBackgroundsParams{WorkspaceID: m.workspace, ViewID: &view})
	if err != nil || len(ids) == 0 {
		return err
	}
	if s.attachments == nil {
		return ErrStorageUnavailable
	}
	for _, id := range ids {
		if err := s.attachments.Schedule(ctx, m.q.tx, m.workspace, id, time.Time{}); err != nil {
			return err
		}
	}
	return nil
}

// saveViewDisplay stores a display changed by the background-image endpoints as a view update.
func (m issueMutation) saveViewDisplay(ctx context.Context, meta AuditMeta, row sqlcdb.SavedView, display api.ViewDisplay) (api.SavedView, error) {
	raw, err := json.Marshal(display)
	if err != nil {
		return api.SavedView{}, err
	}
	row, err = m.q.UpdateViewDisplay(ctx, sqlcdb.UpdateViewDisplayParams{WorkspaceID: m.workspace, ID: row.ID, Display: raw})
	if err != nil {
		return api.SavedView{}, err
	}
	if err := record(ctx, m.q, m.actor, meta, m.workspace, "view.updated", "view", row.ID, row.Version); err != nil {
		return api.SavedView{}, err
	}
	return m.viewValue(ctx, row, true)
}

func (s *Service) SetViewBackgroundImage(ctx context.Context, actor, workspace, id uuid.UUID, meta AuditMeta, tag *string, data []byte) (api.SavedView, error) {
	var value api.SavedView
	if s.attachments == nil {
		return value, ErrStorageUnavailable
	}
	if int64(len(data)) > s.BackgroundImageLimit() {
		return value, ErrBackgroundImageBytes
	}
	media, err := sniffBackground(data)
	if err != nil {
		return value, err
	}
	size, sum := int64(len(data)), sha256.Sum256(data)
	digest := hex.EncodeToString(sum[:])
	// A reservation with its expiry cleanup job is committed first, so bytes and quota of an
	// upload that fails later are always released.
	var reserved sqlcdb.IssueAttachment
	err = s.editView(ctx, actor, workspace, id, tag, func(m issueMutation, _ sqlcdb.SavedView) error {
		used, err := m.q.AttachmentQuotaBytes(ctx, workspace)
		if err != nil {
			return err
		}
		if size > s.attachments.QuotaBytes-used {
			return ErrAttachmentQuota
		}
		reserved, err = m.q.InitiateViewBackground(ctx, sqlcdb.InitiateViewBackgroundParams{WorkspaceID: workspace, ViewID: &id, UploaderID: actor,
			Name: "background", ByteSize: size, Sha256: digest, MediaType: &media})
		if err != nil {
			return err
		}
		return s.attachments.Schedule(ctx, m.q.tx, workspace, reserved.ID, *reserved.ExpiresAt)
	})
	if err != nil {
		return value, err
	}
	staged, err := s.attachments.Stage(workspace, reserved.ID, size, digest, bytes.NewReader(data))
	if err != nil {
		return value, err
	}
	defer staged.Abort()
	err = s.editView(ctx, actor, workspace, id, tag, func(m issueMutation, row sqlcdb.SavedView) error {
		if err := s.releaseViewBackgrounds(ctx, m, id); err != nil {
			return err
		}
		if err := staged.Commit(); err != nil {
			return err
		}
		if _, err := m.q.SetIssueAttachmentState(ctx, sqlcdb.SetIssueAttachmentStateParams{WorkspaceID: workspace, ID: reserved.ID, State: "ready"}); err != nil {
			return err
		}
		display := viewDisplay(row.ID, row.Display)
		display.Background, display.BackgroundImage = nil, &reserved.ID
		value, err = m.saveViewDisplay(ctx, meta, row, display)
		return err
	})
	return value, err
}

func (s *Service) DeleteViewBackgroundImage(ctx context.Context, actor, workspace, id uuid.UUID, meta AuditMeta, tag *string) (api.SavedView, error) {
	var value api.SavedView
	err := s.editView(ctx, actor, workspace, id, tag, func(m issueMutation, row sqlcdb.SavedView) error {
		display := viewDisplay(row.ID, row.Display)
		if display.BackgroundImage == nil {
			return ErrNotFound
		}
		if err := s.releaseViewBackgrounds(ctx, m, id); err != nil {
			return err
		}
		display.BackgroundImage = nil
		var err error
		value, err = m.saveViewDisplay(ctx, meta, row, display)
		return err
	})
	return value, err
}

// OpenViewBackgroundImage returns the image of a view the caller can read. The row must be a
// ready image of this very view, so a display naming any other object serves nothing.
func (s *Service) OpenViewBackgroundImage(ctx context.Context, actor, workspace, id uuid.UUID) (media, digest string, size int64, file *os.File, err error) {
	if s.attachments == nil {
		return "", "", 0, nil, ErrStorageUnavailable
	}
	err = s.inWorkspace(ctx, actor, workspace, false, getWorkspace, func(q *tenantTx, current Workspace) error {
		m := issueMutation{q: q, workspace: workspace, actor: actor, policy: current.policy()}
		view, _, err := m.visibleView(ctx, id)
		if err != nil {
			return err
		}
		display := viewDisplay(view.ID, view.Display)
		if display.BackgroundImage == nil {
			return ErrNotFound
		}
		row, err := q.GetIssueAttachment(ctx, sqlcdb.GetIssueAttachmentParams{WorkspaceID: workspace, ID: *display.BackgroundImage})
		if err != nil {
			return missingIssue(err)
		}
		if row.ViewID == nil || *row.ViewID != id || row.State != "ready" || row.MediaType == nil || !backgroundMedia[*row.MediaType] {
			return ErrNotFound
		}
		media, digest, size = *row.MediaType, row.Sha256, row.ByteSize
		file, err = s.attachments.Read(workspace, row.ID, row.ByteSize)
		return err
	})
	if err != nil && file != nil {
		file.Close()
		file = nil
	}
	return media, digest, size, file, err
}
