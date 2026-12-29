package tenancy

import (
	"context"
	"crypto/sha256"
	"encoding/json"
	"errors"
	"slices"
	"strconv"
	"strings"

	"schoty/internal/api"
	"schoty/internal/db/sqlcdb"
	"schoty/internal/emailaddr"
	"schoty/internal/plaintext"
	"schoty/internal/richtext"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
)

// CSVImportInput is one uploaded file with its mapping (JSON text) or preset.
type CSVImportInput struct {
	File           []byte
	Mapping        *string
	FieldMapping   *string // JSON CsvImportFieldMapping: custom field columns (QA A17-4)
	Preset         *string
	StatusFallback bool
	Unfollow       bool    // the importer does not follow the created issues (ADR 0105)
	ProgressKey    *string // names the import's progress reports (ADR 0211); nil: none
}

// errCSVRollback ends a preview, or an import with a failed row, without committing.
var errCSVRollback = errors.New("csv: rolled back")

// PreviewCSVImport runs the import in a transaction that is always rolled back, so its
// per-row outcomes are exactly those of ImportCSV and nothing is written (ADR 0058).
func (s *Service) PreviewCSVImport(ctx context.Context, actor, workspace, project uuid.UUID, meta AuditMeta, in CSVImportInput) (api.CsvImportResult, error) {
	return s.runCSVImport(ctx, actor, workspace, project, meta, "", in)
}

// ImportCSV creates every row's issue in one transaction, or none when any row fails. A
// repeat with the same key returns the first committed result.
func (s *Service) ImportCSV(ctx context.Context, actor, workspace, project uuid.UUID, meta AuditMeta, key string, in CSVImportInput) (api.CsvImportResult, error) {
	if !requestKeyPattern.MatchString(key) {
		return api.CsvImportResult{}, IssueFieldError{Field: "Idempotency-Key", Code: "invalid_idempotency_key"}
	}
	return s.runCSVImport(ctx, actor, workspace, project, meta, key, in)
}

// ErrCSVImportBusy: another CSV import or preview runs in the workspace (409).
var ErrCSVImportBusy = errors.New("csv: another import is in progress")

