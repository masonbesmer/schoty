package tenancy

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"log/slog"
	"slices"
	"strings"
	"unicode/utf8"

	"schoty/internal/access"
	"schoty/internal/api"
	"schoty/internal/customfield"
	"schoty/internal/db/sqlcdb"
	"schoty/internal/plaintext"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
)

var (
	ErrInvalidView = errors.New("invalid saved view")
	// ErrDefaultBoard: a project's default board stays a board shared with its project, and is
	// not deleted while it is the project's only board (ADR 0083).
	ErrDefaultBoard = errors.New("saved view is the project's default board")
	// ErrViewNotCopyable means the caller cannot inspect every reference in the view's filter.
	ErrViewNotCopyable = errors.New("saved view cannot be copied")
)

func (m issueMutation) visibleView(ctx context.Context, id uuid.UUID) (sqlcdb.SavedView, bool, error) {
	row, err := m.q.GetView(ctx, sqlcdb.GetViewParams{WorkspaceID: m.workspace, ID: id})
	if err != nil {
		return row, false, missingIssue(err)
	}
	read, edit, err := access.ViewPermissions(ctx, m.q.Queries, m.actor, m.policy, row)
	if err == nil && (!read || row.DeletedAt != nil) {
		err = ErrNotFound
	}
	return row, edit, err
}

func (m issueMutation) viewValue(ctx context.Context, row sqlcdb.SavedView, edit bool) (api.SavedView, error) {
	value := api.SavedView{Id: row.ID, OwnerId: *row.OwnerID, Name: row.Name, Scope: api.SavedViewScope(row.Scope), Version: row.Version, CanEdit: edit,
		ProjectDefault: row.ProjectDefault}
	if row.Scope == "project" {
		value.ScopeId = row.ProjectID
	}
	var query api.IssueQuery
	if err := json.Unmarshal(row.Query, &query); err != nil {
		return value, err
	}
	if query.Filter == nil && query.Sort == nil {
		value.Query = &query
		value.Display = viewDisplay(row.ID, row.Display)
		return value, nil
	}
	builder, err := m.queryBuilder(ctx, true)
	if err != nil {
		return value, err
	}
	if _, err := builder.filter(ctx, query.Filter, 0); err != nil {
		return value, err
	}
	if _, err := builder.order(ctx, query.Sort); err != nil {
		return value, err
	}
	if !builder.redacted {
		value.Query = &query
	}
	value.Display = viewDisplay(row.ID, row.Display)
	return value, nil
}

// proposedView checks a view to save. name and stored are the view's current name and display on
// update: a field grouping sent back unchanged is kept without checking the field again (ADR 0059).
func (m issueMutation) proposedView(ctx context.Context, owner uuid.UUID, input api.SavedViewInput, name string, stored *api.ViewDisplay) (sqlcdb.SavedView, error) {
	row := sqlcdb.SavedView{WorkspaceID: m.workspace, OwnerID: &owner, Name: strings.TrimSpace(input.Name), Scope: string(input.Scope)}
	if len(row.Name) == 0 || strings.ContainsRune(row.Name, 0) || utf8.RuneCountInString(row.Name) > 200 {
		return row, ErrInvalidView
	}
	if err := lineText("name", row.Name, name); err != nil {
		return row, err
	}
	switch input.Scope {
	case "project":
		if input.ScopeId == nil || *input.ScopeId == uuid.Nil {
			return row, ErrInvalidView
		}
		row.ProjectID = input.ScopeId
	case "workspace", "personal":
		if input.ScopeId != nil {
			return row, ErrInvalidView
		}
	default:
		return row, ErrInvalidView
	}
	read, edit, err := access.ViewPermissions(ctx, m.q.Queries, m.actor, m.policy, row)
	if err != nil {
		return row, err
	}
	if !read {
		return row, ErrNotFound
	}
	if !edit {
		return row, ErrForbidden
	}
	builder, err := m.queryBuilder(ctx, false)
	if err != nil {
		return row, err
	}
	if _, err := builder.filter(ctx, input.Query.Filter, 0); err != nil {
		return row, err
	}
	if _, err := builder.order(ctx, input.Query.Sort); err != nil {
		return row, err
	}
	display := api.ViewDisplay{Layout: "board", Grouping: "none", Columns: []api.ViewDisplayColumns{}}
	if input.Display != nil {
		display = *input.Display
		if !display.Layout.Valid() || !display.Grouping.Valid() || len(display.Columns) > 10 || display.Background != nil && !display.Background.Valid() {
			return row, ErrInvalidView
		}
		seen := map[api.ViewDisplayColumns]bool{}
		for _, c := range display.Columns {
			if !c.Valid() || seen[c] {
				return row, ErrInvalidView
			}
			seen[c] = true
		}
		if display.Columns == nil {
			display.Columns = []api.ViewDisplayColumns{}
		}
		if d := display.HideClosedAfterDays; d != nil && (*d < 1 || *d > maxClosedDays) {
			return row, ErrInvalidView
		}
		if display.CardFields != nil {
			fields := map[api.ViewDisplayCardFields]bool{}
			for _, f := range *display.CardFields {
				if !f.Valid() || fields[f] {
					return row, ErrInvalidView
				}
				fields[f] = true
			}
		}
		if ok, err := builder.fieldColumnsValid(ctx, display, stored); err != nil {
			return row, err
		} else if !ok {
			return row, ErrInvalidView
		}
		// The image is set and cleared only by the background-image endpoints (ADR 0061):
		// a save may send back the stored id or omit it, and keeps it either way.
		if stored == nil || stored.BackgroundImage == nil {
			if display.BackgroundImage != nil {
				return row, ErrInvalidView
			}
		} else if display.BackgroundImage == nil || *display.BackgroundImage == *stored.BackgroundImage {
			display.BackgroundImage = stored.BackgroundImage
		} else {
			return row, ErrInvalidView
		}
		if display.Background != nil && display.BackgroundImage != nil {
			return row, ErrInvalidView
		}
		unchanged := stored != nil && stored.Grouping == api.ViewDisplayGroupingField && display.Grouping == api.ViewDisplayGroupingField &&
			stored.GroupFieldId != nil && display.GroupFieldId != nil && *stored.GroupFieldId == *display.GroupFieldId
		if ok, err := builder.groupingValid(ctx, display); err != nil {
			return row, err
		} else if !ok && !unchanged {
			return row, ErrInvalidView
		}
	}
	if row.Display, err = json.Marshal(display); err != nil {
		return row, err
	}
	row.Query, err = json.Marshal(input.Query)
	return row, err
}

