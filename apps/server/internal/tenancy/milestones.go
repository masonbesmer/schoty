package tenancy

import (
	"context"
	"errors"
	"fmt"
	"strings"
	"time"
	"unicode/utf8"

	"schoty/internal/api"
	"schoty/internal/db/sqlcdb"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgtype"
)

// Milestones and releases per project (V3-4, ADR 0042).

var (
	ErrMilestoneName = errors.New("milestone: name already used in this project")
	// ErrMilestoneReleased and ErrMilestoneClosed refuse to release a milestone that is not open:
	// a release says when something shipped, so it is not rewritten (ADR 0042).
	ErrMilestoneReleased = errors.New("milestone: already released")
	ErrMilestoneClosed   = errors.New("milestone: closed")
)

// MilestoneChange sets (ID) or clears (nil ID) an issue's milestone.
type MilestoneChange struct {
	ID *uuid.UUID
	// Closed allows a closed milestone: a CSV import places issues where the file says (ADR 0142).
	Closed bool
}

type Milestone struct {
	ID, ProjectID            uuid.UUID
	Name, Description, State string
	StartDate, TargetDate    pgtype.Date
	ReleasedAt               *time.Time
	ReleaseName              *string
	ReleaseNotes             string
	Total, Done, Canceled    int64
	CreatedAt, UpdatedAt     time.Time
	Version                  int64
}

const milestoneColumns = `m.id, m.project_id, m.name, m.description, m.state, m.start_date, m.target_date, m.released_at, m.release_name,
	m.release_notes, m.created_at, m.updated_at, m.version`

// issueCategory is an issue's status category in its bound workflow ($1 workspace scope of i).
const issueCategory = `COALESCE(s.category, CASE WHEN t.workflow_id IS NULL THEN i.status ELSE '' END)`

const categoryJoins = `JOIN project_type_configs t ON (t.workspace_id, t.project_id, t.type_key) = (i.workspace_id, i.project_id, i.type_key)
	LEFT JOIN workflow_versions v ON (v.workspace_id, v.workflow_id, v.version) = (t.workspace_id, t.workflow_id, t.workflow_version)
	LEFT JOIN LATERAL jsonb_to_recordset(v.definition->'statuses') AS s(id text, category text) ON s.id = i.status`

func scanMilestone(row pgx.Row) (Milestone, error) {
	var m Milestone
	err := row.Scan(&m.ID, &m.ProjectID, &m.Name, &m.Description, &m.State, &m.StartDate, &m.TargetDate, &m.ReleasedAt, &m.ReleaseName,
		&m.ReleaseNotes, &m.CreatedAt, &m.UpdatedAt, &m.Version, &m.Total, &m.Done, &m.Canceled)
	if errors.Is(err, pgx.ErrNoRows) {
		return m, ErrNotFound
	}
	return m, err
}

// milestoneQuery selects milestones with progress over non-trashed issues.
const milestoneQuery = `SELECT ` + milestoneColumns + `,
	(SELECT count(*) FROM issues i WHERE (i.workspace_id, i.milestone_id) = (m.workspace_id, m.id) AND i.deleted_at IS NULL),
	(SELECT count(*) FROM issues i ` + categoryJoins + ` WHERE (i.workspace_id, i.milestone_id) = (m.workspace_id, m.id) AND i.deleted_at IS NULL AND ` + issueCategory + ` = 'done'),
	(SELECT count(*) FROM issues i ` + categoryJoins + ` WHERE (i.workspace_id, i.milestone_id) = (m.workspace_id, m.id) AND i.deleted_at IS NULL AND ` + issueCategory + ` = 'canceled')
	FROM milestones m`

func (m issueMutation) milestone(ctx context.Context, project, id uuid.UUID, lock bool) (Milestone, error) {
	query := milestoneQuery + ` WHERE m.workspace_id = $1 AND m.project_id = $2 AND m.id = $3`
	if lock {
		// Lock the row first; the counts are read after.
		if _, err := m.q.tx.Exec(ctx, `SELECT 1 FROM milestones WHERE workspace_id = $1 AND project_id = $2 AND id = $3 FOR UPDATE`, m.workspace, project, id); err != nil {
			return Milestone{}, err
		}
	}
	return scanMilestone(m.q.tx.QueryRow(ctx, query, m.workspace, project, id))
}

