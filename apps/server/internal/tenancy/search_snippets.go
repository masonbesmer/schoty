package tenancy

import (
	"context"
	"regexp"
	"slices"
	"strings"
	"unicode"

	"schoty/internal/api"
	"schoty/internal/db/sqlcdb"
	"schoty/internal/richtext"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
)

// searchedIssuesSQL reads what a page of search results shows about its issues: the inputs of the status, and up to 600
// characters of the description from a little before the first searched word. Unlike the index (schoty_document_text) the
// text keeps its mentions and issue references, each as chr(1), "m" or "i", the id and chr(2), to resolve for the reader.
// A very long description is read from the index's text, without them. Written here because sqlc cannot read a recursive
// query inside a lateral one.
const searchedIssuesSQL = `SELECT i.id,i.project_id,i.type_key,i.status,cut.start>1,length(body.value)>=cut.start+600,substr(body.value,cut.start,600)
FROM issues i
CROSS JOIN LATERAL (SELECT CASE WHEN length(i.search_text)>20000 THEN i.search_text ELSE COALESCE((
  WITH RECURSIVE nodes(node,position) AS (
    SELECT i.description, ARRAY[]::bigint[]
    UNION ALL
    SELECT child.value, n.position||child.ordinality
    FROM nodes n, LATERAL jsonb_array_elements(CASE WHEN jsonb_typeof(n.node->'content')='array' THEN n.node->'content' ELSE '[]'::jsonb END)
      WITH ORDINALITY AS child(value,ordinality)
  )
  -- The first node of a block follows a space; the text of one block is joined as it reads.
  SELECT string_agg(CASE WHEN n.position[cardinality(n.position)]=1 THEN ' ' ELSE '' END || CASE n.node->>'type'
    WHEN 'text' THEN translate(n.node->>'text',chr(1)||chr(2),'')
    WHEN 'mention' THEN chr(1)||'m'||(n.node->'attrs'->>'id')||chr(2)
    WHEN 'issueRef' THEN chr(1)||'i'||(n.node->'attrs'->>'id')||chr(2)
    ELSE ' ' END,'' ORDER BY n.position)
  FROM nodes n WHERE n.node->>'type' IN ('text','mention','issueRef','hardBreak')
),'') END AS value) body
CROSS JOIN LATERAL (SELECT GREATEST(1,COALESCE((SELECT min(NULLIF(strpos(lower(body.value),word),0)) FROM unnest($3::text[]) word),1)-80) AS start) cut
WHERE i.workspace_id=$1 AND i.id=ANY($2::uuid[])`

// snippetLength is about how many characters of a description a search result shows.
const snippetLength = 200

type searchedIssue struct {
	issue                  sqlcdb.Issue
	startsLater, endsEarly bool
	body                   string
}

// searchedIssues adds the status and the snippet to the issues of a page of search results (ADR 0175).
func (m issueMutation) searchedIssues(ctx context.Context, term string, items []api.SearchResult) error {
	ids := []uuid.UUID{}
	for _, item := range items {
		if item.Kind == api.SearchResultKindIssue {
			ids = append(ids, item.Id)
		}
	}
	if len(ids) == 0 {
		return nil
	}
	rows, err := m.q.tx.Query(ctx, searchedIssuesSQL, m.workspace, ids, searchWords(term))
	if err != nil {
		return err
	}
	found, err := pgx.CollectRows(rows, func(r pgx.CollectableRow) (searchedIssue, error) {
		var s searchedIssue
		return s, r.Scan(&s.issue.ID, &s.issue.ProjectID, &s.issue.TypeKey, &s.issue.Status, &s.startsLater, &s.endsEarly, &s.body)
	})
	if err != nil {
		return err
	}
	references := map[uuid.UUID]map[richtext.Reference]string{}
	for _, row := range found {
		at := slices.IndexFunc(items, func(item api.SearchResult) bool { return item.Id == row.issue.ID })
		status, err := m.issueStatus(ctx, row.issue)
		if err != nil {
			return err
		}
		items[at].Status = status
		names := references[row.issue.ProjectID]
		if names == nil {
			names = map[richtext.Reference]string{}
			references[row.issue.ProjectID] = names
		}
		text, err := m.resolveMarks(ctx, row, names)
		if err != nil {
			return err
		}
		if text = snippet(text, row.startsLater, row.endsEarly); text != "" {
			items[at].Snippet = &text
		}
	}
	return nil
}

// searchWords are the words of a search the snippet starts near, in lower case.
func searchWords(term string) []string {
	return strings.FieldsFunc(strings.ToLower(term), func(r rune) bool { return !unicode.IsLetter(r) && !unicode.IsNumber(r) })
}

var searchMark = regexp.MustCompile("\x01([mi])([^\x01\x02]*)\x02")

// resolveMarks puts the names of the people and the keys of the issues in a cut description as the reader may see them.
func (m issueMutation) resolveMarks(ctx context.Context, row searchedIssue, names map[richtext.Reference]string) (string, error) {
	// A mark cut in two at either end is dropped.
	text := row.body
	if end := strings.IndexByte(text, 2); end >= 0 && !strings.Contains(text[:end], "\x01") {
		text = text[end+1:]
	}
	if start := strings.LastIndexByte(text, 1); start >= 0 && !strings.Contains(text[start:], "\x02") {
		text = text[:start]
	}
	var failed error
	text = searchMark.ReplaceAllStringFunc(text, func(mark string) string {
		parts := searchMark.FindStringSubmatch(mark)
		id, err := uuid.Parse(parts[2])
		if err != nil || failed != nil {
			return ""
		}
		ref := richtext.Reference{Kind: map[string]string{"m": "mention", "i": "issueRef"}[parts[1]], ID: id}
		name, ok := names[ref]
		if !ok {
			var target documentReference
			if target, failed = m.documentReference(ctx, row.issue, ref, false); failed != nil {
				return ""
			}
			switch {
			case !target.visible:
				name = richtext.Unavailable
			case ref.Kind == "mention":
				name = "@" + target.attrs["label"].(string)
			default:
				name = target.attrs["key"].(string)
			}
			names[ref] = name
		}
		return name
	})
	return text, failed
}

// snippet is a cut of text on one line, at whole words, with "…" where the text goes on.
func snippet(text string, startsLater, endsEarly bool) string {
	if startsLater {
		// The first word may be the end of one.
		if at := strings.IndexFunc(text, unicode.IsSpace); at >= 0 && at < 80 {
			text = text[at:]
		}
	}
	text = strings.Join(strings.Fields(text), " ")
	if runes := []rune(text); len(runes) > snippetLength {
		text, endsEarly = string(runes[:snippetLength]), true
	}
	if endsEarly {
		if at := strings.LastIndexByte(text, ' '); at > len(text)-40 {
			text = text[:at]
		}
		text = strings.TrimRight(text, " ,;:") + "…"
	}
	if startsLater {
		text = "…" + text
	}
	return text
}