// groupingValid: groupFieldId goes with grouping field only, and names an active
// single-select, multi-select, user, multi-user or boolean field bound to an active type of
// at least one project the caller can read (ADR 0059).
func (b *issueQueryBuilder) groupingValid(ctx context.Context, d api.ViewDisplay) (bool, error) {
	if d.Grouping != api.ViewDisplayGroupingField || d.GroupFieldId == nil {
		return (d.Grouping == api.ViewDisplayGroupingField) == (d.GroupFieldId != nil), nil
	}
	def, active, err := b.readableField(ctx, *d.GroupFieldId)
	if err != nil || !active {
		return false, err
	}
	return customfield.IsSelection(def.Kind) || customfield.IsUser(def.Kind) || def.Kind == "boolean", nil
}

// fieldColumnsValid: at most 10 distinct custom field columns, each active and applicable in a project the
// caller can read, or already stored in the view (a field deactivated since stays; QA A17-4).
func (b *issueQueryBuilder) fieldColumnsValid(ctx context.Context, d api.ViewDisplay, stored *api.ViewDisplay) (bool, error) {
	if d.FieldColumns == nil {
		return true, nil
	}
	if len(*d.FieldColumns) > 10 {
		return false, nil
	}
	seen := map[uuid.UUID]bool{}
	for _, id := range *d.FieldColumns {
		if seen[id] {
			return false, nil
		}
		seen[id] = true
		if stored != nil && stored.FieldColumns != nil && slices.Contains(*stored.FieldColumns, id) {
			continue
		}
		if _, active, err := b.readableField(ctx, id); err != nil || !active {
			return false, err
		}
	}
	return true, nil
}

// viewDisplay reads a stored display; anything unreadable falls back to the default board.
func viewDisplay(id uuid.UUID, raw []byte) api.ViewDisplay {
	d := api.ViewDisplay{Layout: "board", Grouping: "none", Columns: []api.ViewDisplayColumns{}}
	if json.Unmarshal(raw, &d) != nil || !d.Layout.Valid() || !d.Grouping.Valid() {
		return api.ViewDisplay{Layout: "board", Grouping: "none", Columns: []api.ViewDisplayColumns{}}
	}
	if d.Columns == nil {
		d.Columns = []api.ViewDisplayColumns{}
	}
	if d.Background != nil && !d.Background.Valid() {
		slog.Warn("saved view background unknown, omitted", "view", id)
		d.Background = nil
	}
	return d
}

