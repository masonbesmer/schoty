package tenancy

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"slices"
	"strings"

	"schoty/internal/access"
	"schoty/internal/db/sqlcdb"

	"github.com/google/uuid"
)

// AccessFingerprint summarizes what the actor can read and do in a workspace: the
// workspace role, and each readable project with the actor's effective role in it.
// Realtime transports compare it between deliveries to tell clients to discard cached
// data after access changes; a project grant that changes only what the actor may do
// (viewer to contributor and back) counts too, so an open tab picks up its new rights
// (A17-7, ADR 0155).
// It returns ErrTwoFactorRequired while the two-factor policy refuses the actor, or the
// actor's sign-in did not use a second factor (secondFactor false, ADR 0066).
func (s *Service) AccessFingerprint(ctx context.Context, actor, workspace uuid.UUID, secondFactor bool) (string, error) {
	var fingerprint string
	err := s.inWorkspace(ctx, actor, workspace, false, getWorkspace, func(q *tenantTx, current Workspace) error {
		if current.SessionBlocked(secondFactor) {
			return ErrTwoFactorRequired
		}
		const batch = 100
		var entries []string
		params := sqlcdb.ListProjectAccessParams{ActorID: actor, WorkspaceID: workspace, IncludeArchived: true, PageSize: batch}
		for {
			rows, err := q.ListProjectAccess(ctx, params)
			if err != nil {
				return err
			}
			for _, row := range rows {
				if p := access.ProjectFromRow(row, current.policy()); p.CanRead() {
					entries = append(entries, row.Project.ID.String()+":"+string(p.EffectiveRole()))
				}
			}
			if len(rows) < batch {
				break
			}
			params.AfterID = rows[len(rows)-1].Project.ID
		}
		slices.Sort(entries)
		digest := sha256.Sum256([]byte(string(current.Role) + "|" + strings.Join(entries, ",")))
		fingerprint = hex.EncodeToString(digest[:])
		return nil
	})
	return fingerprint, err
}