// inMilestones runs fn for a readable project; manage needs project administration.
func (s *Service) inMilestones(ctx context.Context, actor, workspace, project uuid.UUID, manage bool, fn func(issueMutation, Project) error) error {
	return s.inWorkspace(ctx, actor, workspace, manage, getWorkspace, func(q *tenantTx, current Workspace) error {
		m := issueMutation{q: q, actor: actor, workspace: workspace, policy: current.policy()}
		p, err := getProject(ctx, q, actor, workspace, project, current.policy())
		if err != nil {
			return err
		}
		if manage && (!p.Policy.CanAdminister() || p.Policy.Archived) {
			return ErrForbidden
		}
		return fn(m, p)
	})
}

func milestoneEvent(ctx context.Context, q *tenantTx, actor uuid.UUID, meta AuditMeta, workspace, project uuid.UUID) error {
	return recordEvent(ctx, q, actor, meta, workspace, "project.milestones_changed", "project", project, nil)
}

type milestoneValues struct {
	name, description, state string
	start, target            pgtype.Date
	releaseNotes             *string // nil keeps the stored introduction
}

// releaseNotesMax bounds a milestone's release-notes introduction (ADR 0106).
const releaseNotesMax = 10000

// releaseNotesInput checks an introduction; nil means unchanged.
func releaseNotesInput(notes *string) (*string, error) {
	if notes == nil {
		return nil, nil
	}
	n := strings.TrimSpace(*notes)
	if utf8.RuneCountInString(n) > releaseNotesMax || strings.ContainsRune(n, 0) {
		return nil, IssueFieldError{Field: "releaseNotes", Code: "invalid_release_notes"}
	}
	return &n, nil
}

func milestoneInput(in api.MilestoneInput) (milestoneValues, error) {
	v := milestoneValues{name: strings.TrimSpace(in.Name), state: "open"}
	if in.Description != nil {
		v.description = strings.TrimSpace(*in.Description)
	}
	if in.State != nil {
		v.state = string(*in.State)
	}
	if in.StartDate != nil {
		v.start = pgtype.Date{Time: in.StartDate.Time, Valid: true}
	}
	if in.TargetDate != nil {
		v.target = pgtype.Date{Time: in.TargetDate.Time, Valid: true}
	}
	var err error
	if v.releaseNotes, err = releaseNotesInput(in.ReleaseNotes); err != nil {
		return v, err
	}
	switch {
	case v.name == "" || utf8.RuneCountInString(v.name) > 100 || strings.ContainsRune(v.name, 0):
		return v, IssueFieldError{Field: "name", Code: "invalid_name"}
	case utf8.RuneCountInString(v.description) > 5000 || strings.ContainsRune(v.description, 0):
		return v, IssueFieldError{Field: "description", Code: "invalid_description"}
	case v.state != "open" && v.state != "closed":
		return v, IssueFieldError{Field: "state", Code: "invalid_state"}
	case v.start.Valid && v.target.Valid && v.target.Time.Before(v.start.Time):
		return v, IssueFieldError{Field: "targetDate", Code: "before_start_date"}
	}
	return v, nil
}

// checkDates refuses dates no plan means; those the milestone already has may stay.
func (v milestoneValues) checkDates(current Milestone) error {
	if err := plausibleDate("startDate", v.start, current.StartDate); err != nil {
		return err
	}
	return plausibleDate("targetDate", v.target, current.TargetDate)
}

// milestoneWriteError maps the unique index on the name in any letter case (ADR 0106).
func milestoneWriteError(err error) error {
	if isUniqueViolation(err) {
		return ErrMilestoneName
	}
	return err
}

