package tenancy

import (
	"context"
	"strconv"
	"strings"
	"time"

	"schoty/internal/api"
	"schoty/internal/db/sqlcdb"
	"schoty/internal/richtext"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
)

// IssueMarkdown renders an issue the caller can read, with its comments, as Markdown
// (ADR 0038). It returns the issue key for the file name.
func (s *Service) IssueMarkdown(ctx context.Context, actor, workspace, id uuid.UUID) (string, string, error) {
	var key string
	var b strings.Builder
	err := s.inCollaboration(ctx, actor, workspace, id, false, func(m issueMutation, issue sqlcdb.Issue, project Project) error {
		loaded, err := m.loadIssue(ctx, issue, project.Key)
		if err != nil {
			return err
		}
		key = loaded.Key
		def, err := m.boundWorkflow(ctx, project.ID, issue.TypeKey, true)
		status := issue.Status
		if err == nil {
			for _, st := range def.Statuses {
				if st.Id == issue.Status {
					status = st.Name
				}
			}
		}
		line := func(label, value string) {
			if value != "" {
				b.WriteString("- **" + label + ":** " + value + "\n")
			}
		}
		b.WriteString("# " + key + ": " + mdText(issue.Title) + "\n\n")
		line("Project", mdText(project.Name))
		line("Type", mdText(issue.TypeKey))
		line("Status", mdText(status))
		line("Priority", issue.Priority)
		if issue.StartDate.Valid {
			line("Start", issue.StartDate.Time.Format(time.DateOnly))
		}
		if issue.DueDate.Valid {
			line("Due", issue.DueDate.Time.Format(time.DateOnly))
		}
		names := func(query string, args ...any) (string, error) {
			rows, err := m.q.tx.Query(ctx, query, args...)
			if err != nil {
				return "", err
			}
			list, err := pgx.CollectRows(rows, pgx.RowTo[string])
			for i := range list {
				list[i] = mdText(list[i])
			}
			return strings.Join(list, ", "), err
		}
		people, err := names(`SELECT CASE WHEN $3 OR u.id = $4 THEN u.display_name ELSE $5 END FROM issue_assignees a JOIN users u ON u.id = a.user_id
			WHERE a.workspace_id = $1 AND a.issue_id = $2 ORDER BY 1`, workspace, id, seesNames(m.policy), actor, HiddenName)
		if err != nil {
			return err
		}
		line("Assignees", people)
		labels, err := names(`SELECT l.name FROM issue_labels il JOIN labels l ON (l.workspace_id, l.id) = (il.workspace_id, il.label_id) WHERE il.workspace_id = $1 AND il.issue_id = $2 ORDER BY 1`, workspace, id)
		if err != nil {
			return err
		}
		line("Labels", labels)
		if issue.MilestoneID != nil {
			milestone, err := names(`SELECT name FROM milestones WHERE workspace_id = $1 AND id = $2`, workspace, *issue.MilestoneID)
			if err != nil {
				return err
			}
			line("Milestone", milestone)
		}
		// A parent is in the same project (ADR 0016), so the reader can read it.
		if issue.ParentID != nil {
			parent, err := names(`SELECT $3::text || '-' || number || ': ' || title FROM issues WHERE workspace_id = $1 AND id = $2 AND deleted_at IS NULL`,
				workspace, *issue.ParentID, project.Key)
			if err != nil {
				return err
			}
			line("Parent", parent)
		}
		// Relations to issues the reader cannot read are left out, as in the relations list.
		readable, prefixes, err := issueProjects(ctx, m.q, actor, workspace, m.policy, nil, false)
		if err != nil {
			return err
		}
		relations, err := m.q.ListVisibleIssueRelations(ctx, sqlcdb.ListVisibleIssueRelationsParams{WorkspaceID: workspace, IssueID: id,
			ReadableProjectIds: readable, PageSize: markdownMaxRelations})
		if err != nil {
			return err
		}
		for i, r := range relations {
			if i == 0 {
				b.WriteString("\n## Relations\n\n")
			}
			b.WriteString("- " + relationLabels[relationKind(r.Kind, r.Inverse)] + " " + prefixes[r.ProjectID] + "-" + strconv.FormatInt(r.Number, 10) + ": " + mdText(r.Title) + "\n")
		}
		// readDocument hides references the reader cannot see, as every other read does.
		doc, err := m.readDocument(ctx, issue, issue.Description)
		if err != nil {
			return err
		}
		if len(doc.Content) > 0 {
			b.WriteString("\n## Description\n\n" + richtext.Markdown(doc))
		}
		rows, err := m.q.tx.Query(ctx, `SELECT u.id, u.display_name, c.created_at, c.body, c.parent_id IS NOT NULL FROM issue_comments c
			JOIN users u ON u.id = c.author_id WHERE c.workspace_id = $1 AND c.issue_id = $2 AND c.deleted_at IS NULL ORDER BY c.id LIMIT 1000`, workspace, id)
		if err != nil {
			return err
		}
		type entry struct {
			author string
			at     time.Time
			body   []byte
			reply  bool
		}
		entries, err := pgx.CollectRows(rows, func(r pgx.CollectableRow) (entry, error) {
			var e entry
			var user uuid.UUID
			err := r.Scan(&user, &e.author, &e.at, &e.body, &e.reply)
			e.author = m.personName(user, e.author)
			return e, err
		})
		if err != nil {
			return err
		}
		for i, e := range entries {
			author, at, reply := e.author, e.at, e.reply
			if i == 0 {
				b.WriteString("\n## Comments\n")
			}
			comment, err := m.readDocument(ctx, issue, e.body)
			if err != nil {
				return err
			}
			heading := "\n### "
			if reply {
				heading = "\n#### Reply: "
			}
			b.WriteString(heading + mdText(author) + " — " + at.UTC().Format("2006-01-02 15:04 UTC") + "\n\n" + richtext.Markdown(comment))
		}
		return nil
	})
	return key, b.String(), err
}

const markdownMaxRelations = 1000

var relationLabels = map[api.IssueRelationKind]string{"blocks": "Blocks", "blocked-by": "Blocked by", "duplicates": "Duplicates",
	"duplicated-by": "Duplicated by", "relates": "Related to"}

// mdText escapes plain text for Markdown.
func mdText(s string) string {
	s = strings.NewReplacer(`\`, `\\`, "`", "\\`", "*", `\*`, "_", `\_`, "[", `\[`, "]", `\]`, "<", `\<`, "#", `\#`, "|", `\|`,
		"\n", " ", "\r", " ").Replace(s)
	// With "<" escaped, ">" means something only where a line starts (a block quote); escaping it
	// elsewhere shows "\>" in plain-text views such as "1.0 -> 2.0" (QA A17-8, ADR 0106).
	if strings.HasPrefix(s, ">") {
		s = `\` + s
	}
	return s
}
