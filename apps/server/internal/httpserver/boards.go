package httpserver

import (
	"context"
	"errors"

	"schoty/internal/api"
	"schoty/internal/tenancy"
)

func (h *handlers) boardProblem(ctx context.Context, err error) (int, api.Problem) {
	var choice tenancy.TransitionChoiceError
	switch {
	case errors.As(err, &choice):
		result := h.prob(ctx, 409, "transition_choice_required", "Choose one of the available transitions.")
		result.Transitions = &choice.Transitions
		return 409, result
	case errors.Is(err, tenancy.ErrInvalidBoard):
		return 422, h.prob(ctx, 422, "invalid_board", "Check the columns, mappings, and target column.")
	case errors.Is(err, tenancy.ErrBoardStale):
		return 409, h.prob(ctx, 409, "stale_board", "The board changed since it was loaded. Load it again, then move the card.")
	case errors.Is(err, tenancy.ErrBoardColumnMissing):
		return 409, h.prob(ctx, 409, "board_column_missing", "The project's board has no column for a To do status of this issue type. Add one, then move the issue.")
	case errors.Is(err, tenancy.ErrBoardSorted):
		return 409, h.prob(ctx, 409, "manual_rank_disabled", "This view is sorted, so cards cannot be positioned manually.")
	case errors.Is(err, tenancy.ErrInvalidFilter), errors.Is(err, tenancy.ErrInvalidSort):
		return h.viewProblem(ctx, err)
	default:
		return h.workflowProblem(ctx, err)
	}
}

func (h *handlers) GetBoardColumns(ctx context.Context, req api.GetBoardColumnsRequestObject) (api.GetBoardColumnsResponseObject, error) {
	p, problem, status := h.signedIn(ctx)
	if problem != nil {
		return api.GetBoardColumnsdefaultApplicationProblemPlusJSONResponse{StatusCode: status, Body: *problem}, nil
	}
	row, err := h.tenancy.GetBoardColumns(ctx, p.UserID, req.Workspace, req.View)
	if status, problem := h.boardProblem(ctx, err); status != 0 {
		return api.GetBoardColumnsdefaultApplicationProblemPlusJSONResponse{StatusCode: status, Body: problem}, nil
	} else if err != nil {
		return nil, err
	}
	return api.GetBoardColumns200JSONResponse{Body: row, Headers: api.GetBoardColumns200ResponseHeaders{ETag: versionTag(row.ViewVersion)}}, nil
}

func (h *handlers) ReplaceBoardColumns(ctx context.Context, req api.ReplaceBoardColumnsRequestObject) (api.ReplaceBoardColumnsResponseObject, error) {
	p, problem, status := h.signedIn(ctx)
	if problem != nil {
		return api.ReplaceBoardColumnsdefaultApplicationProblemPlusJSONResponse{StatusCode: status, Body: *problem}, nil
	}
	row, err := h.tenancy.ReplaceBoardColumns(ctx, p.UserID, req.Workspace, req.View, tenancyMeta(ctx), req.Params.IfMatch, *req.Body)
	if status, problem := h.boardProblem(ctx, err); status != 0 {
		return api.ReplaceBoardColumnsdefaultApplicationProblemPlusJSONResponse{StatusCode: status, Body: problem}, nil
	} else if err != nil {
		return nil, err
	}
	return api.ReplaceBoardColumns200JSONResponse{Body: row, Headers: api.ReplaceBoardColumns200ResponseHeaders{ETag: versionTag(row.ViewVersion)}}, nil
}

func (h *handlers) ListBoardCards(ctx context.Context, req api.ListBoardCardsRequestObject) (api.ListBoardCardsResponseObject, error) {
	p, problem, status := h.signedIn(ctx)
	if problem != nil {
		return api.ListBoardCardsdefaultApplicationProblemPlusJSONResponse{StatusCode: status, Body: *problem}, nil
	}
	row, version, err := h.tenancy.ListBoardCards(ctx, p.UserID, req.Workspace, req.View, req.Params.Column, req.Params.Cursor, pageLimit(req.Params.Limit))
	if status, problem := h.boardProblem(ctx, err); status != 0 {
		return api.ListBoardCardsdefaultApplicationProblemPlusJSONResponse{StatusCode: status, Body: problem}, nil
	} else if err != nil {
		return nil, err
	}
	page, err := queryIssuePage(row)
	return api.ListBoardCards200JSONResponse{Items: page.Items, Total: page.Total, NextCursor: page.NextCursor, BoardVersion: version}, err
}

func boardMoveValue(row tenancy.BoardMove) (api.BoardMoveResult, error) {
	issue, err := issueValue(row.Issue)
	value := api.BoardMoveResult{Issue: issue, ColumnId: row.Column, BoardVersion: row.BoardVersion}
	if row.WIPLimit != nil {
		value.WipLimit, value.ColumnCount = row.WIPLimit, &row.ColumnCount
	}
	return value, err
}