func (s *Service) runCSVImport(ctx context.Context, actor, workspace, project uuid.UUID, meta AuditMeta, key string, in CSVImportInput) (api.CsvImportResult, error) {
	commit := key != ""
	digest := sha256.Sum256(in.File)
	var result api.CsvImportResult
	// Authorization (and a repeat) first in a short read transaction, so that a viewer
	// learns nothing from the file; then the file is parsed outside any lock.
	replayed := false
	err := s.inWorkspace(ctx, actor, workspace, false, getWorkspace, func(q *tenantTx, current Workspace) error {
		m := issueMutation{q: q, actor: actor, workspace: workspace, policy: current.policy()}
		if _, err := m.project(ctx, project, false); err != nil {
			return err
		}
		var err error
		replayed, err = csvReplay(ctx, m, project, key, digest, &result)
		return err
	})
	if err != nil {
		return result, err
	}
	// Progress only for someone allowed to import here, after the check above (ADR 0211).
	kind := progressCSVPreview
	if commit {
		kind = progressCSVImport
	}
	progress, err := s.startProgress(ctx, actor, &workspace, in.ProgressKey, kind)
	if err != nil {
		return result, err
	}
	succeeded := false
	defer func() { progress.finish(ctx, succeeded) }()
	if replayed {
		progress.step(ctx, phaseFinishing, len(result.Rows), len(result.Rows))
		succeeded = true
		return result, nil
	}
	plan, err := planCSV(ctx, in.File, in.Mapping, in.Preset)
	if err == nil {
		err = plan.withFields(in.FieldMapping)
	}
	if err != nil {
		return result, err
	}
	err = s.inWorkspace(ctx, actor, workspace, commit, getWorkspace, func(q *tenantTx, current Workspace) error {
		m := issueMutation{q: q, actor: actor, workspace: workspace, policy: current.policy()}
		p, err := m.project(ctx, project, false)
		if err != nil {
			return err
		}
		if replayed, err = csvReplay(ctx, m, project, key, digest, &result); err != nil || replayed {
			return err
		}
		// One import or preview per workspace at a time, bounded in time (ADR 0058).
		var locked bool
		if err := q.tx.QueryRow(ctx, `SELECT pg_try_advisory_xact_lock(hashtextextended('csv-import:' || $1::text, 0))`, workspace).Scan(&locked); err != nil {
			return err
		}
		if !locked {
			return ErrCSVImportBusy
		}
		for _, set := range []string{`SET LOCAL lock_timeout = '10s'`, `SET LOCAL statement_timeout = '30s'`} {
			if _, err := q.tx.Exec(ctx, set); err != nil {
				return err
			}
		}
		result = api.CsvImportResult{Headers: plan.headers, Mapping: plan.mapping, Rows: make([]api.CsvRowResult, len(plan.rows))}
		if plan.fieldMapping != nil {
			result.FieldMapping = &plan.fieldMapping
		}
		lookups := csvLookups{m: m, project: p, labels: map[string]uuid.UUID{}, workflows: map[string]api.WorkflowDefinition{}}
		if err := lookups.load(ctx, plan); err != nil {
			return err
		}
		ids := make([]uuid.UUID, len(plan.rows))
		progress.step(ctx, phaseRows, 0, len(plan.rows))
		for i, row := range plan.rows {
			if err := ctx.Err(); err != nil {
				return err
			}
			out, id, err := s.importCSVRow(ctx, q, current, meta, &lookups, row, in, commit)
			if err != nil {
				return err
			}
			out.Row = int32(i + 1)
			result.Rows[i], ids[i] = out, id
			progress.step(ctx, phaseRows, i+1, len(plan.rows))
		}
		// Parents are set once every row's issue exists, so a row may name a later one.
		if err := linkCSVParents(ctx, q, current, meta, &lookups, plan, ids, result.Rows); err != nil {
			return err
		}
		progress.step(ctx, phaseFinishing, len(plan.rows), len(plan.rows))
		failed := slices.ContainsFunc(result.Rows, func(row api.CsvRowResult) bool { return row.Outcome == api.CsvRowResultOutcomeFailed })
		if !commit {
			if err := csvImportedBefore(ctx, q, workspace, project, digest, plan, &result); err != nil {
				return err
			}
			return errCSVRollback
		}
		if failed {
			for i := range result.Rows {
				if result.Rows[i].Outcome == api.CsvRowResultOutcomeCreated {
					result.Rows[i] = api.CsvRowResult{Row: result.Rows[i].Row, Outcome: api.CsvRowResultOutcomeNotApplied, Errors: []api.CsvRowError{}}
				}
			}
			return errCSVRollback
		}
		result.Committed = true
		raw, err := json.Marshal(result)
		if err != nil {
			return err
		}
		_, err = q.tx.Exec(ctx, `INSERT INTO csv_imports (workspace_id, project_id, user_id, request_key, file_sha256, result) VALUES ($1, $2, $3, $4, $5, $6)`,
			workspace, project, actor, key, digest[:], raw)
		return err
	})
	if errors.Is(err, errCSVRollback) {
		err = nil
	}
	// An import whose rows failed created nothing: its progress ends failed, as an error does. A preview that answered succeeded.
	succeeded = err == nil && (!commit || result.Committed)
	return result, err
}

