package tenancy

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"slices"
	"strings"

	"github.com/google/uuid"
)

// AccessFingerprint summarizes what the actor can read in an organization: the
// organization role and the readable project set. Realtime transports compare it
// between deliveries to tell clients to discard cached data after access changes.
// It returns ErrTwoFactorRequired while the two-factor policy refuses the actor, or the
// actor's sign-in did not use a second factor (secondFactor false, ADR 0066).
func (s *Service) AccessFingerprint(ctx context.Context, actor, org uuid.UUID, secondFactor bool) (string, error) {
	var fingerprint string
	err := s.inOrganization(ctx, actor, org, false, getOrganization, func(q *tenantTx, current Organization) error {
		if current.SessionBlocked(secondFactor) {
			return ErrTwoFactorRequired
		}
		projects, _, err := issueProjects(ctx, q, actor, org, current.policy(), nil, false)
		if err != nil {
			return err
		}
		ids := make([]string, len(projects))
		for i, id := range projects {
			ids[i] = id.String()
		}
		slices.Sort(ids)
		digest := sha256.Sum256([]byte(string(current.Role) + "|" + strings.Join(ids, ",")))
		fingerprint = hex.EncodeToString(digest[:])
		return nil
	})
	return fingerprint, err
}
