package tenancy

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"slices"
	"strings"

	"github.com/google/uuid"
)

// AccessFingerprint summarizes what the actor can read in a workspace: the
// workspace role and the readable project set. Realtime transports compare it
// between deliveries to tell clients to discard cached data after access changes.
// It returns ErrTwoFactorRequired while the two-factor policy refuses the actor, or the
// actor's sign-in did not use a second factor (secondFactor false, ADR 0066).
func (s *Service) AccessFingerprint(ctx context.Context, actor, workspace uuid.UUID, secondFactor bool) (string, error) {
	var fingerprint string
	err := s.inWorkspace(ctx, actor, workspace, false, getWorkspace, func(q *tenantTx, current Workspace) error {
		if current.SessionBlocked(secondFactor) {
			return ErrTwoFactorRequired
		}
		projects, _, err := issueProjects(ctx, q, actor, workspace, current.policy(), nil, false)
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
