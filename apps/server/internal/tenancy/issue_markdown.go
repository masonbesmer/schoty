package tenancy

import (
	"context"
	"encoding/json"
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
func (s *Service) IssueMarkdown(ctx context.Context, actor, org, id uuid.UUID) (string, string, error) {
	var key string
	var b strings.Builder
	err := s.inCollaboration(ctx, actor, org, id, false, func(m issueMutation, issue sqlcdb.Issue, project Project) error {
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
		people, err := names(`SELECT u.display_name FROM issue_assignees a JOIN users u ON u.id = a.user_id WHERE a.org_id = $1 AND a.issue_id = $2 ORDER BY 1`, org, id)
		if err != nil {
			return err
		}
		line("Assignees", people)
		labels, err := names(`SELECT l.name FROM issue_labels il JOIN labels l ON (l.org_id, l.id) = (il.org_id, il.label_id) WHERE il.org_id = $1 AND il.issue_id = $2 ORDER BY 1`, org, id)
		if err != nil {
			return err
		}
		line("Labels", labels)
		var doc api.RichTextDoc
		if err := json.Unmarshal(issue.Description, &doc); err != nil {
			return err
		}
		if len(doc.Content) > 0 {
			b.WriteString("\n## Description\n\n" + richtext.Markdown(doc))
		}
		rows, err := m.q.tx.Query(ctx, `SELECT u.display_name, c.created_at, c.body, c.parent_id IS NOT NULL FROM issue_comments c
			JOIN users u ON u.id = c.author_id WHERE c.org_id = $1 AND c.issue_id = $2 AND c.deleted_at IS NULL ORDER BY c.id LIMIT 1000`, org, id)
		if err != nil {
			return err
		}
		defer rows.Close()
		first := true
		for rows.Next() {
			var author string
			var at time.Time
			var body []byte
			var reply bool
			if err := rows.Scan(&author, &at, &body, &reply); err != nil {
				return err
			}
			if first {
				b.WriteString("\n## Comments\n")
				first = false
			}
			var comment api.RichTextDoc
			if err := json.Unmarshal(body, &comment); err != nil {
				return err
			}
			heading := "\n### "
			if reply {
				heading = "\n#### Reply: "
			}
			b.WriteString(heading + mdText(author) + " — " + at.UTC().Format("2006-01-02 15:04 UTC") + "\n\n" + richtext.Markdown(comment))
		}
		return rows.Err()
	})
	return key, b.String(), err
}

// mdText escapes plain text for Markdown.
func mdText(s string) string {
	return strings.NewReplacer(`\`, `\\`, "`", "\\`", "*", `\*`, "_", `\_`, "[", `\[`, "]", `\]`, "<", `\<`, ">", `\>`, "#", `\#`, "|", `\|`,
		"\n", " ", "\r", " ").Replace(s)
}