func (s *Service) ListMilestones(ctx context.Context, actor, workspace, project uuid.UUID) ([]Milestone, error) {
	out := []Milestone{}
	err := s.inMilestones(ctx, actor, workspace, project, false, func(m issueMutation, _ Project) error {
		rows, err := m.q.tx.Query(ctx, milestoneQuery+` WHERE m.workspace_id = $1 AND m.project_id = $2
			ORDER BY m.state DESC, m.target_date NULLS LAST, m.name LIMIT 500`, workspace, project)
		if err != nil {
			return err
		}
		out, err = pgx.CollectRows(rows, func(r pgx.CollectableRow) (Milestone, error) { return scanMilestone(r) })
		return err
	})
	return out, err
}

func (s *Service) GetMilestone(ctx context.Context, actor, workspace, project, id uuid.UUID) (Milestone, error) {
	var out Milestone
	err := s.inMilestones(ctx, actor, workspace, project, false, func(m issueMutation, _ Project) error {
		var err error
		out, err = m.milestone(ctx, project, id, false)
		return err
	})
	return out, err
}

func (s *Service) CreateMilestone(ctx context.Context, actor, workspace, project uuid.UUID, meta AuditMeta, in api.MilestoneInput) (Milestone, error) {
	v, err := milestoneInput(in)
	if err != nil {
		return Milestone{}, err
	}
	if err := lineText("name", v.name, ""); err != nil {
		return Milestone{}, err
	}
	if err := v.checkDates(Milestone{}); err != nil {
		return Milestone{}, err
	}
	var out Milestone
	err = s.inMilestones(ctx, actor, workspace, project, true, func(m issueMutation, _ Project) error {
		var id uuid.UUID
		if err := m.q.tx.QueryRow(ctx, `INSERT INTO milestones (workspace_id, project_id, name, description, state, start_date, target_date, created_by, release_notes)
			VALUES ($1, $2, $3, $4, $5, $6, $7, $8, COALESCE($9, '')) RETURNING id`, workspace, project, v.name, v.description, v.state, v.start, v.target, actor, v.releaseNotes).Scan(&id); err != nil {
			return milestoneWriteError(err)
		}
		if out, err = m.milestone(ctx, project, id, false); err != nil {
			return err
		}
		return milestoneEvent(ctx, m.q, actor, meta, workspace, project)
	})
	return out, err
}

func (s *Service) UpdateMilestone(ctx context.Context, actor, workspace, project, id uuid.UUID, meta AuditMeta, tag *string, in api.MilestoneInput) (Milestone, error) {
	v, err := milestoneInput(in)
	if err != nil {
		return Milestone{}, err
	}
	var out Milestone
	err = s.inMilestones(ctx, actor, workspace, project, true, func(m issueMutation, _ Project) error {
		current, err := m.milestone(ctx, project, id, true)
		if err != nil {
			return err
		}
		if err := checkVersion(tag, current.Version); err != nil {
			return err
		}
		if err := lineText("name", v.name, current.Name); err != nil {
			return err
		}
		if err := v.checkDates(current); err != nil {
			return err
		}
		// Reopening clears the release; closing keeps it.
		if _, err := m.q.tx.Exec(ctx, `UPDATE milestones SET name = $4, description = $5, state = $6, start_date = $7, target_date = $8,
			released_at = CASE WHEN $6 = 'open' THEN NULL ELSE released_at END, release_name = CASE WHEN $6 = 'open' THEN NULL ELSE release_name END,
			release_notes = COALESCE($9, release_notes), updated_at = now(), version = version + 1 WHERE workspace_id = $1 AND project_id = $2 AND id = $3`,
			workspace, project, id, v.name, v.description, v.state, v.start, v.target, v.releaseNotes); err != nil {
			return milestoneWriteError(err)
		}
		if out, err = m.milestone(ctx, project, id, false); err != nil {
			return err
		}
		return milestoneEvent(ctx, m.q, actor, meta, workspace, project)
	})
	return out, err
}