func (s *Service) GetSavedView(ctx context.Context, actor, workspace, id uuid.UUID) (api.SavedView, error) {
	var value api.SavedView
	err := s.inWorkspace(ctx, actor, workspace, false, getWorkspace, func(q *tenantTx, current Workspace) error {
		m := issueMutation{q: q, workspace: workspace, actor: actor, policy: current.policy()}
		row, edit, err := m.visibleView(ctx, id)
		if err != nil {
			return err
		}
		value, err = m.viewValue(ctx, row, edit)
		return err
	})
	return value, err
}

func (s *Service) ListSavedViews(ctx context.Context, actor, workspace uuid.UUID, cursor *string, limit int32) (api.SavedViewPage, error) {
	page := api.SavedViewPage{Items: []api.SavedView{}}
	after, err := pageStart(cursor, limit)
	if err != nil {
		return page, err
	}
	err = s.inWorkspace(ctx, actor, workspace, false, getWorkspace, func(q *tenantTx, current Workspace) error {
		m := issueMutation{q: q, workspace: workspace, actor: actor, policy: current.policy()}
		for {
			rows, err := q.ScanViews(ctx, sqlcdb.ScanViewsParams{WorkspaceID: workspace, AfterID: after})
			if err != nil {
				return err
			}
			for _, row := range rows {
				read, edit, err := access.ViewPermissions(ctx, q.Queries, actor, m.policy, row)
				if err != nil {
					return err
				}
				if !read {
					continue
				}
				if len(page.Items) == int(limit) {
					page.NextCursor = encodeCursor(page.Items[limit-1].Id)
					return nil
				}
				value, err := m.viewValue(ctx, row, edit)
				if err != nil {
					return err
				}
				page.Items = append(page.Items, value)
			}
			if len(rows) < 100 {
				return nil
			}
			after = rows[len(rows)-1].ID
		}
	})
	return page, err
}

func (s *Service) CreateSavedView(ctx context.Context, actor, workspace uuid.UUID, meta AuditMeta, key string, input api.SavedViewInput) (api.SavedView, error) {
	var value api.SavedView
	digest, err := issueRequestDigest(key, input)
	if err != nil {
		return value, err
	}
	err = s.inWorkspace(ctx, actor, workspace, true, getWorkspace, func(q *tenantTx, current Workspace) error {
		m := issueMutation{q: q, workspace: workspace, actor: actor, policy: current.policy()}
		receipt, err := q.FindViewReceipt(ctx, sqlcdb.FindViewReceiptParams{WorkspaceID: workspace, ActorID: actor, RequestKey: key})
		if err == nil {
			row, edit, err := m.visibleView(ctx, receipt.ViewID)
			if err != nil {
				return err
			}
			if !edit {
				return ErrForbidden
			}
			if row.Version != receipt.Version || !bytes.Equal(digest[:], receipt.Digest) {
				return ErrIssueIdempotency
			}
			value, err = m.viewValue(ctx, row, edit)
			return err
		}
		if !errors.Is(err, pgx.ErrNoRows) {
			return err
		}
		row, err := m.proposedView(ctx, actor, input, "", nil)
		if err != nil {
			return err
		}
		row, err = q.CreateView(ctx, sqlcdb.CreateViewParams{WorkspaceID: workspace, Name: row.Name, OwnerID: row.OwnerID, Scope: row.Scope,
			ProjectID: row.ProjectID, Query: row.Query, Display: row.Display})
		if err != nil {
			return err
		}
		if err := q.SaveViewReceipt(ctx, sqlcdb.SaveViewReceiptParams{WorkspaceID: workspace, ActorID: actor, RequestKey: key,
			Digest: digest[:], ViewID: row.ID, Version: row.Version}); err != nil {
			return err
		}
		if err := record(ctx, q, actor, meta, workspace, "view.created", "view", row.ID, row.Version); err != nil {
			return err
		}
		value, err = m.viewValue(ctx, row, true)
		return err
	})
	return value, err
}