// csvReplay loads the committed result of a repeated import. Rows whose issues the caller
// can no longer read are left out; the others show the issue's current key.
func csvReplay(ctx context.Context, m issueMutation, project uuid.UUID, key string, digest [32]byte, result *api.CsvImportResult) (bool, error) {
	if key == "" {
		return false, nil
	}
	var stored []byte
	var storedProject uuid.UUID
	err := m.q.tx.QueryRow(ctx, `SELECT project_id, file_sha256, result FROM csv_imports WHERE workspace_id = $1 AND user_id = $2 AND request_key = $3`,
		m.workspace, m.actor, key).Scan(&storedProject, &stored, result)
	if errors.Is(err, pgx.ErrNoRows) {
		return false, nil
	}
	if err != nil {
		return false, err
	}
	if storedProject != project || string(stored) != string(digest[:]) {
		return false, ErrIssueIdempotency
	}
	rows := result.Rows[:0]
	for _, row := range result.Rows {
		if row.IssueId == nil {
			continue
		}
		issue, p, err := getReadableIssue(ctx, m.q, m.actor, m.workspace, *row.IssueId, m.policy)
		if errors.Is(err, ErrNotFound) || errors.Is(err, ErrForbidden) {
			continue
		}
		if err != nil {
			return false, err
		}
		current := p.Key + "-" + strconv.FormatInt(issue.Number, 10)
		row.Key = &current
		rows = append(rows, row)
	}
	result.Rows = rows
	return true, nil
}

// csvImportedBefore marks preview rows whose external key an earlier committed import into
// the project turned into an issue that is still there, and reports when the same file (by
// SHA-256) was last imported into the project (ADR 0105), so a repeated file is noticed.
func csvImportedBefore(ctx context.Context, q *tenantTx, workspace, project uuid.UUID, digest [32]byte, plan csvPlan, result *api.CsvImportResult) error {
	if err := q.tx.QueryRow(ctx, `SELECT max(created_at) FROM csv_imports WHERE workspace_id = $1 AND project_id = $2 AND file_sha256 = $3`,
		workspace, project, digest[:]).Scan(&result.ImportedAt); err != nil {
		return err
	}
	rows := result.Rows
	var keys []string
	for _, row := range plan.rows {
		// A key with NUL is already a row error, and PostgreSQL text cannot hold it.
		if row.externalKey != "" && !strings.ContainsRune(row.externalKey, 0) {
			keys = append(keys, row.externalKey)
		}
	}
	if len(keys) == 0 {
		return nil
	}
	found, err := q.tx.Query(ctx, `SELECT DISTINCT ON (r.value->>'externalKey') r.value->>'externalKey', p.key || '-' || i.number
		FROM csv_imports c CROSS JOIN LATERAL jsonb_array_elements(c.result->'rows') r
		JOIN issues i ON i.workspace_id = c.workspace_id AND i.id = (r.value->>'issueId')::uuid
		JOIN projects p ON (p.workspace_id, p.id) = (i.workspace_id, i.project_id)
		WHERE c.workspace_id = $1 AND c.project_id = $2 AND i.project_id = $2 AND i.deleted_at IS NULL
		  AND r.value->>'externalKey' = ANY($3::text[])
		ORDER BY r.value->>'externalKey', c.created_at DESC`, workspace, project, keys)
	if err != nil {
		return err
	}
	imported := map[string]string{}
	var externalKey, issueKey string
	if _, err := pgx.ForEachRow(found, []any{&externalKey, &issueKey}, func() error {
		imported[externalKey] = issueKey
		return nil
	}); err != nil {
		return err
	}
	for i, row := range plan.rows {
		if key, ok := imported[row.externalKey]; ok && row.externalKey != "" {
			rows[i].ImportedAs = &key
		}
	}
	return nil
}

type csvLookups struct {
	m          issueMutation
	project    Project
	types      map[string]string // lower name or key -> key, active project types
	labels     map[string]uuid.UUID
	assignees  map[string]uuid.UUID // normalized email -> assignable member
	workflows  map[string]api.WorkflowDefinition
	milestones map[string]csvMilestone                // lower name -> the project's milestone (names are unique in any case, ADR 0106)
	fields     map[uuid.UUID]api.FieldDefinitionInput // the mapped custom fields (csv_fields.go)
}

type csvMilestone struct {
	id   uuid.UUID
	open bool
}