// ReleaseMilestone closes the milestone and records the release; notes, when given, replace
// the release-notes introduction.
func (s *Service) ReleaseMilestone(ctx context.Context, actor, workspace, project, id uuid.UUID, meta AuditMeta, tag *string, name, notes *string) (Milestone, error) {
	notes, err := releaseNotesInput(notes)
	if err != nil {
		return Milestone{}, err
	}
	if name != nil {
		n := strings.TrimSpace(*name)
		if n == "" || utf8.RuneCountInString(n) > 100 || strings.ContainsRune(n, 0) {
			return Milestone{}, IssueFieldError{Field: "releaseName", Code: "invalid_name"}
		}
		if err := lineText("releaseName", n, ""); err != nil {
			return Milestone{}, err
		}
		name = &n
	}
	var out Milestone
	err = s.inMilestones(ctx, actor, workspace, project, true, func(m issueMutation, _ Project) error {
		current, err := m.milestone(ctx, project, id, true)
		if err != nil {
			return err
		}
		if err := checkVersion(tag, current.Version); err != nil {
			return err
		}
		if current.ReleasedAt != nil {
			return ErrMilestoneReleased
		}
		if current.State != "open" {
			return ErrMilestoneClosed
		}
		if _, err := m.q.tx.Exec(ctx, `UPDATE milestones SET state = 'closed', released_at = now(), release_name = $4, release_notes = COALESCE($5, release_notes),
			updated_at = now(), version = version + 1 WHERE workspace_id = $1 AND project_id = $2 AND id = $3`, workspace, project, id, name, notes); err != nil {
			return err
		}
		if out, err = m.milestone(ctx, project, id, false); err != nil {
			return err
		}
		if err := gitAudit(ctx, m.q, actor, meta, workspace, "milestone.released", "milestone", id, map[string]any{"release_name": name}); err != nil {
			return err
		}
		return milestoneEvent(ctx, m.q, actor, meta, workspace, project)
	})
	return out, err
}

// DeleteMilestone clears the milestone from its issues (each a recorded issue update),
// then deletes it.
func (s *Service) DeleteMilestone(ctx context.Context, actor, workspace, project, id uuid.UUID, meta AuditMeta, tag *string) error {
	return s.inMilestones(ctx, actor, workspace, project, true, func(m issueMutation, _ Project) error {
		current, err := m.milestone(ctx, project, id, true)
		if err != nil {
			return err
		}
		if err := checkVersion(tag, current.Version); err != nil {
			return err
		}
		rows, err := m.q.tx.Query(ctx, `UPDATE issues SET milestone_id = NULL, version = version + 1, updated_at = statement_timestamp()
			WHERE workspace_id = $1 AND milestone_id = $2 RETURNING id, version`, workspace, id)
		if err != nil {
			return err
		}
		type changed struct {
			id      uuid.UUID
			version int64
		}
		issues, err := pgx.CollectRows(rows, func(r pgx.CollectableRow) (changed, error) {
			var c changed
			return c, r.Scan(&c.id, &c.version)
		})
		if err != nil {
			return err
		}
		for _, c := range issues {
			if err := recordIssueChanges(ctx, m.q, actor, meta, workspace, "issue.updated", c.id, c.version, []api.IssueActivityChange{{Field: "milestone"}}); err != nil {
				return err
			}
		}
		if _, err := m.q.tx.Exec(ctx, `DELETE FROM milestones WHERE workspace_id = $1 AND id = $2`, workspace, id); err != nil {
			return err
		}
		return milestoneEvent(ctx, m.q, actor, meta, workspace, project)
	})
}

