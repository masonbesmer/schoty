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