func (l *csvLookups) load(ctx context.Context, plan csvPlan) error {
	rows, err := l.m.q.tx.Query(ctx, `SELECT t.key, t.name FROM project_type_configs c JOIN workspace_issue_types t ON (t.workspace_id, t.key) = (c.workspace_id, c.type_key)
		WHERE c.workspace_id = $1 AND c.project_id = $2 AND c.active`, l.m.workspace, l.project.ID)
	if err != nil {
		return err
	}
	l.types = map[string]string{}
	var key, name string
	if _, err := pgx.ForEachRow(rows, []any{&key, &name}, func() error {
		l.types[strings.ToLower(key)], l.types[strings.ToLower(name)] = key, key
		return nil
	}); err != nil {
		return err
	}
	// Project labels win over workspace labels of the same name.
	rows, err = l.m.q.tx.Query(ctx, `SELECT id, name FROM labels WHERE workspace_id = $1 AND (project_id IS NULL OR project_id = $2) ORDER BY project_id NULLS FIRST`,
		l.m.workspace, l.project.ID)
	if err != nil {
		return err
	}
	var id uuid.UUID
	if _, err = pgx.ForEachRow(rows, []any{&id, &name}, func() error {
		l.labels[strings.ToLower(plaintext.Clean(name))] = id
		return nil
	}); err != nil {
		return err
	}
	rows, err = l.m.q.tx.Query(ctx, `SELECT id, name, state = 'open' FROM milestones WHERE workspace_id = $1 AND project_id = $2`, l.m.workspace, l.project.ID)
	if err != nil {
		return err
	}
	l.milestones = map[string]csvMilestone{}
	var open bool
	if _, err = pgx.ForEachRow(rows, []any{&id, &name, &open}, func() error {
		l.milestones[strings.ToLower(name)] = csvMilestone{id, open}
		return nil
	}); err != nil {
		return err
	}
	people, err := l.loadFields(ctx, plan)
	if err != nil {
		return err
	}
	return l.loadAssignees(ctx, plan, people)
}

// loadAssignees looks up the file's (at most 200) distinct emails among the workspace's
// members in one query and keeps those who pass the normal assignee rule. Unknown
// addresses and people who cannot be assigned are simply absent, so a row error reveals
// nothing about other accounts.
func (l *csvLookups) loadAssignees(ctx context.Context, plan csvPlan, emails []string) error {
	l.assignees = map[string]uuid.UUID{}
	for _, row := range plan.rows {
		for _, e := range row.assignees {
			if _, normalized, err := emailaddr.Normalize(e); err == nil && !slices.Contains(emails, normalized) {
				emails = append(emails, normalized)
			}
		}
	}
	if len(emails) == 0 {
		return nil
	}
	if len(emails) > csvMaxEmails {
		return CSVFileError{"too_many_assignees", "The file names more than 200 different people's emails."}
	}
	rows, err := l.m.q.tx.Query(ctx, `SELECT u.email_normalized, m.user_id FROM workspace_memberships m JOIN users u ON u.id = m.user_id
		WHERE m.workspace_id = $1 AND u.email_normalized = ANY($2::text[])`, l.m.workspace, emails)
	if err != nil {
		return err
	}
	var email string
	var id uuid.UUID
	found := map[string]uuid.UUID{}
	if _, err := pgx.ForEachRow(rows, []any{&email, &id}, func() error {
		found[email] = id
		return nil
	}); err != nil {
		return err
	}
	for email, id := range found {
		var invalid IssueFieldError
		if err := l.m.validateAssignees(ctx, l.project.ID, []uuid.UUID{id}); err == nil {
			l.assignees[email] = id
		} else if !errors.As(err, &invalid) {
			return err
		}
	}
	return nil
}

func (l *csvLookups) workflow(ctx context.Context, typeKey string) (api.WorkflowDefinition, error) {
	if def, ok := l.workflows[typeKey]; ok {
		return def, nil
	}
	def, err := l.m.boundWorkflow(ctx, l.project.ID, typeKey, false)
	if err == nil {
		l.workflows[typeKey] = def
	}
	return def, err
}