func (s *Service) ChangeSavedView(ctx context.Context, actor, workspace, id uuid.UUID, meta AuditMeta, tag *string, input *api.SavedViewInput) (api.SavedView, error) {
	var value api.SavedView
	err := s.inWorkspace(ctx, actor, workspace, true, getWorkspace, func(q *tenantTx, current Workspace) error {
		m := issueMutation{q: q, workspace: workspace, actor: actor, policy: current.policy()}
		// A delete locks the view, so two deletes cannot leave a project without a default board.
		row, edit, err := m.boardView(ctx, id, input == nil)
		if err != nil {
			return err
		}
		if !edit {
			return ErrForbidden
		}
		if err := collabVersion(tag, row.Version); err != nil {
			return err
		}
		operation := "view.deleted"
		if input == nil {
			var next uuid.UUID
			if row.ProjectDefault {
				next, err = q.NextDefaultBoard(ctx, sqlcdb.NextDefaultBoardParams{WorkspaceID: workspace, ProjectID: row.ProjectID, Current: row.ID})
				if errors.Is(err, pgx.ErrNoRows) {
					return ErrDefaultBoard
				} else if err != nil {
					return err
				}
			}
			if err := s.releaseViewBackgrounds(ctx, m, id); err != nil {
				return err
			}
			row, err = q.DeleteView(ctx, sqlcdb.DeleteViewParams{WorkspaceID: workspace, ID: id})
			value.Version = row.Version
			if err == nil && row.ProjectDefault {
				err = q.SetDefaultBoard(ctx, sqlcdb.SetDefaultBoardParams{WorkspaceID: workspace, ID: next})
			}
		} else {
			operation = "view.updated"
			stored := viewDisplay(row.ID, row.Display)
			proposed, err := m.proposedView(ctx, *row.OwnerID, *input, row.Name, &stored)
			if err != nil {
				return err
			}
			if input.Display == nil {
				proposed.Display = row.Display // clients that predate display keep it
			}
			if row.ProjectDefault && (proposed.Scope != "project" || *proposed.ProjectID != *row.ProjectID ||
				input.Display != nil && input.Display.Layout != api.ViewDisplayLayoutBoard) {
				return ErrDefaultBoard
			}
			row, err = q.UpdateView(ctx, sqlcdb.UpdateViewParams{WorkspaceID: workspace, ID: id, Name: proposed.Name, Scope: proposed.Scope,
				ProjectID: proposed.ProjectID, Query: proposed.Query, Display: proposed.Display})
			if err != nil {
				return err
			}
			value, err = m.viewValue(ctx, row, true)
		}
		if err != nil {
			return err
		}
		return record(ctx, q, actor, meta, workspace, operation, "view", id, row.Version)
	})
	return value, err
}

func (s *Service) ListSavedViewResults(ctx context.Context, actor, workspace, id uuid.UUID, cursor *string, limit int32) (QueryIssuePage, error) {
	var page QueryIssuePage
	err := s.inWorkspace(ctx, actor, workspace, false, getWorkspace, func(q *tenantTx, current Workspace) error {
		m := issueMutation{q: q, workspace: workspace, actor: actor, policy: current.policy()}
		row, _, err := m.visibleView(ctx, id)
		if err != nil {
			return err
		}
		var query api.IssueQuery
		if err := json.Unmarshal(row.Query, &query); err != nil {
			return err
		}
		page, err = m.queryIssues(ctx, query, id, row.Version, nil, ClosedHiding{}, cursor, limit)
		return err
	})
	return page, err
}

// DuplicateSavedView copies a readable view into a new personal view of the caller.
func (s *Service) DuplicateSavedView(ctx context.Context, actor, workspace, id uuid.UUID, meta AuditMeta, key string) (api.SavedView, error) {
	var input api.SavedViewInput
	err := s.inWorkspace(ctx, actor, workspace, false, getWorkspace, func(q *tenantTx, current Workspace) error {
		m := issueMutation{q: q, workspace: workspace, actor: actor, policy: current.policy()}
		row, _, err := m.visibleView(ctx, id)
		if err != nil {
			return err
		}
		value, err := m.viewValue(ctx, row, false)
		if err != nil {
			return err
		}
		if value.Query == nil {
			return ErrViewNotCopyable
		}
		// A copy keeps a field grouping only while the caller could save it.
		if value.Display.Grouping == api.ViewDisplayGroupingField {
			builder, err := m.queryBuilder(ctx, false)
			if err != nil {
				return err
			}
			if ok, err := builder.groupingValid(ctx, value.Display); err != nil {
				return err
			} else if !ok {
				value.Display.Grouping, value.Display.GroupFieldId = api.ViewDisplayGroupingNone, nil
			}
		}
		value.Display.BackgroundImage = nil // the image belongs to the original view
		name := []rune(plaintext.Clean(value.Name) + " (copy)")
		if len(name) > 200 {
			name = name[:200]
		}
		input = api.SavedViewInput{Name: string(name), Scope: "personal", Query: *value.Query, Display: &value.Display}
		return nil
	})
	if err != nil {
		return api.SavedView{}, err
	}
	return s.CreateSavedView(ctx, actor, workspace, meta, key, input)
}
