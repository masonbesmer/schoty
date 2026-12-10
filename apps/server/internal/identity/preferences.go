package identity

import (
	"context"
	"errors"

	"schoty/internal/db/sqlcdb"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
)

// DefaultAccent applies until the user picks another (ADR 0059).
const DefaultAccent = "blue"

// Accent returns the user's accent preference.
func (s *Service) Accent(ctx context.Context, user uuid.UUID) (string, error) {
	row, err := s.q.GetUserPreferences(ctx, user)
	if errors.Is(err, pgx.ErrNoRows) {
		return DefaultAccent, nil
	}
	return row.Accent, err
}

// SetAccent stores the user's accent; the caller validates the value.
func (s *Service) SetAccent(ctx context.Context, user uuid.UUID, accent string) (string, error) {
	row, err := s.q.SetUserAccent(ctx, sqlcdb.SetUserAccentParams{UserID: user, Accent: accent})
	return row.Accent, err
}

// UpgradeNotices lists the user's notices that are not dismissed and not older than 30 days (ADR 0083).
func (s *Service) UpgradeNotices(ctx context.Context, user uuid.UUID) ([]sqlcdb.ListUpgradeNoticesRow, error) {
	return s.q.ListUpgradeNotices(ctx, user)
}

// DismissUpgradeNotice hides one of the user's notices; false when the user has no such notice.
func (s *Service) DismissUpgradeNotice(ctx context.Context, user, notice uuid.UUID) (bool, error) {
	n, err := s.q.DismissUpgradeNotice(ctx, sqlcdb.DismissUpgradeNoticeParams{ID: notice, UserID: user})
	return n == 1, err
}