// importCSVRow resolves a row's names and creates its issue (and transition) through the
// same code as a person's create and transition. It returns the issue's id, also in a
// preview, or uuid.Nil when the row failed.
func (s *Service) importCSVRow(ctx context.Context, q *tenantTx, current Workspace, meta AuditMeta, l *csvLookups, row csvRow, in CSVImportInput, commit bool) (api.CsvRowResult, uuid.UUID, error) {
	m, fallback := l.m, in.StatusFallback
	out := api.CsvRowResult{Errors: row.errors, Outcome: api.CsvRowResultOutcomeFailed}
	if row.externalKey != "" {
		out.ExternalKey = &row.externalKey
	}
	if !commit {
		out.Title = &row.title
	}
	// failOn is a row error that names the cell's value (A08-6).
	failOn := func(field api.CsvImportField, code, value string) {
		out.Errors = append(out.Errors, api.CsvRowError{Field: string(field), Code: code, Value: &value})
	}
	fail := func(field api.CsvImportField, code string) {
		out.Errors = append(out.Errors, api.CsvRowError{Field: string(field), Code: code})
	}
	typeKey := "task"
	if row.typ != "" {
		key, ok := l.types[strings.ToLower(row.typ)]
		if !ok {
			failOn(api.CsvImportFieldType, "unknown_type", row.typ)
		}
		typeKey = key
	}
	var def api.WorkflowDefinition
	if typeKey != "" {
		var err error
		def, err = l.workflow(ctx, typeKey)
		if errors.Is(err, ErrIssueWorkflow) {
			fail(api.CsvImportFieldType, "unknown_type")
		} else if err != nil {
			return out, uuid.Nil, err
		}
	}
	target := def.InitialStatus
	if row.status != "" && def.InitialStatus != "" {
		i := slices.IndexFunc(def.Statuses, func(st api.WorkflowStatus) bool {
			return strings.EqualFold(st.Id, row.status) || strings.EqualFold(st.Name, row.status)
		})
		switch {
		case i >= 0:
			target = def.Statuses[i].Id
		case fallback:
			out.StatusFallback = ptr(true)
		default:
			failOn(api.CsvImportFieldStatus, "status_unreachable", row.status)
		}
	}
	labelIDs := []uuid.UUID{}
	var newLabels []string
	for _, name := range row.labels {
		if id, ok := l.labels[strings.ToLower(name)]; ok {
			labelIDs = append(labelIDs, id)
		} else if l.project.Policy.CanAdminister() {
			newLabels = append(newLabels, name)
		} else {
			failOn(api.CsvImportFieldLabels, "unknown_label", name)
		}
	}
	assignees := []uuid.UUID{}
	for _, email := range row.assignees {
		_, normalized, _ := emailaddr.Normalize(email)
		if id, ok := l.assignees[normalized]; !ok {
			failOn(api.CsvImportFieldAssignees, "unknown_assignee", email)
		} else if !slices.Contains(assignees, id) {
			assignees = append(assignees, id)
		}
	}
	var milestone *MilestoneChange
	if row.milestone != "" {
		// Any milestone of the project, open or closed: an import is not planning (ADR 0142).
		if found, ok := l.milestones[strings.ToLower(row.milestone)]; ok {
			milestone = &MilestoneChange{ID: &found.id, Closed: true}
		} else {
			failOn(api.CsvImportFieldMilestone, "unknown_milestone", row.milestone)
		}
	}
	row.values = l.csvFieldValues(row, failOn)
	if len(out.Errors) > 0 {
		return out, uuid.Nil, nil
	}
	// Labels are created at transaction level so later rows reuse them; a failed row in an
	// import rolls everything back anyway.
	for _, name := range newLabels {
		label, err := q.CreateIssueLabel(ctx, sqlcdb.CreateIssueLabelParams{WorkspaceID: m.workspace, ProjectID: &l.project.ID, Name: name})
		if err != nil {
			return out, uuid.Nil, err
		}
		if err := record(ctx, q, m.actor, meta, m.workspace, "label.created", "label", label.ID, 1); err != nil {
			return out, uuid.Nil, err
		}
		l.labels[strings.ToLower(name)] = label.ID
		labelIDs = append(labelIDs, label.ID)
	}

	issue, status, err := createCSVIssue(ctx, q, current, m.actor, meta, l.project, row, typeKey, target, labelIDs, assignees, milestone, in)
	var field IssueFieldError
	switch {
	case err == nil:
	case errors.As(err, &field):
		refused := api.CsvRowError{Field: field.Field, Code: field.Code}
		// A custom field's rule (its range, its length) refused the cell: name what the cell holds (QA P08-010).
		if id, err := uuid.Parse(strings.TrimPrefix(field.Field, "customFields.")); err == nil && row.fields[id] != "" {
			refused.Value = new(row.fields[id])
		}
		out.Errors = append(out.Errors, refused)
		return out, uuid.Nil, nil
	default:
		return out, uuid.Nil, err
	}
	out.Errors = []api.CsvRowError{}
	out.Status = &status
	if len(newLabels) > 0 {
		out.NewLabels = &newLabels
	}
	if status != target {
		out.StatusFallback = ptr(true)
	}
	if commit {
		out.Outcome, out.IssueId, out.Key = api.CsvRowResultOutcomeCreated, &issue.ID, &issue.Key
	} else {
		out.Outcome = api.CsvRowResultOutcomeValid
	}
	return out, issue.ID, nil
}