// ReleaseNotes renders CommonMark: the introduction as written, then done issues by type, open
// issues not included and canceled issues, each heading after a blank line (ADR 0106). The release
// date is the calendar day in zone (UTC when empty), as the reader's milestone list shows it (ADR 0150).
func (s *Service) ReleaseNotes(ctx context.Context, actor, workspace, project, id uuid.UUID, zone string) (string, error) {
	loc := time.UTC
	if zone != "" {
		var err error
		if loc, err = time.LoadLocation(zone); err != nil || zone == "Local" || len(zone) > 64 {
			return "", IssueFieldError{Field: "timeZone", Code: "invalid_time_zone"}
		}
	}
	var b strings.Builder
	err := s.inMilestones(ctx, actor, workspace, project, false, func(m issueMutation, p Project) error {
		ms, err := m.milestone(ctx, project, id, false)
		if err != nil {
			return err
		}
		title := ms.Name
		if ms.ReleaseName != nil && *ms.ReleaseName != ms.Name {
			title = *ms.ReleaseName + " (" + ms.Name + ")"
		}
		b.WriteString("# " + mdText(title) + "\n\n")
		if ms.ReleasedAt != nil {
			b.WriteString("Released " + ms.ReleasedAt.In(loc).Format("2006-01-02") + ".\n\n")
		}
		if ms.ReleaseNotes != "" {
			b.WriteString(ms.ReleaseNotes + "\n\n")
		}
		if ms.Description != "" {
			b.WriteString(mdText(ms.Description) + "\n\n")
		}
		rows, err := m.q.tx.Query(ctx, `SELECT i.number, i.title, `+issueCategory+`, i.id, i.parent_id,
				COALESCE(ot.name, gt.name, i.type_key)
			FROM issues i `+categoryJoins+`
			LEFT JOIN workspace_issue_types ot ON (ot.workspace_id, ot.key) = (i.workspace_id, i.type_key)
			LEFT JOIN issue_types gt ON gt.key = i.type_key
			WHERE i.workspace_id = $1 AND i.project_id = $2 AND i.milestone_id = $3 AND i.deleted_at IS NULL
			ORDER BY 6, i.number LIMIT 2000`, workspace, project, id)
		if err != nil {
			return err
		}
		type line struct {
			number           int64
			title, cat, kind string
			id               uuid.UUID
			parent           *uuid.UUID
		}
		lines, err := pgx.CollectRows(rows, func(r pgx.CollectableRow) (line, error) {
			var l line
			return l, r.Scan(&l.number, &l.title, &l.cat, &l.id, &l.parent, &l.kind)
		})
		if err != nil {
			return err
		}
		item := func(l line) string { return fmt.Sprintf("- %s-%d %s\n", p.Key, l.number, mdText(l.title)) }
		// A done sub-issue whose parent is done in this milestone is left out: the parent is the
		// line a reader wants, and it stands for its sub-issues' work (ADR 0118 §7 as amended, QA A17-9).
		done := map[uuid.UUID]bool{}
		for _, l := range lines {
			if l.cat == "done" {
				done[l.id] = true
			}
		}
		kind, open, canceled := "", []line{}, []line{}
		for _, l := range lines {
			switch l.cat {
			case "done":
				if l.parent != nil && done[*l.parent] {
					continue
				}
				if l.kind != kind {
					if kind != "" {
						b.WriteString("\n")
					}
					kind = l.kind
					b.WriteString("## " + mdText(kind) + "\n\n")
				}
				b.WriteString(item(l))
			case "canceled":
				canceled = append(canceled, l)
			default:
				open = append(open, l)
			}
		}
		if kind == "" {
			b.WriteString("No completed issues.\n")
		}
		for _, section := range []struct {
			heading string
			lines   []line
		}{{"Not included", open}, {"Canceled", canceled}} {
			if len(section.lines) > 0 {
				b.WriteString("\n## " + section.heading + "\n\n")
				for _, l := range section.lines {
					b.WriteString(item(l))
				}
			}
		}
		return nil
	})
	return b.String(), err
}

// applyMilestone validates and sets an issue's milestone: an open milestone of the
// issue's project, or nil to clear.
func (m issueMutation) applyMilestone(ctx context.Context, row *sqlcdb.Issue, project uuid.UUID, change *MilestoneChange) error {
	if change == nil {
		return nil
	}
	if change.ID == nil {
		row.MilestoneID = nil
		return nil
	}
	if row.MilestoneID != nil && *row.MilestoneID == *change.ID {
		return nil // unchanged, even if the milestone was closed meanwhile
	}
	var state string
	err := m.q.tx.QueryRow(ctx, `SELECT state FROM milestones WHERE workspace_id = $1 AND project_id = $2 AND id = $3`, m.workspace, project, *change.ID).Scan(&state)
	switch {
	case errors.Is(err, pgx.ErrNoRows):
		return IssueFieldError{Field: "milestoneId", Code: "invalid_milestone"}
	case err != nil:
		return err
	case state != "open" && !change.Closed:
		return IssueFieldError{Field: "milestoneId", Code: "milestone_closed"}
	}
	id := *change.ID
	row.MilestoneID = &id
	return nil
}
