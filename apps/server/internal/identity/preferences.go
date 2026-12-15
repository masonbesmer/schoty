package identity

import (
	"context"
	"errors"
	"strings"
	"time"
	_ "time/tzdata" // the runtime image has no zoneinfo; zone names are checked against Go's copy

	"schoty/internal/db/sqlcdb"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
)

// DefaultAccent applies until the user picks another (ADR 0059).
const DefaultAccent = "blue"

// Preferences are the account's appearance and display settings. A nil TimeZone means the
// device's own system time zone (ADR 0095).
type Preferences struct {
	Accent   string
	TimeZone *string
}

// PreferencesChange lists the preferences to write; a nil Accent keeps it, and TimeZone is
// written only when SetTimeZone (nil then clears it). The caller validates the values.
type PreferencesChange struct {
	Accent      *string
	SetTimeZone bool
	TimeZone    *string
}

// Accent returns the user's accent preference.
func (s *Service) Accent(ctx context.Context, user uuid.UUID) (string, error) {
	p, err := s.Preferences(ctx, user)
	return p.Accent, err
}

// Preferences returns the user's preferences, or the defaults when none were set.
func (s *Service) Preferences(ctx context.Context, user uuid.UUID) (Preferences, error) {
	row, err := s.q.GetUserPreferences(ctx, user)
	if errors.Is(err, pgx.ErrNoRows) {
		return Preferences{Accent: DefaultAccent}, nil
	}
	if err != nil {
		return Preferences{}, err
	}
	return Preferences{Accent: row.Accent, TimeZone: row.TimeZone}, nil
}

// UpdatePreferences writes the listed preferences in one statement and returns them all.
func (s *Service) UpdatePreferences(ctx context.Context, user uuid.UUID, change PreferencesChange) (Preferences, error) {
	if change.Accent == nil && !change.SetTimeZone {
		return s.Preferences(ctx, user)
	}
	row, err := s.q.UpdateUserPreferences(ctx, sqlcdb.UpdateUserPreferencesParams{
		UserID: user, Accent: change.Accent, SetTimeZone: change.SetTimeZone, TimeZone: change.TimeZone})
	if err != nil {
		return Preferences{}, err
	}
	return Preferences{Accent: row.Accent, TimeZone: row.TimeZone}, nil
}

// notZones are files of the time zone database that time.LoadLocation loads but that are
// not zones: the rules file for POSIX TZ strings, the "-00" placeholder for unconfigured
// machines, and a system's link to its own zone (QA A02-8).
var notZones = map[string]bool{"posixrules": true, "Factory": true, "localtime": true}

// ValidTimeZone reports whether zone is an IANA time zone name the server knows. "Local" and
// the empty name (both accepted by time.LoadLocation) are not zones a client can show, nor
// are notZones and the posix/ and right/ copies of the database some systems install.
func ValidTimeZone(zone string) bool {
	if zone == "" || zone == "Local" || len(zone) > 64 || notZones[zone] || strings.HasPrefix(zone, "posix/") || strings.HasPrefix(zone, "right/") {
		return false
	}
	_, err := time.LoadLocation(zone)
	return err == nil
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