// linkCSVParents sets the parent of each row that names one, after every row's issue exists
// (ADR 0105): the external key of another row of the file, else the key of a live issue of the
// project, through the normal update (audit issue.updated, cycle check). A failure is the row's.
func linkCSVParents(ctx context.Context, q *tenantTx, current Workspace, meta AuditMeta, l *csvLookups, plan csvPlan, ids []uuid.UUID, rows []api.CsvRowResult) error {
	byKey := map[string][]int{}
	for i, row := range plan.rows {
		if row.externalKey != "" {
			byKey[row.externalKey] = append(byKey[row.externalKey], i)
		}
	}
	for i, row := range plan.rows {
		if row.parent == "" {
			continue
		}
		// A row that failed its first pass has no issue to link, but its parent is still checked
		// so the preview reports all of its errors at once (QA A08-3).
		created := ids[i] != uuid.Nil
		if err := ctx.Err(); err != nil {
			return err
		}
		value := row.parent
		fail := func(code string, withValue bool) {
			e := api.CsvRowError{Field: string(api.CsvImportFieldParent), Code: code}
			if withValue {
				e.Value = &value
			}
			rows[i] = api.CsvRowResult{Row: rows[i].Row, Outcome: api.CsvRowResultOutcomeFailed, Errors: append(rows[i].Errors, e),
				Title: rows[i].Title, ExternalKey: rows[i].ExternalKey}
		}
		var parent uuid.UUID
		switch same := byKey[row.parent]; {
		case len(same) > 1:
			fail("ambiguous_parent", true)
			continue
		case len(same) == 1:
			// A parent row that failed has its own errors, and the import fails anyway.
			if same[0] == i {
				fail("parent_cycle", false)
				continue
			}
			if parent = ids[same[0]]; parent == uuid.Nil {
				continue
			}
		default:
			found, err := l.issueByKey(ctx, row.parent)
			if err != nil {
				return err
			}
			if found == uuid.Nil {
				fail("unknown_parent", true)
				continue
			}
			parent = found
		}
		if !created {
			continue
		}
		if parent == ids[i] {
			fail("parent_cycle", false)
			continue
		}
		var version int64
		if err := q.tx.QueryRow(ctx, `SELECT version FROM issues WHERE workspace_id = $1 AND id = $2`, current.ID, ids[i]).Scan(&version); err != nil {
			return err
		}
		tag := `"` + strconv.FormatInt(version, 10) + `"`
		parentChange := IssueChanges{ParentChange: &ParentChange{ID: &parent}}
		_, err := issueMutationIn(ctx, q, current, l.m.actor, current.ID, meta, "issue.updated", "", false, [32]byte{},
			activityChanges(parentChange), updateIssueChange(ctx, ids[i], &tag, parentChange))
		var field IssueFieldError
		switch {
		case err == nil:
		case errors.Is(err, ErrIssueGraphCycle):
			fail("parent_cycle", false)
		case errors.As(err, &field):
			fail(field.Code, false)
		default:
			return err
		}
	}
	return nil
}