func (h *handlers) MoveBoardCard(ctx context.Context, req api.MoveBoardCardRequestObject) (api.MoveBoardCardResponseObject, error) {
	p, problem, status := h.signedIn(ctx)
	if problem != nil {
		return api.MoveBoardCarddefaultApplicationProblemPlusJSONResponse{StatusCode: status, Body: *problem}, nil
	}
	row, err := h.tenancy.MoveBoardCard(ctx, p.UserID, req.Workspace, req.View, tenancyMeta(ctx), req.Params.IfMatch, req.Params.IdempotencyKey, *req.Body, false)
	if status, problem := h.boardProblem(ctx, err); status != 0 {
		return api.MoveBoardCarddefaultApplicationProblemPlusJSONResponse{StatusCode: status, Body: problem}, nil
	} else if err != nil {
		return nil, err
	}
	value, err := boardMoveValue(row)
	return api.MoveBoardCard200JSONResponse{Body: value, Headers: api.MoveBoardCard200ResponseHeaders{ETag: versionTag(row.Issue.Version)}}, err
}

func (h *handlers) ReorderBoardCard(ctx context.Context, req api.ReorderBoardCardRequestObject) (api.ReorderBoardCardResponseObject, error) {
	p, problem, status := h.signedIn(ctx)
	if problem != nil {
		return api.ReorderBoardCarddefaultApplicationProblemPlusJSONResponse{StatusCode: status, Body: *problem}, nil
	}
	input := api.BoardMove{IssueId: req.Body.IssueId, PreviousId: req.Body.PreviousId, NextId: req.Body.NextId}
	row, err := h.tenancy.MoveBoardCard(ctx, p.UserID, req.Workspace, req.View, tenancyMeta(ctx), req.Params.IfMatch, req.Params.IdempotencyKey, input, true)
	if status, problem := h.boardProblem(ctx, err); status != 0 {
		return api.ReorderBoardCarddefaultApplicationProblemPlusJSONResponse{StatusCode: status, Body: problem}, nil
	} else if err != nil {
		return nil, err
	}
	value, err := boardMoveValue(row)
	return api.ReorderBoardCard200JSONResponse{Body: value, Headers: api.ReorderBoardCard200ResponseHeaders{ETag: versionTag(row.Issue.Version)}}, err
}

func (h *handlers) ListBacklog(ctx context.Context, req api.ListBacklogRequestObject) (api.ListBacklogResponseObject, error) {
	p, problem, status := h.signedIn(ctx)
	if problem != nil {
		return api.ListBacklogdefaultApplicationProblemPlusJSONResponse{StatusCode: status, Body: *problem}, nil
	}
	row, err := h.tenancy.ListBacklog(ctx, p.UserID, req.Workspace, req.Project, req.Params.Epic, req.Params.Cursor, pageLimit(req.Params.Limit))
	if status, problem := h.boardProblem(ctx, err); status != 0 {
		return api.ListBacklogdefaultApplicationProblemPlusJSONResponse{StatusCode: status, Body: problem}, nil
	} else if err != nil {
		return nil, err
	}
	page, err := queryIssuePage(row)
	return api.ListBacklog200JSONResponse(page), err
}

func (h *handlers) ReorderBacklog(ctx context.Context, req api.ReorderBacklogRequestObject) (api.ReorderBacklogResponseObject, error) {
	p, problem, status := h.signedIn(ctx)
	if problem != nil {
		return api.ReorderBacklogdefaultApplicationProblemPlusJSONResponse{StatusCode: status, Body: *problem}, nil
	}
	row, err := h.tenancy.ReorderBacklog(ctx, p.UserID, req.Workspace, req.Project, tenancyMeta(ctx), req.Params.IfMatch, req.Params.IdempotencyKey, *req.Body)
	if status, problem := h.boardProblem(ctx, err); status != 0 {
		return api.ReorderBacklogdefaultApplicationProblemPlusJSONResponse{StatusCode: status, Body: problem}, nil
	} else if err != nil {
		return nil, err
	}
	value, err := issueValue(row)
	return api.ReorderBacklog200JSONResponse{Body: value, Headers: api.ReorderBacklog200ResponseHeaders{ETag: versionTag(row.Version)}}, err
}

func (h *handlers) MoveBacklogToBoard(ctx context.Context, req api.MoveBacklogToBoardRequestObject) (api.MoveBacklogToBoardResponseObject, error) {
	p, problem, status := h.signedIn(ctx)
	if problem != nil {
		return api.MoveBacklogToBoarddefaultApplicationProblemPlusJSONResponse{StatusCode: status, Body: *problem}, nil
	}
	row, err := h.tenancy.MoveBacklogToBoard(ctx, p.UserID, req.Workspace, req.Project, tenancyMeta(ctx), req.Params.IfMatch, req.Params.IdempotencyKey, *req.Body)
	if status, problem := h.boardProblem(ctx, err); status != 0 {
		return api.MoveBacklogToBoarddefaultApplicationProblemPlusJSONResponse{StatusCode: status, Body: problem}, nil
	} else if err != nil {
		return nil, err
	}
	value, err := boardMoveValue(row)
	return api.MoveBacklogToBoard200JSONResponse{Body: value, Headers: api.MoveBacklogToBoard200ResponseHeaders{ETag: versionTag(row.Issue.Version)}}, err
}
