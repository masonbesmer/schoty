package tenancy

import (
	"context"
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"errors"
	"strings"
	"unicode/utf8"

	"schoty/internal/access"
	"schoty/internal/api"
	"schoty/internal/db/sqlcdb"

	"github.com/google/uuid"
)

var ErrInvalidSearch = errors.New("invalid search query")

type resultCursor struct {
	Query string    `json:"q"`
	ID    uuid.UUID `json:"id"`
	Kind  string    `json:"k,omitempty"`
	Score int32     `json:"r,omitempty"`
	Value *[]byte   `json:"v,omitempty"`
}

func resultIdentity(value any) (string, error) {
	raw, err := json.Marshal(value)
	if err != nil {
		return "", err
	}
	digest := sha256.Sum256(raw)
	return hex.EncodeToString(digest[:16]), nil
}

func readResultCursor(raw *string, identity string, limit int32) (resultCursor, error) {
	if limit < 1 || limit > 100 {
		return resultCursor{}, ErrInvalidPage
	}
	if raw == nil {
		return resultCursor{}, nil
	}
	if len(*raw) > 4096 {
		return resultCursor{}, ErrInvalidPage
	}
	decoded, err := base64.RawURLEncoding.Strict().DecodeString(*raw)
	var cursor resultCursor
	if err != nil || json.Unmarshal(decoded, &cursor) != nil || cursor.Query != identity || cursor.ID == uuid.Nil {
		return resultCursor{}, ErrInvalidPage
	}
	return cursor, nil
}

func encodeResultCursor(cursor resultCursor) *string {
	raw, _ := json.Marshal(cursor)
	token := base64.RawURLEncoding.EncodeToString(raw)
	return &token
}

func validSearchKind(kind string) bool {
	switch kind {
	case "issue", "project", "label", "user":
		return true
	}
	return false
}

func (s *Service) SearchWorkspace(ctx context.Context, actor, workspace uuid.UUID, term, kind string, cursor *string, limit int32) (api.SearchPage, error) {
	page := api.SearchPage{Items: []api.SearchResult{}}
	term = strings.TrimSpace(term)
	if term == "" || strings.ContainsRune(term, 0) || utf8.RuneCountInString(term) > 200 || kind != "" && !validSearchKind(kind) {
		return page, ErrInvalidSearch
	}
	identity, err := resultIdentity(struct {
		Actor, Workspace uuid.UUID
		Term, Kind       string
	}{actor, workspace, term, kind})
	if err != nil {
		return page, err
	}
	after, err := readResultCursor(cursor, identity, limit)
	if err != nil {
		return page, err
	}
	if cursor != nil && (!validSearchKind(after.Kind) || after.Score < 0) {
		return page, ErrInvalidPage
	}
	err = s.inWorkspace(ctx, actor, workspace, false, getWorkspace, func(q *tenantTx, current Workspace) error {
		projects, _, err := issueProjects(ctx, q, actor, workspace, current.policy(), nil, false)
		if err != nil {
			return err
		}
		rows, err := q.SearchWorkspace(ctx, sqlcdb.SearchWorkspaceParams{
			WorkspaceID: workspace, ProjectIds: projects, SearchTerm: term, SearchKind: kind, IncludeWorkspaceLabels: current.policy().Role != access.Guest || len(projects) > 0,
			IncludePeople: seesNames(current.policy()), HasCursor: cursor != nil, AfterScore: after.Score, AfterKind: after.Kind, AfterID: after.ID, PageSize: limit + 1,
		})
		if err != nil {
			return err
		}
		if len(rows) > 0 {
			page.Total = rows[0].Total
		}
		if len(rows) > int(limit) {
			rows = rows[:limit]
			last := rows[len(rows)-1]
			page.NextCursor = encodeResultCursor(resultCursor{Query: identity, ID: last.ID, Kind: last.Kind, Score: last.Score})
		}
		for _, row := range rows {
			if row.ID == uuid.Nil {
				continue
			}
			item := api.SearchResult{Id: row.ID, Kind: api.SearchResultKind(row.Kind), Name: row.Name}
			if row.ProjectID != uuid.Nil {
				item.ProjectId = &row.ProjectID
			}
			if row.IssueKey != "" {
				item.Key = &row.IssueKey
			}
			if row.ProjectName != "" {
				item.ProjectName = &row.ProjectName
			}
			page.Items = append(page.Items, item)
		}
		m := issueMutation{q: q, actor: actor, workspace: workspace, policy: current.policy()}
		return m.searchedIssues(ctx, term, page.Items)
	})
	return page, err
}