// issueByKey finds a live issue of the project by its key or a former key (issue aliases), in
// any letter case; uuid.Nil when there is none.
func (l *csvLookups) issueByKey(ctx context.Context, key string) (uuid.UUID, error) {
	parts := issueKeyPattern.FindStringSubmatch(strings.ToUpper(key))
	if parts == nil {
		return uuid.Nil, nil
	}
	number, err := strconv.ParseInt(parts[2], 10, 64)
	if err != nil {
		return uuid.Nil, nil
	}
	var id uuid.UUID
	err = l.m.q.tx.QueryRow(ctx, `SELECT i.id FROM issue_aliases a JOIN issues i ON (i.workspace_id, i.id) = (a.workspace_id, a.issue_id)
		WHERE a.workspace_id = $1 AND a.prefix = $2 AND a.number = $3 AND i.project_id = $4 AND i.deleted_at IS NULL`,
		l.m.workspace, parts[1], number, l.project.ID).Scan(&id)
	if errors.Is(err, pgx.ErrNoRows) {
		return uuid.Nil, nil
	}
	return id, err
}

// createCSVIssue creates the issue and, when the row names another status of the workflow,
// places it there directly: an import records where work stands, it is not a workflow move,
// so transitions, their conditions and validators do not apply (ADR 0142).
func createCSVIssue(ctx context.Context, q *tenantTx, current Workspace, actor uuid.UUID, meta AuditMeta, p Project, row csvRow,
	typeKey, target string, labels, assignees []uuid.UUID, milestone *MilestoneChange, in CSVImportInput,
) (Issue, string, error) {
	changes := IssueChanges{Title: &row.title, StartDate: row.start, DueDate: row.due, Milestone: milestone,
		IssueReferences: IssueReferences{LabelIDs: &labels, AssigneeIDs: &assignees}, CustomFields: row.values}
	if row.priority != "" {
		changes.Priority = &row.priority
	}
	if strings.TrimSpace(row.description) != "" {
		// Descriptions are Markdown, as an agent's are (ADR 0140, 0142).
		doc := richtext.FromMarkdown(row.description)
		changes.Description = &doc
	}
	workspace := current.ID
	issue, err := issueMutationIn(ctx, q, current, actor, workspace, meta, "issue.created", "", false, [32]byte{}, nil,
		createIssueChange(ctx, IssueCreate{ProjectID: p.ID, TypeKey: &typeKey, Changes: changes}))
	if err == nil && in.Unfollow {
		_, err = q.tx.Exec(ctx, `INSERT INTO issue_unfollows (workspace_id, issue_id, user_id) VALUES ($1, $2, $3)`, workspace, issue.ID, actor)
	}
	if err != nil || issue.Status == target {
		return issue, issue.Status, err
	}
	moved, err := issueMutationIn(ctx, q, current, actor, workspace, meta, "issue.transitioned", "", false, [32]byte{}, nil,
		func(m issueMutation) (sqlcdb.Issue, Project, uuid.UUID, error) {
			// Reaching the file's status is part of creating the issue: nobody is notified (ADR 0105).
			m.quiet = true
			tag := `"` + strconv.FormatInt(issue.Version, 10) + `"`
			row, p, err := m.issue(ctx, issue.ID, &tag, false)
			if err != nil {
				return row, p, p.ID, err
			}
			moved, err := m.moveDirectly(ctx, row, p, target)
			return moved, p, p.ID, err
		})
	return moved, moved.Status, err
}
