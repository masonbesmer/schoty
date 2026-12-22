package tenancy

import (
	"bytes"
	"context"
	"encoding/csv"
	"encoding/json"
	"slices"
	"strings"
	"time"

	"schoty/internal/api"
	"schoty/internal/db/sqlcdb"
	"schoty/internal/richtext"
	flow "schoty/internal/workflow"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgtype"
)

const csvExportMaxRows = 10000

var csvExportHeader = []string{"key", "title", "project", "type", "status", "priority", "assignees", "labels", "milestones", "parent",
	"startDate", "dueDate", "createdAt", "updatedAt", "description"}

// ExportViewCSV writes up to 10,000 of the view's issues the caller can read, in the view's
// sort, as RFC 4180 CSV with formula-injection guarded cells. name is the view's name (for the
// file name); truncated reports more matches. With emails the assignees column lists email
// addresses instead of display names, for workspace owners and administrators only, who see
// members' emails anyway (ADR 0105); anyone else gets ErrForbidden.
func (s *Service) ExportViewCSV(ctx context.Context, actor, workspace, id uuid.UUID, emails bool) (data []byte, name string, truncated bool, err error) {
	var buf bytes.Buffer
	err = s.inWorkspace(ctx, actor, workspace, false, getWorkspace, func(q *tenantTx, current Workspace) error {
		m := issueMutation{q: q, workspace: workspace, actor: actor, policy: current.policy()}
		if emails && !current.policy().CanManage() {
			return ErrForbidden
		}
		view, _, err := m.visibleView(ctx, id)
		if err != nil {
			return err
		}
		name = view.Name
		var query api.IssueQuery
		if err := json.Unmarshal(view.Query, &query); err != nil {
			return err
		}
		b, err := m.queryBuilder(ctx, true)
		if err != nil {
			return err
		}
		filter, err := b.filter(ctx, query.Filter, 0)
		if err != nil {
			return err
		}
		order, err := b.order(ctx, query.Sort)
		if err != nil {
			return err
		}
		limit := b.arg(csvExportMaxRows+1, "int")
		person := `CASE WHEN ` + b.arg(emails, "boolean") + ` THEN u.email WHEN ` + b.arg(seesNames(m.policy), "boolean") + ` OR u.id = ` + b.arg(actor, "uuid") +
			` THEN u.display_name ELSE ` + b.arg(HiddenName, "text") + ` END`
		// The parent key is shown only when the parent's project is readable too.
		rows, err := q.tx.Query(ctx, `WITH matched AS (SELECT i.id, row_number() OVER (ORDER BY `+order.expression+` `+order.direction+` NULLS LAST, i.id) AS n
			FROM issues i WHERE i.workspace_id=$1 AND i.project_id=ANY($2::uuid[]) AND i.deleted_at IS NULL AND (`+filter+`) ORDER BY n LIMIT `+limit+`)
			SELECT p.key || '-' || i.number, i.title, p.name, i.project_id, i.type_key, t.name, i.status, i.priority,
			  COALESCE((SELECT string_agg(`+csvListItem("who.name")+`, ', ' ORDER BY who.name) FROM (SELECT `+person+` AS name FROM issue_assignees a JOIN users u ON u.id = a.user_id
			    WHERE (a.workspace_id, a.issue_id) = (i.workspace_id, i.id)) who), ''),
			  COALESCE((SELECT string_agg(`+csvListItem("l.name")+`, ', ' ORDER BY l.name) FROM issue_labels il JOIN labels l ON (l.workspace_id, l.id) = (il.workspace_id, il.label_id)
			    WHERE (il.workspace_id, il.issue_id) = (i.workspace_id, i.id)), ''),
			  COALESCE(ms.name, ''),
			  COALESCE((SELECT pp.key || '-' || pi.number FROM issues pi JOIN projects pp ON (pp.workspace_id, pp.id) = (pi.workspace_id, pi.project_id)
			    WHERE (pi.workspace_id, pi.id) = (i.workspace_id, i.parent_id) AND pi.project_id = ANY($2::uuid[]) AND pi.deleted_at IS NULL), ''),
			  i.start_date, i.due_date, i.created_at, i.updated_at, i.id, i.description
			FROM matched x JOIN issues i ON i.workspace_id = $1 AND i.id = x.id JOIN projects p ON (p.workspace_id, p.id) = (i.workspace_id, i.project_id)
			JOIN workspace_issue_types t ON (t.workspace_id, t.key) = (i.workspace_id, i.type_key)
			LEFT JOIN milestones ms ON (ms.workspace_id, ms.id) = (i.workspace_id, i.milestone_id)
			ORDER BY x.n`, b.args...)
		if err != nil {
			return err
		}
		w := csv.NewWriter(&buf)
		w.UseCRLF = true
		if err := w.Write(csvExportHeader); err != nil {
			return err
		}
		type exported struct {
			record          []string
			project, id     uuid.UUID
			typeKey, status string
			description     []byte
		}
		var (
			out              []exported
			e                exported
			start, due       pgtype.Date
			created, updated time.Time
		)
		e.record = make([]string, len(csvExportHeader))
		r := e.record
		_, err = pgx.ForEachRow(rows, []any{&r[0], &r[1], &r[2], &e.project, &e.typeKey, &r[3], &e.status, &r[5], &r[6], &r[7],
			&r[8], &r[9], &start, &due, &created, &updated, &e.id, &e.description}, func() error {
			if len(out) == csvExportMaxRows {
				truncated = true
				return nil
			}
			r[10], r[11], r[12], r[13] = csvDate(start), csvDate(due), created.UTC().Format(time.RFC3339), updated.UTC().Format(time.RFC3339)
			out = append(out, exported{record: slices.Clone(r), project: e.project, id: e.id, typeKey: e.typeKey, status: e.status, description: e.description})
			return nil
		})
		if err != nil {
			return err
		}
		type workflowKey struct {
			project uuid.UUID
			typeKey string
		}
		workflows := map[workflowKey]api.WorkflowDefinition{}
		// References in descriptions are resolved once per project, as the reader sees them.
		references := map[uuid.UUID]map[richtext.Reference]documentReference{}
		records := make([][]string, len(out))
		for i, e := range out {
			if references[e.project] == nil {
				references[e.project] = map[richtext.Reference]documentReference{}
			}
			if e.record[14], err = csvDescription(ctx, m, sqlcdb.Issue{ID: e.id, ProjectID: e.project}, e.description, references[e.project]); err != nil {
				return err
			}
			wk := workflowKey{e.project, e.typeKey}
			def, ok := workflows[wk]
			if !ok {
				if def, err = m.boundWorkflow(ctx, e.project, e.typeKey, true); err != nil {
					return err
				}
				workflows[wk] = def
			}
			e.record[4] = e.status
			if st, ok := flow.Status(def, e.status); ok {
				e.record[4] = st.Name
			}
			records[i] = e.record
		}
		for _, record := range records {
			for i := range record {
				record[i] = csvCell(record[i])
			}
			if err := w.Write(record); err != nil {
				return err
			}
		}
		w.Flush()
		return w.Error()
	})
	return buf.Bytes(), name, truncated, err
}

// csvDescription is a description as Markdown (ADR 0142, replacing ADR 0118's plain text), with
// references the reader cannot see hidden as in every other read; empty for an empty
// description. The importer parses the column as Markdown, so formatting survives a round trip.
func csvDescription(ctx context.Context, m issueMutation, issue sqlcdb.Issue, raw []byte, cache map[richtext.Reference]documentReference) (string, error) {
	var doc api.RichTextDoc
	if err := json.Unmarshal(raw, &doc); err != nil {
		return "", err
	}
	if len(doc.Content) == 0 {
		return "", nil
	}
	if _, err := m.rewriteDocument(ctx, issue, &doc, false, false, cache); err != nil {
		return "", err
	}
	return strings.TrimSuffix(richtext.Markdown(doc), "\n"), nil
}

func csvDate(d pgtype.Date) string {
	if !d.Valid {
		return ""
	}
	return d.Time.Format(time.DateOnly)
}
